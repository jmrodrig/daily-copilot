"""Autodesk Vault Basic 2025 for CAD mode: a Python wrapper around the C# bridge (`vault_bridge/VaultBridge.exe`).

Connection cascade (the bridge does 1 and 2, this module 3):
1. Inventor's own Vault sign-in, through the Daily Copilot Inventor add-in (`auth_source: inventor_addin`);
2. a standalone VDF login from `COPILOT_VAULT_*` (`auth_source: standalone_vdf`);
3. the local synced working folder (the space's `vault_folder`, else `COPILOT_VAULT_LOCAL_ROOT`,
   `auth_source: local_workspace`): reads still work, tagged `"source": "local_workspace_fallback"`.

A space can also use *Inventor working folder mode* (`use_vault=False`): the bridge is never started and CAD files
are read straight from `inventor_working_folder`. `settings_for_space` gives the `Settings` whose `vault_local_root`
is the folder a space works in, and every function below takes those `settings`.

Policy:
- Reads (search, list, details, read-only download) never check anything out.
- Check-out / undo check-out: CAD mode with WRITE DIRECTLY only, and not while Inventor holds unsaved edits.
- Check-in always needs the user's approval, in every mode: the agent can only `propose_vault_checkin`; the chat's
  approval card calls `apply_vault_checkin` (`POST /api/cad/apply-checkin`).
"""

import importlib.util
import json
import os
import stat
import subprocess
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any

import cad_inventor
import history
from config import Settings, get_settings
from schemas import ApplyVaultCheckinRequest, InventorVaultMcpSettings, ProposedVaultCheckin, VaultCheckinFileItem

BRIDGE_TIMEOUT_SECONDS = 60
SKIPPED_DIRS = {"_v", "oldversions"}
SEARCH_DEFAULT_LIMIT = 50
SEARCH_MAX_LIMIT = 200
CHECKIN_SOURCE = "copilot_vault_approved"
LOCAL_SOURCE = "local_workspace_fallback"
_KIND_RANK = {"part": 0, "derived_part": 1, "assembly": 2, "drawing": 3, "other": 4}


class VaultError(Exception):
    """A Vault operation failed; the message is safe to show (no passwords)."""


class CheckinConflict(VaultError):
    """A check-in can't go ahead because of unsaved or changed files (HTTP 409)."""


# --- Paths ----------------------------------------------------------------------------


NO_ROOT_MESSAGE = "No working folder is set: choose one in Space Preferences > MCP servers"


def _root_opt(settings: Settings) -> Path | None:
    return Path(settings.vault_local_root) if settings.vault_local_root else None


def _root(settings: Settings) -> Path:
    root = _root_opt(settings)
    if root is None:
        raise VaultError(NO_ROOT_MESSAGE)
    return root


def working_root(mcp: InventorVaultMcpSettings, settings: Settings | None = None) -> Path | None:
    """The folder a space's CAD tools work in: its Vault folder (else `COPILOT_VAULT_LOCAL_ROOT`) in Vault mode, its
    Inventor working folder otherwise; None when none is set."""
    settings = settings or get_settings()
    if mcp.use_vault:
        raw = mcp.vault_folder or settings.vault_local_root
    else:
        raw = mcp.inventor_working_folder
    return Path(raw) if raw else None


def settings_for_space(mcp: InventorVaultMcpSettings, settings: Settings | None = None) -> Settings:
    """`settings` with `vault_local_root` set to the space's working folder (None when it has none)."""
    settings = settings or get_settings()
    return settings.model_copy(update={"vault_local_root": working_root(mcp, settings)})


def local_to_vault(local: str | Path, settings: Settings | None = None) -> str | None:
    """`C:\\CAD\\Projects\\P5002\\a.ipt` -> `$/Projects/P5002/a.ipt`; None outside the working folder."""
    settings = settings or get_settings()
    root = _root_opt(settings)
    if root is None:
        return None
    try:
        rel = Path(os.path.normpath(str(local))).relative_to(os.path.normpath(str(root)))
    except ValueError:
        return None
    parts = rel.parts
    return "$" + ("/" + "/".join(parts) if parts else "")


