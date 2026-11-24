"""The hot-reloadable model catalog: which Claude CLI and Gemini API models the Co-pilot chat offers.

The catalog lives at `<data_dir>/models_catalog.json` (git-ignored under `backend/data/`). `agent` reads it on every
call through the `active_*` / `all_*` accessors, cached by the file's mtime and size, so refreshing it (with
`python scripts/refresh_models.py` or `POST /api/models/refresh`) changes `GET /api/models` and the chat at once,
with no backend restart. Without a catalog (or with a broken one) the built-in tables in `agent` apply.

`refresh_models` discovers what is available now:

- Gemini: the Gemini API's model list (`COPILOT_GEMINI_API_KEY`), filtered to chat models, curated to the newest
  generation (plus the previous generation's Pro when the newest has none), then probed live so models the API
  lists but no longer serves (a 404) are dropped. The API key never appears in a warning, a reason or the catalog.
- Claude: the local Claude CLI's own model catalog cache (`~/.claude/cache/model-catalog/`), synced by one
  lightweight CLI call when stale; if there is none, the `opus` / `sonnet` / `haiku` aliases are probed.

A provider that finds no models keeps the ones it had, so a failed refresh never empties the picker.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from config import Settings, get_settings

CATALOG_FILENAME = "models_catalog.json"
CATALOG_VERSION = 1

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
GEMINI_LIST_TIMEOUT_SECONDS = 15
GEMINI_PROBE_WORKERS = 6
GEMINI_PROBE_BODY = {"contents": [{"parts": [{"text": "Reply with OK"}]}], "generationConfig": {"maxOutputTokens": 64}}

CLAUDE_AUTH_TIMEOUT_SECONDS = 10
CLAUDE_PROBE_TIMEOUT_SECONDS = 30
CLAUDE_PROBE_ALIASES = ("opus", "sonnet", "haiku")

NO_GEMINI_KEY_WARNING = "COPILOT_GEMINI_API_KEY is not set; keeping existing Gemini models"
NO_CLAUDE_WARNING = (
    "Claude CLI (`claude`) not found and no local catalog cache available; keeping existing Claude models"
)
LEGACY_REASON = "older generation (pass --include-legacy to include)"
CREDITS_REASON = "requires usage credits (pass --include-credits to include)"
EXCLUDED_REASON = "excluded by user"
RETIRED_REASON = "retired/decommissioned"

# Gemini models that aren't plain chat models (speech, images, live audio, embeddings, ...), or are moving aliases
# and experiments. Matched on whole `-`/`_` separated segments of the lowercased bare id.
_GEMINI_NON_CHAT = re.compile(
    r"(?:^|[-_])(?:tts|image|nano-banana|transcribe|omni|robotics|computer-use|customtools|live|audio|vision"
    r"|embedding|aqa|exp|latest)(?:$|[-_0-9])"
)
# Dated or numbered snapshots of a model: `gemini-2.0-flash-001`, `gemini-2.5-flash-preview-09-2025`.
_GEMINI_SNAPSHOT = re.compile(r"-(?:\d{3}|\d{2}-\d{4})$")
_GEMINI_VERSION = re.compile(r"^gemini-(\d+)(?:\.(\d+))?-(.+)$")
_GEMINI_TIERS = ("carbon", "neon", "argon", "hydrogen")
_KEY_PARAM = re.compile(r"([?&]key=)[^&\s\"']+")
_REASON_LIMIT = 200

_cache_lock = threading.Lock()
_cache: dict[tuple[Path, int, int], dict[str, Any]] = {}


# --- Storage --------------------------------------------------------------------


def catalog_path(settings: Settings | None = None) -> Path:
    """Where the catalog lives: `<data_dir>/models_catalog.json`."""
    return (settings or get_settings()).data_dir / CATALOG_FILENAME


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def load_catalog(settings: Settings | None = None) -> dict[str, Any] | None:
    """The catalog, or None when there is none or it can't be read as a JSON object. Parsed once per version of
    the file (its mtime and size), so editing it takes effect on the next call."""
    path = catalog_path(settings)
    try:
        if not path.is_file():
            return None
        stat = path.stat()
        key = (path.resolve(), stat.st_mtime_ns, stat.st_size)
    except OSError:
        return None
    with _cache_lock:
        if key in _cache:
            return _cache[key]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    with _cache_lock:
        # Only the latest version of each file is worth keeping.
        for old in [k for k in _cache if k[0] == key[0]]:
            del _cache[old]
        _cache[key] = data
    return data


def _string_map(value: Any) -> dict[str, str]:
    """`value` as a `{str: str}` dict, dropping anything else (blank keys or values, non-strings)."""
    if not isinstance(value, dict):
        return {}
    return {k: v for k, v in value.items() if isinstance(k, str) and k.strip() and isinstance(v, str) and v.strip()}


def _section(name: str, settings: Settings | None) -> dict[str, str]:
    catalog = load_catalog(settings)
    return _string_map(catalog.get(name)) if catalog else {}


def active_claude_cli_models(defaults: dict[str, str], settings: Settings | None = None) -> dict[str, str]:
    """The Claude CLI models the picker offers (chat name -> CLI `--model`): the catalog's, else `defaults`."""
    return _section("claude_cli_models", settings) or dict(defaults)


