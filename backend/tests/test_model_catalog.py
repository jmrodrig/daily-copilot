"""The hot-reloadable model catalog (`model_catalog`), `POST /api/models/refresh` and `scripts/refresh_models.py`.

Every HTTP request and CLI run is faked: nothing here reaches the network or runs the real `claude`."""

import importlib.util
import json
import os
import subprocess
import sys
import time
import urllib.error
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

import agent
import main
import model_catalog
from config import Settings

API_KEY = "AIzaSECRET-test-key-123"
REPO_ROOT = Path(__file__).resolve().parents[2]


# --- Fixtures & fakes -----------------------------------------------------------


@pytest.fixture
def settings(data_dirs, monkeypatch):
    """The test settings (data_dir under tmp_path), with a Gemini API key, for both the agent and the catalog."""
    data_dirs.gemini_api_key = SecretStr(API_KEY)
    data_dirs.chat_model = "claude-opus-5-5"
    monkeypatch.setattr(agent, "get_settings", lambda: data_dirs)
    return data_dirs


def entry(name, methods=("generateContent", "countTokens")):
    return {"name": f"models/{name}", "supportedGenerationMethods": list(methods)}


class FakeGemini:
    """The Gemini API: a model list (in pages) and per-model `generateContent` answers."""

    def __init__(self, names=(), pages=None):
        self.pages = pages if pages is not None else [[entry(n) for n in names]]
        self.probes = {}  # name -> (status, payload) or an exception to raise
        self.calls = []
        self.list_error = None

    def __call__(self, url, *, body=None, timeout):
        self.calls.append({"url": url, "body": body, "timeout": timeout})
        if body is None:
            if self.list_error is not None:
                raise self.list_error
            page = 0
            if "pageToken=" in url:
                page = int(url.split("pageToken=")[1].split("&")[0].removeprefix("p"))
            payload = {"models": self.pages[page]}
            if page + 1 < len(self.pages):
                payload["nextPageToken"] = f"p{page + 1}"
            return 200, payload
        name = url.split("/models/")[1].split(":generateContent")[0]
        outcome = self.probes.get(name, (200, {"modelVersion": name}))
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome

    @property
    def probed(self):
        return sorted(c["url"].split("/models/")[1].split(":")[0] for c in self.calls if c["body"] is not None)


@pytest.fixture
def gemini(monkeypatch):
    fake = FakeGemini()
    monkeypatch.setattr(model_catalog, "_request_json", fake)
    return fake


class FakeClaude:
    """The `claude` CLI: `auth status`, and `-p` runs that may write the catalog cache."""

    def __init__(self, cache_dir):
        self.cache_dir = cache_dir
        self.org_id = "org-1"
        self.runs = []
        self.on_sync = None  # called on a `-p` run, e.g. to write the cache
        self.probe_models = {"opus": "claude-opus-5-5", "sonnet": "claude-sonnet-5-5", "haiku": "claude-haiku-5-5"}
        self.probe_errors = set()

    def __call__(self, cmd, timeout):
        self.runs.append({"cmd": cmd, "timeout": timeout})
        if cmd[1:3] == ["auth", "status"]:
            if self.org_id is None:
                return SimpleNamespace(returncode=1, stdout="Not logged in", stderr="")
            return SimpleNamespace(returncode=0, stdout=json.dumps({"loggedIn": True, "orgId": self.org_id}), stderr="")
        if self.on_sync is not None:
            self.on_sync()
        alias = cmd[cmd.index("--model") + 1]
        init = {"type": "system", "subtype": "init", "model": self.probe_models.get(alias, alias)}
        result = {"type": "result", "is_error": alias in self.probe_errors, "result": "OK"}
        return SimpleNamespace(returncode=0, stdout=f"{json.dumps(init)}\nnot json\n{json.dumps(result)}\n", stderr="")

    @property
    def model_runs(self):
        return [r["cmd"] for r in self.runs if r["cmd"][1] == "-p"]


@pytest.fixture
def claude_dir(tmp_path, monkeypatch):
    root = tmp_path / "claude-config"
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(root))
    return root


@pytest.fixture
def claude(claude_dir, monkeypatch):
    fake = FakeClaude(claude_dir / "cache" / "model-catalog")
    monkeypatch.setattr(model_catalog.shutil, "which", lambda name: "C:/npm/claude.cmd" if name == "claude" else None)
    monkeypatch.setattr(model_catalog, "_run_cli", fake)
    return fake


@pytest.fixture
def no_claude(claude_dir, monkeypatch):
    monkeypatch.setattr(model_catalog.shutil, "which", lambda name: None)
    monkeypatch.setattr(model_catalog, "_run_cli", lambda cmd, timeout: pytest.fail("the CLI must not run"))


CLAUDE_MODELS = [
    {"id": "claude-opus-5-5", "section": "main"},
    {"id": "claude-sonnet-5-5", "section": "main"},
    {"id": "claude-fable-5-2", "section": "main", "billing": "usage_credits"},
    {"id": "claude-haiku-5-5", "section": "main"},
    {"id": "claude-haiku-4-5-20251001", "section": "overflow"},
    {"id": "claude-opus-4-6", "section": "overflow"},
    {"id": "claude-sonnet-4-6", "section": "overflow"},
    "not a model",
    {"section": "main"},
]
ALIASES = {
    "opus": {"default": "claude-opus-5-5", "per_provider": {"vertex": "claude-opus-4-6"}},
    "sonnet": {"default": "claude-sonnet-5-5"},
    "haiku": {"default": "claude-haiku-5-5"},
    "fable": {"default": "claude-fable-5-2"},
    "broken": {"default": ""},
}


def write_cc(cache_dir, name, models=CLAUDE_MODELS, aliases=ALIASES, stale_in_ms=3_600_000, mtime=None):
    cache_dir.mkdir(parents=True, exist_ok=True)
    data = {"version": 2, "catalog": {"config": {"models": models, "provider_alias_targets": aliases}}}
    if stale_in_ms is not None:
        data["staleAt"] = time.time() * 1000 + stale_in_ms
    path = cache_dir / name
    path.write_text(json.dumps(data), encoding="utf-8")
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