def vault_to_local(vault_path: str, settings: Settings | None = None) -> Path:
    settings = settings or get_settings()
    rel = PurePosixPath(vault_path.replace("\\", "/").strip().removeprefix("$").lstrip("/"))
    if ".." in rel.parts:
        raise VaultError(f"Bad Vault path: {vault_path}")
    return _root(settings).joinpath(*rel.parts)


def _is_vault_path(path: str) -> bool:
    return path.strip().startswith("$")


def _norm(path: str | Path) -> str:
    return os.path.normcase(os.path.normpath(str(path)))


# --- The bridge process -----------------------------------------------------------------


def bridge_exe() -> Path:
    from vault_bridge import build

    return build.EXE


def bridge_built() -> bool:
    return bridge_exe().is_file()


def ensure_bridge(settings: Settings | None = None) -> Path:
    """`VaultBridge.exe`, compiling it first when missing."""
    settings = settings or get_settings()
    from vault_bridge import build

    if not build.EXE.is_file():
        try:
            build.build(settings.vault_client_dir, settings.inventor_bin_dir)
        except build.BuildError as exc:
            raise VaultError(f"The Vault bridge isn't built and could not be: {exc}") from exc
    return build.EXE


def bridge_env(settings: Settings) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("COPILOT_VAULT_")}
    env["COPILOT_VAULT_CLIENT_DIR"] = str(settings.vault_client_dir)
    env["COPILOT_INVENTOR_BIN_DIR"] = str(settings.inventor_bin_dir)
    env["COPILOT_VAULT_AUTH"] = settings.vault_auth
    for key, value in (
        ("COPILOT_VAULT_SERVER", settings.vault_server),
        ("COPILOT_VAULT_NAME", settings.vault_name),
        ("COPILOT_VAULT_USER", settings.vault_user),
        ("COPILOT_VAULT_PASSWORD", settings.vault_password.get_secret_value() if settings.vault_password else None),
    ):
        if value:
            env[key] = value
    return env


def scrub(text: str, settings: Settings) -> str:
    """`text` with the Vault password (if any) masked."""
    if settings.vault_password:
        secret = settings.vault_password.get_secret_value()
        if secret:
            text = text.replace(secret, "***")
    return text