def all_claude_cli_models(defaults: dict[str, str], settings: Settings | None = None) -> dict[str, str]:
    """Every model that routes to the Claude CLI: `defaults`, the catalog's overflow (older models not in the
    picker) and its active ones, the active ones winning on the CLI `--model` they map to."""
    return {
        **defaults,
        **_section("claude_cli_overflow_models", settings),
        **_section("claude_cli_models", settings),
    }


def active_gemini_api_models(defaults: dict[str, str], settings: Settings | None = None) -> dict[str, str]:
    """The Gemini API models the picker offers (chat name -> litellm model): the catalog's, else `defaults`."""
    return _section("gemini_api_models", settings) or dict(defaults)


def save_catalog(catalog: dict[str, Any], settings: Settings | None = None) -> Path:
    """Write `catalog` atomically (a sibling temporary file, then `os.replace`) and return its path."""
    path = catalog_path(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(catalog, indent=2, ensure_ascii=False) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=".models_catalog-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    clear_cache()
    return path


def reset_catalog(settings: Settings | None = None) -> bool:
    """Remove the catalog, so the built-in models apply again. Whether there was one to remove."""
    path = catalog_path(settings)
    removed = False
    try:
        path.unlink()
        removed = True
    except FileNotFoundError:
        pass
    clear_cache()
    return removed


# --- Gemini API discovery -------------------------------------------------------


def _redact_key(text: str, api_key: str) -> str:
    """`text` without the API key in it, wherever it appears (a `?key=` / `&key=` parameter or bare)."""
    text = _KEY_PARAM.sub(r"\1REDACTED", str(text))
    if api_key:
        text = text.replace(api_key, "REDACTED")
        quoted = urllib.parse.quote(api_key, safe="")
        if quoted != api_key:
            text = text.replace(quoted, "REDACTED")
    return text


def _reason(text: Any, api_key: str) -> str:
    """A concise, redacted, one-line reason."""
    line = " ".join(_redact_key(str(text), api_key).split())
    return line if len(line) <= _REASON_LIMIT else line[: _REASON_LIMIT - 3] + "..."


def _request_json(url: str, *, body: dict[str, Any] | None = None, timeout: float) -> tuple[int, Any]:
    """GET (or POST `body` as JSON to) `url`: the HTTP status and the parsed JSON body (`{}` if it has none).
    HTTP errors come back as their status; network errors and timeouts raise."""
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=data, method="POST" if body is not None else "GET")
    if body is not None:
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 (fixed https URL)
            status, raw = response.status, response.read()
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read() if exc.fp is not None else b""
    try:
        return status, json.loads(raw.decode("utf-8")) if raw else {}
    except (UnicodeDecodeError, ValueError):
        return status, {}