def write_published(cache_dir, name="published-abc.json", models=CLAUDE_MODELS, aliases=ALIASES):
    cache_dir.mkdir(parents=True, exist_ok=True)
    cfg = {"models": models, "provider_alias_targets": aliases}
    data = {"document": {"surfaces": {"cc": {"model_selector_config": [cfg]}}}}
    path = cache_dir / name
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def refresh(**kwargs):
    kwargs.setdefault("default_claude_models", agent.CLAUDE_CLI_MODELS)
    kwargs.setdefault("default_gemini_models", agent.GEMINI_API_MODELS)
    kwargs.setdefault("retired_gemini_api", tuple(agent.RETIRED_GEMINI_API_MODELS))
    return model_catalog.refresh_models(**kwargs)


# --- Storage & hot reload -------------------------------------------------------


def test_catalog_path_is_under_the_data_dir(settings, tmp_path):
    assert model_catalog.catalog_path() == tmp_path / "data" / "models_catalog.json"
    other = Settings(_env_file=None, data_dir=tmp_path / "elsewhere")
    assert model_catalog.catalog_path(other) == (tmp_path / "elsewhere" / "models_catalog.json").resolve()


def test_no_catalog_means_the_defaults(settings):
    assert model_catalog.load_catalog() is None
    assert model_catalog.active_claude_cli_models({"a": "b"}) == {"a": "b"}
    assert model_catalog.all_claude_cli_models({"a": "b"}) == {"a": "b"}
    assert model_catalog.active_gemini_api_models({"g": "gemini/g"}) == {"g": "gemini/g"}


@pytest.mark.parametrize("text", ["{not json", "[1, 2]", '"a string"', ""])
def test_a_broken_catalog_is_ignored(settings, text):
    path = model_catalog.catalog_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")

    assert model_catalog.load_catalog() is None
    assert model_catalog.active_gemini_api_models({"g": "gemini/g"}) == {"g": "gemini/g"}
    assert agent.list_models(settings)[:3] == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]


def test_a_catalog_directory_is_ignored(settings):
    model_catalog.catalog_path().mkdir(parents=True)
    assert model_catalog.load_catalog() is None


def test_invalid_entries_are_dropped_and_empty_sections_fall_back(settings):
    model_catalog.save_catalog(
        {
            "claude_cli_models": {},
            "claude_cli_overflow_models": {"claude-old": "claude-old", "bad": 1, "": "x", "blank": " "},
            "gemini_api_models": ["not", "a", "dict"],
        }
    )

    assert model_catalog.active_claude_cli_models({"a": "b"}) == {"a": "b"}
    assert model_catalog.all_claude_cli_models({"a": "b"}) == {"a": "b", "claude-old": "claude-old"}
    assert model_catalog.active_gemini_api_models({"g": "gemini/g"}) == {"g": "gemini/g"}


def test_all_claude_models_merge_defaults_overflow_and_active(settings):
    model_catalog.save_catalog(
        {
            "claude_cli_models": {"claude-opus-5-5": "opus", "claude-x": "x-alias"},
            "claude_cli_overflow_models": {"claude-opus-4-8": "claude-opus-4-8", "claude-x": "claude-x"},
        }
    )

    merged = model_catalog.all_claude_cli_models({"claude-opus-4-6": "claude-opus-4-6", "claude-opus-5-5": "old"})

    assert merged == {
        "claude-opus-4-6": "claude-opus-4-6",
        "claude-opus-5-5": "opus",
        "claude-opus-4-8": "claude-opus-4-8",
        "claude-x": "x-alias",  # active wins over overflow
    }


def test_save_catalog_writes_formatted_json_atomically(settings):
    path = model_catalog.save_catalog({"version": 1, "gemini_api_models": {"gemini-4-neon": "gemini/gemini-4-neon"}})

    assert path == model_catalog.catalog_path()
    text = path.read_text(encoding="utf-8")
    assert text.endswith("}\n")
    assert '\n  "version": 1' in text
    assert json.loads(text)["gemini_api_models"] == {"gemini-4-neon": "gemini/gemini-4-neon"}
    assert [p.name for p in path.parent.iterdir()] == ["models_catalog.json"]  # no temporary file left