def call_bridge(request: dict[str, Any], settings: Settings | None = None, *, timeout: int = BRIDGE_TIMEOUT_SECONDS) -> dict[str, Any]:
    """Send one JSON request to `VaultBridge.exe` and return its JSON response. A response with `not_connected`
    means no Vault session could be had (see the module doc); anything else wrong raises `VaultError`."""
    settings = settings or get_settings()
    exe = ensure_bridge(settings)
    try:
        proc = subprocess.run(
            [str(exe)],
            input=json.dumps(request),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=bridge_env(settings),
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise VaultError(f"The Vault bridge did not answer within {timeout} seconds") from exc
    except OSError as exc:
        raise VaultError(scrub(f"The Vault bridge could not start: {exc}", settings)) from exc
    out = scrub(proc.stdout or "", settings).strip()
    try:
        data = json.loads(out)
    except ValueError:
        raise VaultError(scrub(f"The Vault bridge gave no valid answer: {(out or proc.stderr or '')[-500:]}", settings)) from None
    if not isinstance(data, dict):
        raise VaultError("The Vault bridge gave an unexpected answer")
    return data


def _server_call(request: dict[str, Any], settings: Settings, use_vault: bool = True) -> dict[str, Any] | None:
    """The bridge's answer, or None when no Vault session is available (use the local fallback). A failed
    operation (`ok: false` without `not_connected`) raises `VaultError`. Without `use_vault` the bridge is never
    called: the answer is always "unavailable"."""
    if not use_vault:
        return {"__unavailable__": "Inventor working folder mode: Vault is not used"}
    try:
        data = call_bridge(request, settings)
    except VaultError as exc:
        if request.get("op") in ("checkout", "undo_checkout", "checkin"):
            raise
        return {"__unavailable__": str(exc)}
    if data.get("not_connected"):
        return {"__unavailable__": data.get("reason") or "No Vault session"}
    if not data.get("ok", False):
        raise VaultError(str(data.get("error") or "The Vault operation failed"))
    return data


# --- Local workspace fallback --------------------------------------------------------------


def _is_read_only(path: Path) -> bool:
    try:
        attrs = getattr(path.stat(), "st_file_attributes", None)
    except OSError:
        return False
    if attrs is not None:
        return bool(attrs & stat.FILE_ATTRIBUTE_READONLY)
    return not os.access(path, os.W_OK)


def _local_info(path: Path, settings: Settings) -> dict[str, Any]:
    info = path.stat()
    return {
        "name": path.name,
        "vault_path": local_to_vault(path, settings),
        "local_path": str(path),
        "size": info.st_size,
        "modified": datetime.fromtimestamp(info.st_mtime).isoformat(),
        "read_only": _is_read_only(path),
        "source": LOCAL_SOURCE,
    }


def _skipped(name: str, include_old: bool) -> bool:
    return not include_old and name.lower() in SKIPPED_DIRS


def _local_status(settings: Settings, reason: str | None) -> dict[str, Any]:
    root = _root_opt(settings)
    return {
        "ok": True,
        "connected": False,
        "auth_source": "local_workspace",
        "source": LOCAL_SOURCE,
        "local_root": str(root) if root else None,
        "local_root_exists": bool(root and root.is_dir()),
        "reason": reason,
    }


def _local_search(
    settings: Settings, query: str, vault_folder: str | None, extensions: list[str] | None, limit: int, include_old: bool
) -> dict[str, Any]:
    start = vault_to_local(vault_folder, settings) if vault_folder else _root(settings)
    if not start.is_dir():
        raise VaultError(f"Folder not found in the local workspace: {start}")
    terms = query.lower().split()
    exts = {e.lower() if e.startswith(".") else f".{e.lower()}" for e in extensions or []}
    files: list[dict[str, Any]] = []
    truncated = False
    for dirpath, dirnames, filenames in os.walk(start):
        dirnames[:] = sorted(d for d in dirnames if not _skipped(d, include_old))
        for name in sorted(filenames):
            lower = name.lower()
            if terms and not all(t in lower for t in terms):
                continue
            if exts and Path(name).suffix.lower() not in exts:
                continue
            if len(files) >= limit:
                truncated = True
                break
            files.append(_local_info(Path(dirpath) / name, settings))
        if truncated:
            break
    return {"ok": True, "files": files, "count": len(files), "truncated": truncated, "auth_source": "local_workspace", "source": LOCAL_SOURCE}


def _local_list(settings: Settings, vault_folder: str, include_old: bool) -> dict[str, Any]:
    folder = vault_to_local(vault_folder, settings)
    if not folder.is_dir():
        raise VaultError(f"Folder not found in the local workspace: {folder}")
    folders, files = [], []
    for entry in sorted(folder.iterdir(), key=lambda p: p.name.lower()):
        if entry.is_dir():
            if not _skipped(entry.name, include_old):
                folders.append({"name": entry.name, "vault_path": local_to_vault(entry, settings)})
        elif entry.is_file():
            files.append(_local_info(entry, settings))
    return {
        "ok": True, "vault_folder": local_to_vault(folder, settings), "folders": folders, "files": files,
        "auth_source": "local_workspace", "source": LOCAL_SOURCE,
    }


def _local_details(settings: Settings, vault_path: str) -> dict[str, Any]:
    path = vault_to_local(vault_path, settings)
    if not path.is_file():
        raise VaultError(f"File not found in the local workspace: {path}")
    details = _local_info(path, settings)
    uses = []
    if path.suffix.lower() in cad_inventor.CAD_SUFFIXES:
        uses = [{"name": Path(p).name, "local_path": p, "vault_path": local_to_vault(p, settings)}
                for p in cad_inventor.get_cad_child_paths(path)]
    return {"ok": True, **details, "uses": uses, "where_used": [], "history": [], "auth_source": "local_workspace"}


# --- Read tools ------------------------------------------------------------------------------


def vault_status(settings: Settings | None = None, use_vault: bool = True) -> dict[str, Any]:
    settings = settings or get_settings()
    data = _server_call({"op": "status"}, settings, use_vault)
    if data is None or "__unavailable__" in data:
        return _local_status(settings, (data or {}).get("__unavailable__"))
    root = _root_opt(settings)
    return {**data, "local_root": data.get("local_root") or (str(root) if root else None)}


def vault_search(
    query: str = "",
    vault_folder: str | None = None,
    extensions: list[str] | None = None,
    limit: int = SEARCH_DEFAULT_LIMIT,
    include_old_versions: bool = False,
    settings: Settings | None = None,
    use_vault: bool = True,
) -> dict[str, Any]:
    settings = settings or get_settings()
    limit = max(1, min(int(limit or SEARCH_DEFAULT_LIMIT), SEARCH_MAX_LIMIT))
    request = {"op": "search", "query": query, "vault_folder": vault_folder, "extensions": extensions or [], "limit": limit}
    data = _server_call(request, settings, use_vault)
    if data is None or "__unavailable__" in data:
        return _local_search(settings, query, vault_folder, extensions, limit, include_old_versions)
    return data


def vault_list_folder(
    vault_folder: str = "$", include_old_versions: bool = False, settings: Settings | None = None, use_vault: bool = True
) -> dict[str, Any]:
    settings = settings or get_settings()
    data = _server_call({"op": "list_folder", "vault_folder": vault_folder or "$"}, settings, use_vault)
    if data is None or "__unavailable__" in data:
        return _local_list(settings, vault_folder or "$", include_old_versions)
    return data


def vault_file_details(vault_path: str, settings: Settings | None = None, use_vault: bool = True) -> dict[str, Any]:
    settings = settings or get_settings()
    vault_path = _as_vault_path(vault_path, settings)
    data = _server_call({"op": "file_details", "vault_path": vault_path}, settings, use_vault)
    if data is None or "__unavailable__" in data:
        return _local_details(settings, vault_path)
    return data


def _as_vault_path(path: str, settings: Settings) -> str:
    """A `$/...` path for `path`, which may be a local path inside the working folder."""
    if _is_vault_path(path):
        return path.replace("\\", "/")
    vault = local_to_vault(path, settings)
    if vault is None:
        raise VaultError(f"{path} is not a Vault path ($/...) or inside {_root(settings)}")
    return vault


def cache_dir(settings: Settings) -> Path:
    return Path(settings.data_dir) / "vault_cache"


def fetch_readonly(vault_path: str, settings: Settings | None = None, use_vault: bool = True) -> Path:
    """A local copy of a Vault file for reading, never checked out: the synced working folder's copy when present,
    else downloaded into `<data_dir>/vault_cache/`."""
    settings = settings or get_settings()
    local = vault_to_local(vault_path, settings)
    if local.is_file():
        return local
    data = _server_call(
        {"op": "acquire_readonly", "vault_path": vault_path, "target_dir": str(cache_dir(settings))}, settings, use_vault
    )
    if data is None or "__unavailable__" in data:
        reason = (data or {}).get("__unavailable__", "")
        raise VaultError(f"{vault_path} isn't in the local workspace and Vault isn't reachable ({reason})")
    result = Path(str(data.get("local_path")))
    if not result.is_file():
        raise VaultError(f"Vault did not deliver {vault_path}")
    return result


def vault_acquire_readonly(vault_path: str, settings: Settings | None = None, use_vault: bool = True) -> dict[str, Any]:
    settings = settings or get_settings()
    vault_path = _as_vault_path(vault_path, settings)
    path = fetch_readonly(vault_path, settings, use_vault)
    return {"ok": True, "vault_path": vault_path, "local_path": str(path), "checked_out": False}


# --- Check-out / undo (write directly + CAD mode) --------------------------------------------


def _require_write_cad(action: str, access_mode: str, cad_mode: bool) -> None:
    if not cad_mode or access_mode != "write_directly":
        raise VaultError(f"{action} is only allowed in CAD mode with WRITE DIRECTLY access; ask the user to switch")


def _refuse_if_dirty(local: Path) -> None:
    status = cad_inventor.inventor_status()
    if status.get("modal_dialog_blocking"):
        raise VaultError(status["error"])
    if _norm(local) in {_norm(p) for p in (d["path"] for d in status.get("documents", []) if d["dirty"])}:
        raise VaultError(f"{local.name} has unsaved edits in Inventor: save or close it there first")


def vault_checkout(
    vault_path: str, *, access_mode: str = "", cad_mode: bool = False, settings: Settings | None = None
) -> dict[str, Any]:
    settings = settings or get_settings()
    _require_write_cad("Vault check-out", access_mode, cad_mode)
    vault_path = _as_vault_path(vault_path, settings)
    _refuse_if_dirty(vault_to_local(vault_path, settings))
    data = _server_call({"op": "checkout", "vault_path": vault_path}, settings)
    if data is None or "__unavailable__" in data:
        raise VaultError(f"Vault isn't reachable ({(data or {}).get('__unavailable__', '')}): can't check out")
    return data


def vault_undo_checkout(
    vault_path: str, *, access_mode: str = "", cad_mode: bool = False, settings: Settings | None = None
) -> dict[str, Any]:
    settings = settings or get_settings()
    _require_write_cad("Undoing a Vault check-out", access_mode, cad_mode)
    vault_path = _as_vault_path(vault_path, settings)
    _refuse_if_dirty(vault_to_local(vault_path, settings))
    data = _server_call({"op": "undo_checkout", "vault_path": vault_path}, settings)
    if data is None or "__unavailable__" in data:
        raise VaultError(f"Vault isn't reachable ({(data or {}).get('__unavailable__', '')}): can't undo the check-out")
    return data


# --- Approval-gated check-in -------------------------------------------------------------------


def _ranked(items: list[VaultCheckinFileItem]) -> list[VaultCheckinFileItem]:
    return sorted(items, key=lambda i: _KIND_RANK.get(i.kind, 4))  # stable: ties keep their given order


def _kinds(paths: list[Path], children: dict[str, list[str]]) -> dict[str, str]:
    kinds = {}
    for path in paths:
        kind = cad_inventor.doc_kind(path)
        if kind == "part" and any(Path(c).suffix.lower() == ".ipt" for c in children[_norm(path)]):
            kind = "derived_part"
        kinds[_norm(path)] = kind if kind in _KIND_RANK else "other"
    return kinds


def _inside_root(path: Path, settings: Settings) -> bool:
    return local_to_vault(path, settings) is not None


def _child_vault_paths(children: list[str], settings: Settings) -> list[str]:
    return [v for c in children if (v := local_to_vault(c, settings)) is not None]


def propose_vault_checkin(
    paths: list[str], comment: str = "", keep_checked_out: bool = False, settings: Settings | None = None
) -> ProposedVaultCheckin:
    """What a check-in of `paths` would do, for the user's approval card. Changes nothing in Vault."""
    settings = settings or get_settings()
    if not paths:
        raise VaultError("Give at least one file to check in")
    locals_: list[Path] = []
    for raw in paths:
        local = vault_to_local(raw, settings) if _is_vault_path(raw) else Path(raw)
        if not local.is_file():
            raise VaultError(f"No such file: {local}")
        if not _inside_root(local, settings):
            raise VaultError(f"{local} is outside the Vault working folder {_root(settings)}")
        locals_.append(local)

    warnings: list[str] = []
    try:
        dirty_all = cad_inventor.get_dirty_open_documents()
    except cad_inventor.CadError:
        dirty_all = []
    dirty = [p for p in dirty_all if _norm(p) in {_norm(x) for x in locals_}]
    if dirty:
        warnings.append("Unsaved edits in Inventor: save " + ", ".join(Path(p).name for p in dirty) + " before approving.")

    children = {_norm(p): cad_inventor.get_cad_child_paths(p) for p in locals_}
    kinds = _kinds(locals_, children)
    connected = vault_status(settings).get("connected", False)
    if not connected:
        warnings.append("Vault isn't reachable right now: the check-in will fail until it is.")
    items: list[VaultCheckinFileItem] = []
    for local in locals_:
        vault_path = local_to_vault(local, settings)
        item = VaultCheckinFileItem(
            path=str(local),
            vault_path=vault_path,
            file_hash=cad_inventor.sha256_file(local),
            kind=kinds[_norm(local)],
            child_vault_paths=_child_vault_paths(children[_norm(local)], settings),
        )
        if connected:
            try:
                details = vault_file_details(vault_path, settings)
                item.current_version = details.get("version")
                item.checked_out_to_me = bool(details.get("checked_out_to_me"))
                if details.get("checked_out") and not item.checked_out_to_me:
                    warnings.append(f"{local.name} is checked out to {details.get('checked_out_by') or 'another user'}.")
                elif not details.get("checked_out"):
                    warnings.append(f"{local.name} is not checked out: check it out before checking it in.")
            except VaultError:
                item.is_new = True
        items.append(item)
    return ProposedVaultCheckin(
        files=_ranked(items),
        comment=comment.strip(),
        keep_checked_out=bool(keep_checked_out),
        dirty_documents=dirty,
        warnings=warnings,
    )


def apply_vault_checkin(request: ApplyVaultCheckinRequest, db: Any, settings: Settings | None = None) -> dict[str, Any]:
    """Carry out a check-in the user approved: re-check unsaved edits and file hashes (`CheckinConflict`), then check
    in bottom-up through the bridge, logging each file in the history."""
    settings = settings or get_settings()
    local_files: list[tuple[Path, VaultCheckinFileItem]] = []
    for item in request.files:
        local = Path(item.path)
        if not local.is_file():
            raise VaultError(f"No such file: {local}")
        if not _inside_root(local, settings):
            raise VaultError(f"{local} is outside the Vault working folder {_root(settings)}")
        local_files.append((local, item))

    try:
        dirty_all = cad_inventor.get_dirty_open_documents()
    except cad_inventor.CadError:
        dirty_all = []
    wanted = {_norm(p) for p, _ in local_files}
    dirty = [p for p in dirty_all if _norm(p) in wanted]
    if dirty:
        raise CheckinConflict("Save in Inventor first: unsaved edits in " + ", ".join(Path(p).name for p in dirty))
    for local, item in local_files:
        if cad_inventor.sha256_file(local) != item.file_hash:
            raise CheckinConflict(f"{local.name} changed since the check-in was proposed; ask the Co-pilot to propose it again")

    children = {_norm(p): cad_inventor.get_cad_child_paths(p) for p, _ in local_files}
    kinds = _kinds([p for p, _ in local_files], children)
    ordered = sorted(local_files, key=lambda pi: _KIND_RANK.get(kinds[_norm(pi[0])], 4))
    results: list[dict[str, Any]] = []
    for local, item in ordered:
        vault_path = local_to_vault(local, settings)
        folder = vault_path.rsplit("/", 1)[0] if "/" in vault_path else "$"
        reply = _server_call(
            {
                "op": "checkin",
                "local_path": str(local),
                "vault_path": vault_path,
                "vault_folder": folder,
                "comment": request.comment,
                "keep_checked_out": request.keep_checked_out,
                "child_vault_paths": _child_vault_paths(children[_norm(local)], settings),
            },
            settings,
        )
        if reply is None or "__unavailable__" in reply:
            return {"ok": False, "results": results, "error": f"Vault isn't reachable: {(reply or {}).get('__unavailable__', '')}"}
        results.append({"path": str(local), "vault_path": vault_path, "version": reply.get("version"), "ok": True})
        history.record(
            db,
            "VaultFile",
            vault_path,
            "checkin",
            {"path": str(local), "version": reply.get("version"), "comment": request.comment,
             "keep_checked_out": request.keep_checked_out, "auth_source": reply.get("auth_source"),
             "file_hash": item.file_hash},
            source=CHECKIN_SOURCE,
        )
        db.commit()
    return {"ok": True, "results": results}


# --- Add-in installer (scripts/install_inventor_bridge.py) ------------------------------------------


def _installer() -> Any:
    script = Path(__file__).resolve().parent.parent / "scripts" / "install_inventor_bridge.py"
    spec = importlib.util.spec_from_file_location("install_inventor_bridge", script)
    if spec is None or spec.loader is None:
        raise VaultError("scripts/install_inventor_bridge.py is missing")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def addin_installed() -> bool:
    try:
        return bool(_installer().is_installed())
    except Exception:  # noqa: BLE001
        return False


def install_addin(settings: Settings | None = None) -> dict[str, Any]:
    """Build the bridge and write the Inventor add-in manifest."""
    settings = settings or get_settings()
    from vault_bridge import build

    try:
        outcome = build.build(settings.vault_client_dir, settings.inventor_bin_dir)
    except build.BuildError as exc:
        raise VaultError(f"The Inventor bridge could not be built: {exc}") from exc
    manifest = _installer().install_addin()
    return {"ok": True, "manifest": str(manifest), "build": outcome, "restart_inventor": True}