def _http_error(status: int, payload: Any) -> str:
    message = ""
    if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
        message = str(payload["error"].get("message") or payload["error"].get("status") or "")
    return f"HTTP {status}: {message}" if message else f"HTTP {status}"


def _bare_gemini(name: str) -> str:
    return name.strip().removeprefix("models/")


def is_gemini_chat_candidate(entry: dict[str, Any]) -> bool:
    """Whether a Gemini API model list entry is a chat model the picker could offer."""
    if not isinstance(entry, dict):
        return False
    methods = entry.get("supportedGenerationMethods") or []
    if not isinstance(methods, list) or "generateContent" not in methods:
        return False
    name = entry.get("name")
    if not isinstance(name, str):
        return False
    bare = _bare_gemini(name).lower()
    return bare.startswith("gemini-") and not _GEMINI_NON_CHAT.search(bare)


def _dedupe_gemini(names: Sequence[str]) -> tuple[list[str], dict[str, str]]:
    """Drop a dated/numbered snapshot whose base model is also listed, and a `-preview` whose GA model is."""
    present = set(names)
    kept, skipped = [], {}
    for name in names:
        if _GEMINI_SNAPSHOT.search(name):
            base = _GEMINI_SNAPSHOT.sub("", name)
            canonical = next((b for b in (base, base.removesuffix("-preview")) if b != name and b in present), None)
            if canonical:
                skipped[name] = f"snapshot of {canonical}"
                continue
        if name.endswith("-preview") and name.removesuffix("-preview") in present:
            skipped[name] = f"preview of {name.removesuffix('-preview')}"
            continue
        kept.append(name)
    return kept, skipped


def _parse_gemini(name: str) -> tuple[int, int, str] | None:
    match = _GEMINI_VERSION.match(name.lower())
    if not match:
        return None
    return int(match.group(1)), int(match.group(2) or 0), match.group(3)


def _tier(variant: str) -> int:
    tokens = variant.lower().split("-")
    for rank, tier in enumerate(_GEMINI_TIERS):
        if tier in tokens:
            return rank
    if "pro" in tokens:
        return 4
    if "flash" in tokens:
        return 6 if "lite" in tokens else 5
    return 7


def gemini_sort_key(name: str) -> tuple[int, int, int, str]:
    """Newest generation first, then highest minor version, then tier (carbon, neon, argon, hydrogen, pro, flash,
    flash-lite, other), then the name."""
    parsed = _parse_gemini(name)
    if parsed is None:
        return (1, 1, 8, name)
    major, minor, variant = parsed
    return (-major, -minor, _tier(variant), name)


def _curate_gemini(
    names: Sequence[str], retired: set[str], skipped: dict[str, str]
) -> list[str]:
    """The newest generation, plus the previous generation's best Pro when the newest has no Pro."""
    parsed: dict[str, tuple[int, int, str]] = {}
    for name in names:
        if name.lower() in retired:
            skipped[name] = RETIRED_REASON
            continue
        version = _parse_gemini(name)
        if version is None:
            skipped[name] = LEGACY_REASON
        else:
            parsed[name] = version
    if not parsed:
        return []
    max_major = max(major for major, _, _ in parsed.values())
    keep = [name for name, (major, _, _) in parsed.items() if major == max_major]
    if not any("pro" in variant.split("-") for major, _, variant in parsed.values() if major == max_major):
        pros = [
            (name, minor, variant)
            for name, (major, minor, variant) in parsed.items()
            if major == max_major - 1 and "pro" in variant.split("-")
        ]
        if pros:
            best_minor = max(minor for _, minor, _ in pros)
            best = sorted(
                (name for name, minor, _ in pros if minor == best_minor),
                key=lambda n: ("preview" in n.split("-"), n),
            )[0]
            keep.append(best)
    for name in parsed:
        if name not in keep:
            skipped[name] = LEGACY_REASON
    return keep