def test_save_catalog_leaves_no_temp_file_when_it_fails(settings, monkeypatch):
    def fail(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr(model_catalog.os, "replace", fail)

    with pytest.raises(OSError):
        model_catalog.save_catalog({"version": 1})

    assert list(model_catalog.catalog_path().parent.iterdir()) == []


def test_load_catalog_is_cached_until_the_file_changes(settings, monkeypatch):
    model_catalog.save_catalog({"gemini_api_models": {"gemini-a": "gemini/gemini-a"}})
    first = model_catalog.load_catalog()
    reads = []
    real_read = Path.read_text
    monkeypatch.setattr(Path, "read_text", lambda self, *a, **k: reads.append(self) or real_read(self, *a, **k))

    assert model_catalog.load_catalog() is first
    assert reads == []

    # Edited behind its back (another process, e.g. the refresh script): read again.
    path = model_catalog.catalog_path()
    path.write_text(json.dumps({"gemini_api_models": {"gemini-bb": "gemini/gemini-bb"}}), encoding="utf-8")
    os.utime(path, ns=(time.time_ns() + 5_000_000_000, time.time_ns() + 5_000_000_000))

    assert model_catalog.active_gemini_api_models({}) == {"gemini-bb": "gemini/gemini-bb"}
    assert reads


def test_reset_catalog(settings):
    assert model_catalog.reset_catalog() is False
    model_catalog.save_catalog({"gemini_api_models": {"gemini-a": "gemini/gemini-a"}})

    assert model_catalog.reset_catalog() is True
    assert not model_catalog.catalog_path().exists()
    assert model_catalog.active_gemini_api_models({"g": "gemini/g"}) == {"g": "gemini/g"}


def test_saving_the_catalog_changes_the_models_at_once(settings, notes_dir, monkeypatch):
    monkeypatch.setattr(main, "init_db", lambda: None)
    with TestClient(main.app) as client:
        assert client.get("/api/models").json() == agent.list_models()
        assert "gemini-4-neon" in client.get("/api/models").json()

        model_catalog.save_catalog(
            {
                "version": 1,
                "claude_cli_models": {"claude-opus-6": "opus", "claude-haiku-5-5": "haiku"},
                "claude_cli_overflow_models": {"claude-opus-4-8": "claude-opus-4-8"},
                "gemini_api_models": {"gemini-5-neon": "gemini/gemini-5-neon"},
            }
        )

        assert client.get("/api/models").json() == ["claude-opus-5-5", "claude-opus-6", "claude-haiku-5-5", "gemini-5-neon"]
        assert agent.list_models() == ["claude-opus-5-5", "claude-opus-6", "claude-haiku-5-5", "gemini-5-neon"]
        assert agent.chat_model_id("gemini-5-neon", settings) == "gemini/gemini-5-neon"
        assert agent.is_claude_cli_model("claude-opus-6")
        # Older models still route to the CLI: the overflow ones and the built-in ones.
        assert agent.is_claude_cli_model("claude-opus-4-8")
        assert agent.is_claude_cli_model("claude-opus-4-6")
        assert not agent.is_claude_cli_model("gemini-5-neon")

        assert model_catalog.reset_catalog()

        assert client.get("/api/models").json() == agent.list_models()
        assert agent.list_models() == [*agent.CLAUDE_CLI_MODELS, *agent.GEMINI_API_MODELS]
        assert not agent.is_claude_cli_model("claude-opus-6")
        assert agent.chat_model_id("gemini-4-neon", settings) == "gemini/gemini-4-neon"


def test_a_catalog_model_runs_on_the_cli_with_its_mapped_alias(settings, notes_dir, monkeypatch):
    model_catalog.save_catalog(
        {
            "claude_cli_models": {"claude-opus-6": "opus"},
            "claude_cli_overflow_models": {"claude-opus-4-8": "claude-opus-4-8"},
        }
    )
    runs = []
    result = '{"type": "system", "subtype": "init"}\n{"type": "result", "is_error": false, "result": "Hi"}\n'
    monkeypatch.setattr(agent.shutil, "which", lambda name: "C:/npm/claude.cmd" if name == "claude" else None)
    monkeypatch.setattr(
        agent.subprocess, "run", lambda cmd, **kw: runs.append(cmd) or SimpleNamespace(stdout=result, stderr="", returncode=0)
    )
    monkeypatch.setattr(main, "init_db", lambda: None)

    with TestClient(main.app) as client:
        for picked in ("claude-opus-6", "claude-opus-4-8"):
            payload = {"messages": [{"role": "user", "content": "Hi"}], "model": picked}
            assert client.post("/api/chat", json=payload).json()["reply"] == "Hi"

    assert [cmd[cmd.index("--model") + 1] for cmd in runs] == ["opus", "claude-opus-4-8"]


def test_a_re_enabled_retired_model_is_used_as_is(settings):
    # Refreshed with --include-legacy: the catalog offers gemini-3.8-flash again, so it isn't aliased away.
    model_catalog.save_catalog({"gemini_api_models": {"gemini-3.8-flash": "gemini/gemini-3.8-flash"}})

    assert agent.bare_model_name("gemini-3.8-flash") == "gemini-3.8-flash"
    assert agent.chat_model_id("gemini-3.8-flash", settings) == "gemini/gemini-3.8-flash"
    assert "gemini-3.8-flash" in agent.list_models()
    # Still retired for the ones the catalog doesn't offer.
    assert agent.bare_model_name("gemini-3.5-flash") == "gemini-4-hydrogen"


# --- Gemini: filtering ----------------------------------------------------------


@pytest.mark.parametrize(
    "name",
    [
        "gemini-4-neon",
        "gemini-3.1-pro-preview",
        "gemini-2.5-flash-lite",
        "gemini-3-flash",
    ],
)
def test_gemini_chat_candidates(name):
    assert model_catalog.is_gemini_chat_candidate(entry(name))


@pytest.mark.parametrize(
    "name",
    [
        "gemini-2.5-flash-preview-tts",
        "gemini-3-pro-image-preview",
        "gemini-2.5-flash-image",
        "gemini-3-nano-banana",
        "gemini-4-transcribe",
        "gemini-4-omni",
        "gemini-robotics-er-1.5-preview",
        "gemini-2.5-computer-use-preview-10-2025",
        "gemini-3.1-pro-preview-customtools",
        "gemini-2.5-flash-live-preview",
        "gemini-2.5-flash-native-audio-preview",
        "gemini-pro-vision",
        "gemini-embedding-001",
        "gemini-aqa",
        "gemini-2.0-flash-exp",
        "gemini-exp-1206",
        "gemini-flash-latest",
        "gemini-pro-latest",
        "gemma-3-27b-it",
        "lyria-realtime-exp",
        "antigravity-preview",
        "deep-research-pro-preview",
        "imagen-4.0-generate-001",
    ],
)
def test_gemini_non_chat_models_are_not_candidates(name):
    assert not model_catalog.is_gemini_chat_candidate(entry(name))


def test_gemini_needs_generate_content():
    assert not model_catalog.is_gemini_chat_candidate(entry("gemini-4-neon", methods=("embedContent",)))
    assert not model_catalog.is_gemini_chat_candidate({"supportedGenerationMethods": ["generateContent"]})
    assert not model_catalog.is_gemini_chat_candidate("gemini-4-neon")


def test_discover_gemini_filters_and_dedupes(settings, gemini):
    gemini.pages = [
        [
            entry("gemini-3.1-flash-lite"),
            entry("gemini-3.1-flash-lite-preview"),  # its GA model is listed
            entry("gemini-2.0-flash"),
            entry("gemini-2.0-flash-001"),  # a numbered snapshot
            entry("gemini-2.5-flash"),
            entry("gemini-2.5-flash-preview-09-2025"),  # a dated snapshot
            entry("gemini-2.5-flash-preview-tts"),
            entry("gemini-3-pro-image-preview"),
            entry("gemini-flash-latest"),
            entry("gemma-3-27b-it"),
            entry("lyria-realtime-exp"),
            entry("deep-research-pro-preview"),
            entry("antigravity-preview"),
            entry("gemini-2.5-computer-use-preview-10-2025"),
            entry("gemini-3.1-pro-preview-customtools"),
            entry("gemini-embedding-001", methods=("embedContent",)),
            entry("gemini-3.9-zeta-001"),  # a snapshot without its base: kept
        ]
    ]

    found = model_catalog.discover_gemini_models(probe=False, include_legacy=True)

    assert sorted(found["models"]) == sorted(
        ["gemini-3.1-flash-lite", "gemini-2.0-flash", "gemini-2.5-flash", "gemini-3.9-zeta-001"]
    )
    assert found["skipped"]["gemini-3.1-flash-lite-preview"] == "preview of gemini-3.1-flash-lite"
    assert found["skipped"]["gemini-2.0-flash-001"] == "snapshot of gemini-2.0-flash"
    assert found["skipped"]["gemini-2.5-flash-preview-09-2025"] == "snapshot of gemini-2.5-flash"
    assert found["models"]["gemini-2.0-flash"] == "gemini/gemini-2.0-flash"
    assert found["warnings"] == []
    assert gemini.probed == []


def test_discover_gemini_follows_pages(settings, gemini):
    gemini.pages = [[entry("gemini-4-neon")], [entry("gemini-4-argon")], [entry("gemini-4-hydrogen")]]

    found = model_catalog.discover_gemini_models(probe=False)

    assert list(found["models"]) == ["gemini-4-neon", "gemini-4-argon", "gemini-4-hydrogen"]
    list_calls = [c for c in gemini.calls if c["body"] is None]
    assert len(list_calls) == 3
    assert "pageSize=200" in list_calls[0]["url"] and "pageToken" not in list_calls[0]["url"]
    assert "pageToken=p1" in list_calls[1]["url"] and "pageToken=p2" in list_calls[2]["url"]
    assert all(c["timeout"] == 15 for c in list_calls)


def test_discover_gemini_without_a_key(settings, gemini):
    settings.gemini_api_key = None

    found = model_catalog.discover_gemini_models()

    assert found["models"] == {}
    assert found["warnings"] == ["COPILOT_GEMINI_API_KEY is not set; keeping existing Gemini models"]
    assert gemini.calls == []


def test_discover_gemini_listing_failure_never_leaks_the_key(settings, gemini):
    gemini.list_error = urllib.error.URLError(
        f"connection refused for https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key={API_KEY}"
    )

    found = model_catalog.discover_gemini_models()

    assert found["models"] == {}
    assert len(found["warnings"]) == 1
    assert "Gemini API model listing failed" in found["warnings"][0]
    assert API_KEY not in json.dumps(found)
    assert "key=REDACTED" in found["warnings"][0]


def test_discover_gemini_listing_http_error(settings, monkeypatch):
    monkeypatch.setattr(
        model_catalog, "_request_json", lambda url, **kw: (403, {"error": {"message": f"API key {API_KEY} invalid"}})
    )

    found = model_catalog.discover_gemini_models()

    assert found["models"] == {}
    assert "HTTP 403" in found["warnings"][0]
    assert API_KEY not in json.dumps(found)


def test_redact_key():
    assert model_catalog._redact_key(f"GET /models?key={API_KEY}&pageSize=1", API_KEY) == "GET /models?key=REDACTED&pageSize=1"
    assert model_catalog._redact_key(f"bad key {API_KEY}.", API_KEY) == "bad key REDACTED."
    assert model_catalog._redact_key("x?key=other-key", API_KEY) == "x?key=REDACTED"
    assert model_catalog._redact_key("nothing here", "") == "nothing here"


# --- Gemini: curation -----------------------------------------------------------

GENERATIONS = [
    "gemini-4-carbon",
    "gemini-4-neon",
    "gemini-4-argon",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.5-flash",
    "gemini-3.6-flash",
    "gemini-3.1-pro-preview",
    "gemini-3-pro-preview",
    "gemini-3.1-flash-lite",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
]


def test_curation_keeps_the_newest_generation_and_the_previous_pro(settings, gemini):
    gemini.pages = [[entry(n) for n in GENERATIONS]]

    found = model_catalog.discover_gemini_models(probe=False, retired_gemini_api=("gemini-3.8-flash", "gemini-3.5-flash"))

    assert list(found["models"]) == [
        "gemini-4-carbon",
        "gemini-4-neon",
        "gemini-4-argon",
        "gemini-4-hydrogen",
        "gemini-3.1-pro-preview",
    ]
    assert found["skipped"]["gemini-3.8-flash"] == "retired/decommissioned"
    assert found["skipped"]["gemini-3.5-flash"] == "retired/decommissioned"
    for older in ("gemini-3.6-flash", "gemini-3-pro-preview", "gemini-3.1-flash-lite", "gemini-2.5-pro", "gemini-2.5-flash"):
        assert found["skipped"][older] == "older generation (pass --include-legacy to include)"


def test_curation_prefers_a_ga_pro_on_a_tie(settings, gemini):
    gemini.pages = [[entry(n) for n in ("gemini-4-neon", "gemini-3.1-pro-preview", "gemini-3.1-pro-max")]]

    found = model_catalog.discover_gemini_models(probe=False)

    assert list(found["models"]) == ["gemini-4-neon", "gemini-3.1-pro-max"]


def test_curation_adds_no_previous_pro_when_the_newest_has_one(settings, gemini):
    gemini.pages = [[entry(n) for n in ("gemini-4-neon", "gemini-4-pro", "gemini-3.1-pro-preview", "gemini-alpha")]]

    found = model_catalog.discover_gemini_models(probe=False)

    assert list(found["models"]) == ["gemini-4-neon", "gemini-4-pro"]
    assert found["skipped"]["gemini-3.1-pro-preview"].startswith("older generation")
    assert found["skipped"]["gemini-alpha"].startswith("older generation")  # unparsed


def test_include_legacy_keeps_every_generation_and_retired_models(settings, gemini):
    gemini.pages = [[entry(n) for n in GENERATIONS]]

    found = model_catalog.discover_gemini_models(
        probe=False, include_legacy=True, retired_gemini_api=("gemini-3.8-flash", "gemini-3.5-flash")
    )

    assert sorted(found["models"]) == sorted(GENERATIONS)
    assert found["skipped"] == {}


def test_exclude_drops_a_model(settings, gemini):
    gemini.pages = [[entry(n) for n in ("gemini-4-neon", "gemini-4-argon")]]

    found = model_catalog.discover_gemini_models(probe=False, exclude=["GEMINI-4-ARGON", " "])

    assert list(found["models"]) == ["gemini-4-neon"]
    assert found["skipped"]["gemini-4-argon"] == "excluded by user"


def test_gemini_sort_order():
    names = [
        "gemini-3.1-flash-lite",
        "gemini-3.1-pro-preview",
        "gemini-4-hydrogen",
        "gemini-3.1-flash",
        "gemini-4-argon",
        "gemini-4-zeta",
        "gemini-something",
        "gemini-4-carbon",
        "gemini-4-neon",
        "gemini-3.6-flash",
    ]

    assert sorted(names, key=model_catalog.gemini_sort_key) == [
        "gemini-4-carbon",
        "gemini-4-neon",
        "gemini-4-argon",
        "gemini-4-hydrogen",
        "gemini-4-zeta",
        "gemini-3.6-flash",
        "gemini-3.1-pro-preview",
        "gemini-3.1-flash",
        "gemini-3.1-flash-lite",
        "gemini-something",
    ]


# --- Gemini: live probing -------------------------------------------------------


def test_probe_drops_models_that_fail(settings, gemini):
    gemini.pages = [[entry(n) for n in ("gemini-4-neon", "gemini-4-argon", "gemini-4-hydrogen", "gemini-4-carbon")]]
    gemini.probes = {
        "gemini-4-carbon": (404, {"error": {"code": 404, "message": "This model is no longer available to new users."}}),
        "gemini-4-argon": TimeoutError("timed out"),
        "gemini-4-hydrogen": urllib.error.URLError(f"reset by peer on ...:generateContent?key={API_KEY}"),
    }

    found = model_catalog.discover_gemini_models(probe_timeout=7.5)

    assert list(found["models"]) == ["gemini-4-neon"]
    assert found["skipped"]["gemini-4-carbon"] == "probe failed: HTTP 404: This model is no longer available to new users."
    assert found["skipped"]["gemini-4-argon"] == "probe timed out after 7.5s"
    assert found["skipped"]["gemini-4-hydrogen"].startswith("probe failed:")
    assert API_KEY not in json.dumps(found)
    probe_calls = [c for c in gemini.calls if c["body"] is not None]
    assert {c["timeout"] for c in probe_calls} == {7.5}
    assert probe_calls[0]["body"] == {
        "contents": [{"parts": [{"text": "Reply with OK"}]}],
        "generationConfig": {"maxOutputTokens": 64},
    }
    assert all(c["url"].endswith(f":generateContent?key={API_KEY}") for c in probe_calls)


def test_probe_timeout_wrapped_in_url_error(settings, gemini):
    gemini.pages = [[entry("gemini-4-neon"), entry("gemini-4-argon")]]
    gemini.probes = {"gemini-4-argon": urllib.error.URLError(TimeoutError("timed out"))}

    found = model_catalog.discover_gemini_models(probe_timeout=3)

    assert list(found["models"]) == ["gemini-4-neon"]
    assert found["skipped"]["gemini-4-argon"] == "probe timed out after 3s"


def test_probe_never_leaks_the_key_from_an_error_body(settings, gemini):
    gemini.pages = [[entry("gemini-4-neon"), entry("gemini-4-argon")]]
    gemini.probes = {"gemini-4-argon": (400, {"error": {"message": f"API key not valid: {API_KEY}"}})}

    found = model_catalog.discover_gemini_models()

    assert API_KEY not in json.dumps(found)
    assert "REDACTED" in found["skipped"]["gemini-4-argon"]


def test_probe_dedupes_redirected_aliases(settings, gemini):
    gemini.pages = [[entry(n) for n in ("gemini-3.5-flash", "gemini-3.6-flash", "gemini-3.1-pro")]]
    gemini.probes = {
        "gemini-3.5-flash": (200, {"modelVersion": "gemini-3.6-flash"}),
        "gemini-3.1-pro": (200, {"modelVersion": "gemini-3.1-pro-002"}),  # a snapshot not in the set: kept
    }

    found = model_catalog.discover_gemini_models(include_legacy=True)

    assert list(found["models"]) == ["gemini-3.6-flash", "gemini-3.1-pro"]
    assert found["skipped"]["gemini-3.5-flash"] == "aliased to gemini-3.6-flash"


def test_probe_failure_of_every_model_keeps_none_and_warns(settings, gemini):
    gemini.pages = [[entry("gemini-4-neon")]]
    gemini.probes = {"gemini-4-neon": (404, {})}

    found = model_catalog.discover_gemini_models()

    assert found["models"] == {}
    assert found["skipped"]["gemini-4-neon"] == "probe failed: HTTP 404"
    assert found["warnings"] == ["No Gemini model answered the live probe; keeping existing Gemini models"]


def test_no_probe_makes_no_generate_content_call(settings, gemini):
    gemini.pages = [[entry("gemini-4-neon")]]

    model_catalog.discover_gemini_models(probe=False)

    assert gemini.probed == []


def test_request_json_returns_http_errors_as_a_status(monkeypatch):
    import io

    def urlopen(request, timeout):
        assert request.get_method() == "POST" and request.get_header("Content-type") == "application/json"
        raise urllib.error.HTTPError(request.full_url, 404, "Not Found", {}, io.BytesIO(b'{"error": {"message": "gone"}}'))

    monkeypatch.setattr(model_catalog.urllib.request, "urlopen", urlopen)

    assert model_catalog._request_json("https://x/models/m:generateContent", body={"a": 1}, timeout=1) == (
        404,
        {"error": {"message": "gone"}},
    )


# --- Claude ---------------------------------------------------------------------


def test_claude_catalog_cache_for_the_org_comes_first(settings, claude):
    write_cc(claude.cache_dir, "org-1-abc-cc.json", mtime=1_000)
    write_cc(claude.cache_dir, "org-2-abc-cc.json", models=[{"id": "claude-other", "section": "main"}], mtime=2_000)

    found = model_catalog.discover_claude_models()

    assert found["source"] == "Claude CLI catalog cache (org-1-abc-cc.json)"
    assert found["models"] == {"claude-opus-5-5": "opus", "claude-sonnet-5-5": "sonnet", "claude-haiku-5-5": "haiku"}
    assert found["overflow"] == {
        "claude-haiku-4-5-20251001": "claude-haiku-4-5-20251001",
        "claude-opus-4-6": "claude-opus-4-6",
        "claude-sonnet-4-6": "claude-sonnet-4-6",
    }
    assert found["skipped"] == {"claude-fable-5-2": "requires usage credits (pass --include-credits to include)"}
    assert found["warnings"] == []
    assert claude.model_runs == []  # fresh cache: no sync


def test_claude_newest_cache_without_an_org(settings, claude):
    claude.org_id = None
    write_cc(claude.cache_dir, "org-1-abc-cc.json", mtime=1_000)
    write_cc(claude.cache_dir, "org-2-abc-cc.json", models=[{"id": "claude-other", "section": "main"}], mtime=2_000)

    found = model_catalog.discover_claude_models()

    assert found["models"] == {"claude-other": "claude-other"}


def test_claude_published_catalog_is_the_fallback(settings, claude):
    write_published(claude.cache_dir)

    found = model_catalog.discover_claude_models(probe=False)

    assert found["source"] == "Claude CLI catalog cache (published-abc.json)"
    assert list(found["models"]) == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]
    assert claude.model_runs == []


def test_claude_broken_cc_falls_through_to_published(settings, claude):
    claude.cache_dir.mkdir(parents=True)
    (claude.cache_dir / "org-1-x-cc.json").write_text("{broken", encoding="utf-8")
    write_published(claude.cache_dir)

    found = model_catalog.discover_claude_models(probe=False)

    assert found["source"] == "Claude CLI catalog cache (published-abc.json)"


def test_claude_include_credits_and_legacy(settings, claude):
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    found = model_catalog.discover_claude_models(include_credits=True, include_legacy=True)

    assert list(found["models"]) == [
        "claude-opus-5-5",
        "claude-sonnet-5-5",
        "claude-fable-5-2",
        "claude-haiku-5-5",
        "claude-haiku-4-5-20251001",
        "claude-opus-4-6",
        "claude-sonnet-4-6",
    ]
    assert found["models"]["claude-fable-5-2"] == "fable"
    assert found["overflow"] == {}
    assert found["skipped"] == {}


def test_claude_exclude(settings, claude):
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    found = model_catalog.discover_claude_models(exclude=["Claude-Haiku-5-5"])

    assert "claude-haiku-5-5" not in found["models"]
    assert found["skipped"]["claude-haiku-5-5"] == "excluded by user"


@pytest.mark.parametrize(
    ("stale_in_ms", "force", "syncs"),
    [(3_600_000, False, 0), (-1, False, 1), (None, False, 1), (3_600_000, True, 1)],
)
def test_claude_syncs_a_stale_or_forced_cache(settings, claude, stale_in_ms, force, syncs):
    write_cc(claude.cache_dir, "org-1-abc-cc.json", stale_in_ms=stale_in_ms)

    model_catalog.discover_claude_models(force_claude_sync=force)

    assert len(claude.model_runs) == syncs
    if syncs:
        assert claude.model_runs[0] == [
            "C:/npm/claude.cmd",
            "-p",
            "Reply with OK",
            "--model",
            "haiku",
            "--max-turns",
            "1",
            "--no-session-persistence",
            "--output-format",
            "stream-json",
            "--verbose",
        ]