def _probe_gemini(name: str, api_key: str, timeout: float) -> tuple[bool, str | None, str | None]:
    """Whether `name` answers a tiny `generateContent` call: (ok, the `modelVersion` it answered as, reason)."""
    url = f"{GEMINI_API_BASE}/models/{urllib.parse.quote(name)}:generateContent?key={urllib.parse.quote(api_key)}"
    try:
        status, payload = _request_json(url, body=GEMINI_PROBE_BODY, timeout=timeout)
    except TimeoutError:
        return False, None, f"probe timed out after {timeout:g}s"
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, TimeoutError):
            return False, None, f"probe timed out after {timeout:g}s"
        return False, None, _reason(f"probe failed: {exc.reason}", api_key)
    except Exception as exc:  # noqa: BLE001 (any network error means "not working right now")
        return False, None, _reason(f"probe failed: {exc}", api_key)
    if status != 200:
        return False, None, _reason(f"probe failed: {_http_error(status, payload)}", api_key)
    version = payload.get("modelVersion") if isinstance(payload, dict) else None
    return True, _bare_gemini(version) if isinstance(version, str) and version.strip() else None, None


def _list_gemini(api_key: str) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    token: str | None = None
    for _ in range(50):  # a hard stop, should the API ever loop on its page token
        query = {"pageSize": "200", "key": api_key}
        if token:
            query["pageToken"] = token
        status, payload = _request_json(
            f"{GEMINI_API_BASE}/models?{urllib.parse.urlencode(query)}", timeout=GEMINI_LIST_TIMEOUT_SECONDS
        )
        if status != 200:
            raise RuntimeError(_http_error(status, payload))
        if not isinstance(payload, dict):
            break
        entries += [entry for entry in payload.get("models") or [] if isinstance(entry, dict)]
        token = payload.get("nextPageToken") or None
        if not token:
            break
    return entries


def discover_gemini_models(
    *,
    settings: Settings | None = None,
    probe: bool = True,
    include_legacy: bool = False,
    probe_timeout: float = 15.0,
    exclude: Sequence[str] = (),
    retired_gemini_api: Sequence[str] = (),
) -> dict[str, Any]:
    """The Gemini API chat models available now: `{"source", "models": {name: litellm model}, "skipped": {name:
    reason}, "warnings": [...]}`. `models` is empty when nothing could be discovered (see `warnings`)."""
    settings = settings or get_settings()
    result: dict[str, Any] = {"source": None, "models": {}, "skipped": {}, "warnings": []}
    secret = settings.gemini_api_key
    raw_key = secret.get_secret_value() if hasattr(secret, "get_secret_value") else (secret or "")
    api_key = str(raw_key).strip()
    if not api_key:
        result["warnings"].append(NO_GEMINI_KEY_WARNING)
        return result
    result["source"] = "Gemini API (models.list" + (" + live probe)" if probe else ")")
    skipped: dict[str, str] = result["skipped"]

    try:
        entries = _list_gemini(api_key)
    except Exception as exc:  # noqa: BLE001
        result["warnings"].append(_reason(f"Gemini API model listing failed: {exc}", api_key))
        return result

    names = list(dict.fromkeys(_bare_gemini(e["name"]) for e in entries if is_gemini_chat_candidate(e)))
    names, duplicates = _dedupe_gemini(names)
    skipped.update(duplicates)

    excluded = {name.strip().lower() for name in exclude if name and name.strip()}
    candidates = []
    for name in names:
        if name.lower() in excluded:
            skipped[name] = EXCLUDED_REASON
        else:
            candidates.append(name)

    if not include_legacy:
        retired = {name.strip().lower() for name in retired_gemini_api}
        candidates = _curate_gemini(candidates, retired, skipped)

    working = sorted(candidates, key=gemini_sort_key)
    if probe and working:
        with ThreadPoolExecutor(max_workers=GEMINI_PROBE_WORKERS) as pool:
            outcomes = dict(zip(working, pool.map(lambda n: _probe_gemini(n, api_key, probe_timeout), working)))
        versions = {}
        for name in working:
            ok, version, reason = outcomes[name]
            if ok:
                versions[name] = version
            else:
                skipped[name] = reason or "probe failed"
        alive = [name for name in working if name in versions]
        dropped: set[str] = set()
        for name in alive:
            target = versions[name]
            if target and target != name and target in versions and target not in dropped:
                skipped[name] = f"aliased to {target}"
                dropped.add(name)
        working = [name for name in alive if name not in dropped]
        if not working and candidates:
            result["warnings"].append("No Gemini model answered the live probe; keeping existing Gemini models")

    result["models"] = {name: f"gemini/{name}" for name in working}
    if not working and not result["warnings"]:
        result["warnings"].append("No Gemini chat models found; keeping existing Gemini models")
    return result