def test_claude_sync_writes_the_missing_cache(settings, claude):
    claude.on_sync = lambda: write_cc(claude.cache_dir, "org-1-new-cc.json")

    found = model_catalog.discover_claude_models()

    assert len(claude.model_runs) == 1
    assert found["source"] == "Claude CLI catalog cache (org-1-new-cc.json)"
    assert "claude-opus-5-5" in found["models"]


def test_claude_alias_probe_when_no_cache_exists(settings, claude):
    claude.probe_errors = {"sonnet"}

    found = model_catalog.discover_claude_models()

    assert found["source"] == "Claude CLI alias probe"
    assert found["models"] == {"claude-opus-5-5": "opus", "claude-haiku-5-5": "haiku"}
    assert found["skipped"] == {"sonnet": "probe failed"}
    # One sync call (no cache), then the three probes.
    assert len(claude.model_runs) == 4
    assert {cmd[cmd.index("--model") + 1] for cmd in claude.model_runs} == {"opus", "sonnet", "haiku"}


def test_claude_no_cache_and_no_probe(settings, claude):
    found = model_catalog.discover_claude_models(probe=False)

    assert found["models"] == {}
    assert "No Claude CLI catalog cache found" in found["warnings"][0]
    assert claude.model_runs == []


def test_claude_not_installed(settings, no_claude):
    found = model_catalog.discover_claude_models()

    assert found["models"] == {}
    assert found["warnings"] == [
        "Claude CLI (`claude`) not found and no local catalog cache available; keeping existing Claude models"
    ]