# --- Claude CLI discovery -------------------------------------------------------


def _claude_dir() -> Path:
    configured = os.environ.get("CLAUDE_CONFIG_DIR", "").strip()
    return Path(configured).expanduser() if configured else Path.home() / ".claude"


def _claude_env() -> dict[str, str]:
    """The Claude CLI's environment: without an API key, the CLI uses the subscription it is signed in with."""
    return {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")}


def _run_cli(cmd: list[str], timeout: float) -> subprocess.CompletedProcess[str] | None:
    """Run a short `claude` command; None if it couldn't be run or timed out."""
    try:
        return subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=_claude_env(),
            timeout=timeout,
        )
    except (OSError, subprocess.SubprocessError):
        return None


def _claude_org_id(claude_bin: str) -> str | None:
    process = _run_cli([claude_bin, "auth", "status"], CLAUDE_AUTH_TIMEOUT_SECONDS)
    if process is None or process.returncode != 0:
        return None
    try:
        status = json.loads(process.stdout or "")
    except ValueError:
        return None
    org_id = status.get("orgId") if isinstance(status, dict) else None
    return org_id.strip() if isinstance(org_id, str) and org_id.strip() else None


def _newest(paths: Sequence[Path]) -> list[Path]:
    def mtime(path: Path) -> float:
        try:
            return path.stat().st_mtime
        except OSError:
            return 0.0

    return sorted(paths, key=lambda p: (mtime(p), p.name), reverse=True)


def _catalog_files(cache_dir: Path, org_id: str | None) -> list[Path]:
    """The Claude CLI's catalog cache files, best first: the org's `-cc.json`, any `-cc.json`, `published-*.json`."""
    if not cache_dir.is_dir():
        return []
    cc = _newest([p for p in cache_dir.glob("*-cc.json") if p.is_file()])
    ordered = [p for p in cc if org_id and p.name.startswith(org_id)]
    ordered += [p for p in cc if p not in ordered]
    ordered += _newest([p for p in cache_dir.glob("published-*.json") if p.is_file()])
    return ordered


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, ValueError):
        return None


def _cc_is_stale(path: Path) -> bool:
    data = _read_json(path)
    stale_at = data.get("staleAt") if isinstance(data, dict) else None
    if not isinstance(stale_at, (int, float)):
        return True
    return time.time() * 1000 >= stale_at


def _catalog_config(path: Path) -> dict[str, Any] | None:
    """The model selector config in a catalog cache file, or None if it has none."""
    data = _read_json(path)
    try:
        if path.name.endswith("-cc.json"):
            cfg = data["catalog"]["config"]
        else:
            cfg = data["document"]["surfaces"]["cc"]["model_selector_config"][0]
    except (KeyError, IndexError, TypeError):
        return None
    return cfg if isinstance(cfg, dict) and isinstance(cfg.get("models"), list) else None


def _probe_command(claude_bin: str, alias: str) -> list[str]:
    return [
        claude_bin,
        "-p",
        "Reply with OK",
        "--model",
        alias,
        "--max-turns",
        "1",
        "--no-session-persistence",
        "--output-format",
        "stream-json",
        "--verbose",
    ]


def _probe_claude(claude_bin: str, alias: str) -> str | None:
    """The model the CLI ran `alias` on, if it answered without an error."""
    process = _run_cli(_probe_command(claude_bin, alias), CLAUDE_PROBE_TIMEOUT_SECONDS)
    if process is None:
        return None
    model, is_error = None, process.returncode != 0
    for line in (process.stdout or "").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("type") == "system" and event.get("subtype") == "init" and isinstance(event.get("model"), str):
            model = event["model"]
        elif event.get("type") == "result":
            is_error = bool(event.get("is_error"))
    return None if is_error or not model else model


def discover_claude_models(
    *,
    probe: bool = True,
    force_claude_sync: bool = False,
    include_legacy: bool = False,
    include_credits: bool = False,
    exclude: Sequence[str] = (),
) -> dict[str, Any]:
    """The Claude models the local CLI offers now: `{"source", "models": {chat name: CLI --model} (the picker's),
    "overflow": {...} (older ones that still route to the CLI), "skipped", "warnings"}`."""
    result: dict[str, Any] = {"source": None, "models": {}, "overflow": {}, "skipped": {}, "warnings": []}
    excluded = {name.strip().lower() for name in exclude if name and name.strip()}
    claude_bin = shutil.which("claude")
    cache_dir = _claude_dir() / "cache" / "model-catalog"
    org_id = _claude_org_id(claude_bin) if claude_bin else None

    if probe and claude_bin:
        cc = [p for p in _catalog_files(cache_dir, org_id) if p.name.endswith("-cc.json")]
        if not cc or force_claude_sync or _cc_is_stale(cc[0]):
            # One tiny turn makes the CLI fetch its model catalog into the cache.
            if _run_cli(_probe_command(claude_bin, "haiku"), CLAUDE_PROBE_TIMEOUT_SECONDS) is None:
                result["warnings"].append("Claude CLI catalog sync call failed or timed out")

    for path in _catalog_files(cache_dir, org_id):
        cfg = _catalog_config(path)
        if cfg is None:
            continue
        result["source"] = f"Claude CLI catalog cache ({path.name})"
        targets = cfg.get("provider_alias_targets") if isinstance(cfg.get("provider_alias_targets"), dict) else {}
        target_to_alias: dict[str, str] = {}
        for alias, target in targets.items():
            default = target.get("default") if isinstance(target, dict) else None
            if isinstance(alias, str) and isinstance(default, str) and default.strip():
                target_to_alias.setdefault(default.strip(), alias)
        for m in cfg["models"]:
            if not isinstance(m, dict) or not isinstance(m.get("id"), str) or not m["id"].strip():
                continue
            model_id = m["id"].strip()
            if model_id.lower() in excluded:
                result["skipped"][model_id] = EXCLUDED_REASON
                continue
            if m.get("billing") == "usage_credits" and not include_credits:
                result["skipped"][model_id] = CREDITS_REASON
                continue
            cli_arg = target_to_alias.get(model_id, model_id)
            if m.get("section") == "main" or include_legacy:
                result["models"][model_id] = cli_arg
            else:
                result["overflow"][model_id] = cli_arg
        if not result["models"]:
            result["warnings"].append("The Claude CLI catalog cache lists no models; keeping existing Claude models")
        return result

    if not claude_bin:
        result["warnings"].append(NO_CLAUDE_WARNING)
        return result
    if not probe:
        result["warnings"].append(
            "No Claude CLI catalog cache found (run without --no-probe to sync it); keeping existing Claude models"
        )
        return result

    result["source"] = "Claude CLI alias probe"
    with ThreadPoolExecutor(max_workers=len(CLAUDE_PROBE_ALIASES)) as pool:
        models = list(pool.map(lambda alias: _probe_claude(claude_bin, alias), CLAUDE_PROBE_ALIASES))
    for alias, model in zip(CLAUDE_PROBE_ALIASES, models):
        if model is None:
            result["skipped"][alias] = "probe failed"
        elif model.lower() in excluded:
            result["skipped"][model] = EXCLUDED_REASON
        else:
            result["models"].setdefault(model, alias)
    if not result["models"]:
        result["warnings"].append("No Claude CLI model answered the probe; keeping existing Claude models")
    return result