def test_claude_not_installed_still_reads_the_cache(settings, no_claude, claude_dir):
    write_cc(claude_dir / "cache" / "model-catalog", "org-1-abc-cc.json", stale_in_ms=-1)

    found = model_catalog.discover_claude_models()

    assert "claude-opus-5-5" in found["models"]


def test_claude_env_has_no_api_keys(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-x")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "tok")

    env = model_catalog._claude_env()

    assert "ANTHROPIC_API_KEY" not in env and "ANTHROPIC_AUTH_TOKEN" not in env


def test_run_cli_uses_no_stdin_and_a_clean_env(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-x")
    calls = []
    monkeypatch.setattr(
        model_catalog.subprocess,
        "run",
        lambda cmd, **kw: calls.append(kw) or SimpleNamespace(returncode=0, stdout="", stderr=""),
    )

    model_catalog._run_cli(["claude", "auth", "status"], 10)

    assert calls[0]["stdin"] is subprocess.DEVNULL
    assert calls[0]["timeout"] == 10
    assert calls[0]["encoding"] == "utf-8" and calls[0]["errors"] == "replace"
    assert "ANTHROPIC_API_KEY" not in calls[0]["env"]


def test_run_cli_timeout_is_none(monkeypatch):
    def run(cmd, **kw):
        raise subprocess.TimeoutExpired(cmd, 10)

    monkeypatch.setattr(model_catalog.subprocess, "run", run)

    assert model_catalog._run_cli(["claude"], 10) is None


# --- refresh_models -------------------------------------------------------------


def test_refresh_writes_the_catalog(settings, gemini, claude):
    gemini.pages = [[entry(n) for n in GENERATIONS]]
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    result = refresh()

    catalog = json.loads(model_catalog.catalog_path().read_text(encoding="utf-8"))
    assert catalog["version"] == 1
    assert catalog["updated_at"].endswith("Z")
    assert catalog["claude_cli_models"] == {"claude-opus-5-5": "opus", "claude-sonnet-5-5": "sonnet", "claude-haiku-5-5": "haiku"}
    assert "claude-opus-4-6" in catalog["claude_cli_overflow_models"]
    assert list(catalog["gemini_api_models"]) == [
        "gemini-4-carbon",
        "gemini-4-neon",
        "gemini-4-argon",
        "gemini-4-hydrogen",
        "gemini-3.1-pro-preview",
    ]
    assert API_KEY not in model_catalog.catalog_path().read_text(encoding="utf-8")

    assert result["dry_run"] is False
    assert result["catalog_path"] == str(model_catalog.catalog_path())
    assert result["gemini"]["added"] == ["gemini-4-carbon"]
    assert result["gemini"]["removed"] == []
    assert result["claude"]["removed"] == ["claude-opus-4-6", "claude-sonnet-4-6"]  # moved to overflow
    assert result["claude"]["kept"] == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]
    json.dumps(result)  # JSON-serializable

    # Hot reload: the agent sees it at once, and the older Claude models still route to the CLI.
    assert agent.list_models()[1:] == [
        "claude-sonnet-5-5",
        "claude-haiku-5-5",
        "gemini-4-carbon",
        "gemini-4-neon",
        "gemini-4-argon",
        "gemini-4-hydrogen",
        "gemini-3.1-pro-preview",
    ]
    assert agent.is_claude_cli_model("claude-opus-4-6")
    assert agent.is_claude_cli_model("claude-haiku-4-5-20251001")


def test_refresh_dry_run_writes_nothing(settings, gemini, claude):
    gemini.pages = [[entry("gemini-5-neon")]]
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    result = refresh(dry_run=True)

    assert result["dry_run"] is True
    assert not model_catalog.catalog_path().exists()
    assert result["gemini"]["models"] == ["gemini-5-neon"]
    assert "gemini-4-neon" in result["gemini"]["removed"]


def test_a_provider_that_finds_nothing_keeps_its_models(settings, gemini, no_claude):
    settings.gemini_api_key = None
    model_catalog.save_catalog(
        {
            "claude_cli_models": {"claude-opus-6": "opus"},
            "claude_cli_overflow_models": {"claude-opus-4-8": "claude-opus-4-8"},
        }
    )

    result = refresh()

    catalog = model_catalog.load_catalog()
    assert catalog["claude_cli_models"] == {"claude-opus-6": "opus"}
    assert catalog["claude_cli_overflow_models"] == {"claude-opus-4-8": "claude-opus-4-8"}
    assert catalog["gemini_api_models"] == agent.GEMINI_API_MODELS
    assert result["claude"]["warnings"] and result["gemini"]["warnings"]
    assert result["claude"]["added"] == result["claude"]["removed"] == []
    assert result["gemini"]["kept"] == list(agent.GEMINI_API_MODELS)


def test_a_failed_gemini_probe_keeps_the_defaults(settings, gemini, no_claude):
    gemini.pages = [[entry("gemini-5-neon")]]
    gemini.probes = {"gemini-5-neon": (404, {})}

    refresh(refresh_claude=False)

    assert model_catalog.load_catalog()["gemini_api_models"] == agent.GEMINI_API_MODELS


def test_refresh_one_provider_only(settings, gemini, claude):
    gemini.pages = [[entry("gemini-5-neon")]]
    write_cc(claude.cache_dir, "org-1-abc-cc.json", models=[{"id": "claude-opus-6", "section": "main"}])

    result = refresh(refresh_claude=False)

    assert result["claude"]["refreshed"] is False
    assert claude.runs == []
    catalog = model_catalog.load_catalog()
    assert catalog["claude_cli_models"] == agent.CLAUDE_CLI_MODELS
    assert catalog["gemini_api_models"] == {"gemini-5-neon": "gemini/gemini-5-neon"}

    result = refresh(refresh_gemini=False)

    assert result["gemini"]["refreshed"] is False
    catalog = model_catalog.load_catalog()
    assert catalog["claude_cli_models"] == {"claude-opus-6": "claude-opus-6"}
    assert catalog["gemini_api_models"] == {"gemini-5-neon": "gemini/gemini-5-neon"}


# --- POST /api/models/refresh ---------------------------------------------------


@pytest.fixture
def client(settings, notes_dir, monkeypatch):
    monkeypatch.setattr(main, "init_db", lambda: None)
    with TestClient(main.app) as client:
        yield client


def test_refresh_endpoint(client, gemini, claude):
    gemini.pages = [[entry(n) for n in GENERATIONS]]
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    response = client.post("/api/models/refresh")

    assert response.status_code == 200
    body = response.json()
    assert body["models"] == client.get("/api/models").json()
    assert body["models"][:3] == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]
    assert "gemini-4-carbon" in body["models"]
    assert "gemini-3.8-flash" not in body["models"]
    assert body["gemini"]["skipped"]["gemini-3.8-flash"] == "retired/decommissioned"
    assert body["dry_run"] is False
    assert model_catalog.catalog_path().exists()
    assert API_KEY not in response.text


def test_refresh_endpoint_options(client, gemini, claude):
    gemini.pages = [[entry(n) for n in GENERATIONS]]
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    body = client.post("/api/models/refresh?probe=false&include_legacy=true&include_credits=true").json()

    assert gemini.probed == []
    assert "gemini-2.5-flash" in body["models"]
    assert "claude-fable-5-2" in body["models"]


def test_refresh_endpoint_with_nothing_found_keeps_the_models(client, settings, gemini, no_claude):
    settings.gemini_api_key = None
    before = client.get("/api/models").json()

    body = client.post("/api/models/refresh").json()

    assert body["models"] == before
    assert body["claude"]["warnings"] and body["gemini"]["warnings"]


# --- scripts/refresh_models.py --------------------------------------------------


@pytest.fixture
def script():
    spec = importlib.util.spec_from_file_location("refresh_models_script", REPO_ROOT / "scripts" / "refresh_models.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_script_dry_run(settings, gemini, claude, script, capsys):
    gemini.pages = [[entry(n) for n in GENERATIONS]]
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    assert script.main(["--dry-run"]) == 0

    out = capsys.readouterr().out
    assert not model_catalog.catalog_path().exists()
    assert "Dry run" in out
    assert "gemini-4-hydrogen" in out and "gemini-3.1-pro-preview" in out
    assert "gemini-3.8-flash: retired/decommissioned" in out
    assert "claude-haiku-5-5" in out
    assert API_KEY not in out


def test_script_writes_the_catalog(settings, gemini, claude, script, capsys):
    gemini.pages = [[entry(n) for n in GENERATIONS]]
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    assert script.main([]) == 0

    out = capsys.readouterr().out
    assert model_catalog.catalog_path().exists()
    assert "No backend restart required." in out


def test_script_json(settings, gemini, claude, script, capsys):
    gemini.pages = [[entry("gemini-4-neon")]]
    write_cc(claude.cache_dir, "org-1-abc-cc.json")

    assert script.main(["--json", "--gemini-only", "--no-probe", "--exclude", "gemini-4-argon"]) == 0

    result = json.loads(capsys.readouterr().out)
    assert result["claude"]["refreshed"] is False
    assert result["gemini"]["models"] == ["gemini-4-neon"]
    assert gemini.probed == []
    assert claude.runs == []


def test_script_passes_its_options(settings, script, monkeypatch, capsys):
    seen = {}

    def fake_refresh(**kwargs):
        seen.update(kwargs)
        info = {"refreshed": True, "source": "x", "models": [], "skipped": {}, "warnings": []}
        return {"dry_run": True, "catalog_path": "p", "models": [], "claude": dict(info), "gemini": dict(info)}

    monkeypatch.setattr(script.model_catalog, "refresh_models", fake_refresh)

    script.main(
        [
            "--claude-only",
            "--force",
            "--include-legacy",
            "--include-credits",
            "--probe-timeout",
            "4.5",
            "--exclude",
            "a",
            "--exclude",
            "b",
            "--dry-run",
        ]
    )

    assert seen["refresh_gemini"] is False and seen["refresh_claude"] is True
    assert seen["force_claude_sync"] is True and seen["probe"] is True
    assert seen["include_legacy"] is True and seen["include_credits"] is True
    assert seen["probe_timeout"] == 4.5
    assert seen["exclude"] == ["a", "b"]
    assert seen["dry_run"] is True
    assert seen["retired_gemini_api"] == ("gemini-3.8-flash", "gemini-3.5-flash")


def test_script_only_flags_are_exclusive(script):
    with pytest.raises(SystemExit):
        script.main(["--gemini-only", "--claude-only"])


def test_script_reset(settings, script, capsys):
    model_catalog.save_catalog({"gemini_api_models": {"gemini-5": "gemini/gemini-5"}})

    assert script.main(["--reset"]) == 0
    assert "Removed" in capsys.readouterr().out
    assert not model_catalog.catalog_path().exists()

    assert script.main(["--reset", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["removed"] is False


def test_script_exits_1_when_every_provider_fails(settings, gemini, no_claude, script, capsys):
    settings.gemini_api_key = None

    assert script.main([]) == 1
    out = capsys.readouterr().out
    assert "Warning: COPILOT_GEMINI_API_KEY is not set" in out


def test_script_exits_0_when_one_provider_works(settings, gemini, no_claude, script, capsys):
    gemini.pages = [[entry("gemini-4-neon")]]

    assert script.main(["--no-probe"]) == 0


def test_script_runs_from_backend_dir(tmp_path):
    """The script finds the backend modules wherever it's run from (only `--help`: nothing is discovered)."""
    for cwd in (REPO_ROOT, REPO_ROOT / "backend"):
        process = subprocess.run(
            [sys.executable, str(REPO_ROOT / "scripts" / "refresh_models.py"), "--help"],
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert process.returncode == 0, process.stderr
        assert "--include-legacy" in process.stdout