# --- Refresh --------------------------------------------------------------------


def _diff(before: dict[str, str], after: dict[str, str]) -> dict[str, list[str]]:
    return {
        "added": [name for name in after if name not in before],
        "removed": [name for name in before if name not in after],
        "kept": [name for name in after if name in before],
    }


def _utcnow() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def refresh_models(
    *,
    settings: Settings | None = None,
    refresh_gemini: bool = True,
    refresh_claude: bool = True,
    probe: bool = True,
    force_claude_sync: bool = False,
    include_legacy: bool = False,
    include_credits: bool = False,
    probe_timeout: float = 15.0,
    exclude: Sequence[str] = (),
    dry_run: bool = False,
    default_claude_models: dict[str, str] | None = None,
    default_gemini_models: dict[str, str] | None = None,
    retired_gemini_api: Sequence[str] = (),
) -> dict[str, Any]:
    """Discover the available models, update the catalog (unless `dry_run`) and return a JSON-ready summary. A
    provider not refreshed, or one that finds nothing, keeps its current models."""
    settings = settings or get_settings()
    default_claude = dict(default_claude_models or {})
    default_gemini = dict(default_gemini_models or {})
    existing = load_catalog(settings) or {}

    claude_before = active_claude_cli_models(default_claude, settings)
    overflow_before = _string_map(existing.get("claude_cli_overflow_models"))
    gemini_before = active_gemini_api_models(default_gemini, settings)

    claude_after, overflow_after, gemini_after = dict(claude_before), dict(overflow_before), dict(gemini_before)
    claude: dict[str, Any] = {"refreshed": refresh_claude, "source": None, "skipped": {}, "warnings": []}
    gemini: dict[str, Any] = {"refreshed": refresh_gemini, "source": None, "skipped": {}, "warnings": []}

    if refresh_claude:
        found = discover_claude_models(
            probe=probe,
            force_claude_sync=force_claude_sync,
            include_legacy=include_legacy,
            include_credits=include_credits,
            exclude=exclude,
        )
        claude.update(source=found["source"], skipped=found["skipped"], warnings=found["warnings"])
        if found["models"]:
            claude_after, overflow_after = found["models"], found["overflow"]
    if refresh_gemini:
        found = discover_gemini_models(
            settings=settings,
            probe=probe,
            include_legacy=include_legacy,
            probe_timeout=probe_timeout,
            exclude=exclude,
            retired_gemini_api=retired_gemini_api,
        )
        gemini.update(source=found["source"], skipped=found["skipped"], warnings=found["warnings"])
        if found["models"]:
            gemini_after = found["models"]

    claude.update(models=list(claude_after), overflow=list(overflow_after), **_diff(claude_before, claude_after))
    gemini.update(models=list(gemini_after), **_diff(gemini_before, gemini_after))

    updated_at = _utcnow()
    path = catalog_path(settings)
    if not dry_run:
        path = save_catalog(
            {
                "version": CATALOG_VERSION,
                "updated_at": updated_at,
                "claude_cli_models": claude_after,
                "claude_cli_overflow_models": overflow_after,
                "gemini_api_models": gemini_after,
            },
            settings,
        )
    return {
        "version": CATALOG_VERSION,
        "updated_at": updated_at,
        "catalog_path": str(path),
        "dry_run": dry_run,
        "models": list(dict.fromkeys([*claude_after, *gemini_after])),
        "claude": claude,
        "gemini": gemini,
    }
