# Implementation Plan: Update Gemini Models & Add Model Refresh (`phase-18-model-refresh`)

## 1. Problem & Goals
1. **Update Gemini & Claude default models:**
   - Gemini `3.8-flash` is being phased out / pulled out in favor of Gemini 4, and Gemini 2.5 models return 404 on the Gemini API for new requests.
   - Update built-in Gemini API models (`GEMINI_API_MODELS` in `backend/agent.py`) to the active Gemini 4 models plus `gemini-3.1-pro-preview` (`gemini-4-neon`, `gemini-4-argon`, `gemini-4-hydrogen`, `gemini-3.1-pro-preview`), and retire `gemini-3.8-flash` and `gemini-3.5-flash` via `RETIRED_GEMINI_API_MODELS` aliasing to `gemini-4-hydrogen` so saved selections never break.
   - Update built-in Claude CLI models (`CLAUDE_CLI_MODELS` in `backend/agent.py`) to use `claude-haiku-5-5` (`haiku`) alongside `claude-opus-5-5` (`opus`), `claude-sonnet-5-5` (`sonnet`), `claude-opus-4-6`, and `claude-sonnet-4-6`, with `RETIRED_CLAUDE_CLI_MODELS` aliasing `claude-haiku-4-5` -> `claude-haiku-5-5`.
2. **Automated Model Discovery & Hot-Reloadable Catalog (`backend/model_catalog.py`):**
   - Provide a dynamic, hot-reloadable catalog stored at `<data_dir>/models_catalog.json` (git-ignored under `backend/data/`) so refreshing models updates `GET /api/models`, `POST /api/chat`, and `POST /api/chat/stream` immediately with **no backend restart required**.
3. **Standalone Refresh Script (`scripts/refresh_models.py`):**
   - Provide a CLI script (`python scripts/refresh_models.py`) to query live available models from the Gemini API and the local Claude CLI / account catalog cache, probe Gemini endpoints for real availability, curate the picker list, and atomically update `models_catalog.json`.
4. **In-App Refresh (`POST /api/models/refresh` & `desktop/src/components/CopilotChat.tsx`):**
   - Expose `POST /api/models/refresh` on the backend and add a compact **Refresh** button inside the Co-Pilot Chat model picker popover so the user can also refresh directly from the UI.

---

## 2. Constraints & Safety Rules
- **Branch:** Work ONLY on branch `phase-18-model-refresh`. Never commit to or merge into `main`.
- **Dev servers:** Do NOT start `uvicorn` (port 8000) or `vite` (port 5173) during implementation or testing.
- **Synchronized docs:** Do NOT edit `GEMINI.md`, `CLAUDE.md`, or `docs/AGENT_SETUP.md`.
- **API key security:** Never include `COPILOT_GEMINI_API_KEY` (`?key=...`) in error messages, skipped reasons, logs, stdout/stderr, or `models_catalog.json`.
- **Backward compatibility:** Preserve existing chat SSE/NDJSON event shapes (do NOT add extra `text_delta` events in `_litellm_turn`), keep `GEMINI_CLI_MODELS` and `RETIRED_GEMINI_CLI_MODELS` intact, and keep `claude-opus-4-6` / `claude-sonnet-4-6` routable via Claude CLI.

---

## 3. Detailed Technical Design

### 3.1 New Module: `backend/model_catalog.py`
Create `backend/model_catalog.py` to handle loading, caching, saving, resetting, and discovering models from both Gemini API and Claude CLI.

#### Storage & Hot-Reload Cache
- `catalog_path(settings: Settings | None = None) -> Path`:
  Returns `(settings or get_settings()).data_dir / "models_catalog.json"`.
- `load_catalog(settings: Settings | None = None) -> dict[str, Any] | None`:
  - Checks `path = catalog_path(settings)`. If missing or not a file, returns `None`.
  - Reads `stat = path.stat()` and caches the parsed dict in memory keyed by `(path.resolve(), stat.st_mtime_ns, stat.st_size)` (protected by a `threading.Lock`).
  - If JSON parsing fails or the top-level value is not a `dict`, returns `None` (never crashes startup or chat).
- Catalog JSON schema (version 1):
  ```json
  {
    "version": 1,
    "updated_at": "2026-11-24T07:30:00Z",
    "claude_cli_models": {
      "claude-opus-5-5": "opus",
      "claude-sonnet-5-5": "sonnet",
      "claude-haiku-5-5": "haiku"
    },
    "claude_cli_overflow_models": {
      "claude-opus-5": "claude-opus-5",
      "claude-sonnet-5": "claude-sonnet-5",
      "claude-opus-4-8": "claude-opus-4-8",
      "claude-opus-4-7": "claude-opus-4-7",
      "claude-opus-4-6": "claude-opus-4-6",
      "claude-sonnet-4-6": "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001": "claude-haiku-4-5-20251001"
    },
    "gemini_api_models": {
      "gemini-4-neon": "gemini/gemini-4-neon",
      "gemini-4-argon": "gemini/gemini-4-argon",
      "gemini-4-hydrogen": "gemini/gemini-4-hydrogen",
      "gemini-3.1-pro-preview": "gemini/gemini-3.1-pro-preview"
    }
  }
  ```
- Helper accessors (filtering/validating string-to-string dicts safely):
  - `active_claude_cli_models(defaults: dict[str, str], settings: Settings | None = None) -> dict[str, str]`:
    Returns catalog's `claude_cli_models` if present and non-empty, else `dict(defaults)`.
  - `all_claude_cli_models(defaults: dict[str, str], settings: Settings | None = None) -> dict[str, str]`:
    Merges `defaults`, catalog's `claude_cli_overflow_models`, and catalog's `claude_cli_models` (`{**defaults, **overflow, **active}`) so older models such as `claude-opus-4-6` keep routing safely to the Claude CLI even when not in the main picker list, while active models take precedence on CLI alias mapping.
  - `active_gemini_api_models(defaults: dict[str, str], settings: Settings | None = None) -> dict[str, str]`:
    Returns catalog's `gemini_api_models` if present and non-empty, else `dict(defaults)`.
  - `save_catalog(catalog: dict[str, Any], settings: Settings | None = None) -> Path`:
    Creates `path.parent` if needed (`mkdir(parents=True, exist_ok=True)`), writes formatted JSON (`indent=2`, trailing newline) to a sibling temporary file in the same directory, atomically replaces via `os.replace`, and clears the in-memory cache.
  - `reset_catalog(settings: Settings | None = None) -> bool`:
    Deletes `catalog_path(settings)` if it exists, clears the in-memory cache, and returns `True` if removed else `False`.

#### Gemini API Discovery (`discover_gemini_models`)
1. Reads `settings.gemini_api_key`. If `None`, returns empty models (`{}`) with warning:
   `"COPILOT_GEMINI_API_KEY is not set; keeping existing Gemini models"`.
2. Paginates `GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=<key>` following `nextPageToken` (timeout 15s).
   - **Key redaction:** Add a `_redact_key(text: str, api_key: str) -> str` helper (and strip `([?&]key=)[^&\s"']+`) used on all caught error/exception strings so the Gemini API key can NEVER appear in warnings, skipped reasons, or logs.
3. Filters raw entries via `is_gemini_chat_candidate(entry: dict[str, Any]) -> bool` plus deduplication:
   - `"generateContent"` must be in `entry.get("supportedGenerationMethods", [])`.
   - Bare ID (`name.removeprefix("models/")`) must start with `"gemini-"`.
   - Exclude non-chat families/variants using segment-aware matching on the lowercased bare ID:
     `tts`, `image`, `nano-banana`, `transcribe`, `omni`, `robotics`, `computer-use`, `customtools`, `live`, `audio`, `vision`, `embedding`, `aqa`, `exp`, `latest`
     (regex `(?:^|[-_])(?:tts|image|nano-banana|transcribe|omni|robotics|computer-use|customtools|live|audio|vision|embedding|aqa|exp|latest)(?:$|[-_0-9])`).
   - Drop `-preview` duplicates when the non-preview GA ID is also present in the filtered set (e.g., drop `gemini-3.1-flash-lite-preview` when `gemini-3.1-flash-lite` exists).
   - Drop dated/numbered snapshots (`-\d{3}$` or `-\d{2}-\d{4}$`) when the canonical base model (without that suffix) is also present.
4. Exclude user-specified `--exclude` patterns (exact bare ID match, case-insensitive) with skipped reason `"excluded by user"`.
5. **Generation curation** (when `include_legacy=False`, the default):
   - Parse `(major, minor, variant)` from `^gemini-(\d+)(?:\.(\d+))?-(.+)$`.
   - Exclude explicitly retired API models (`retired_gemini_api`, e.g. `gemini-3.8-flash`, `gemini-3.5-flash`) with skipped reason `"retired/decommissioned"`.
   - Find `max_major` across parsed candidates (if any parsed candidates exist).
   - Keep all parsed candidates where `major == max_major` (e.g. `gemini-4-carbon`, `gemini-4-neon`, `gemini-4-argon`, `gemini-4-hydrogen`).
   - If `max_major` has no candidate whose `variant` contains `"pro"`, also keep the highest-minor `"pro"` candidate from `major == max_major - 1` (e.g. `gemini-3.1-pro-preview`). (If multiple have that same highest minor, prefer non-preview or sort deterministically.)
   - Older/unparsed `gemini-*` candidates are recorded in `skipped[name] = "older generation (pass --include-legacy to include)"`.
   - When `include_legacy=True`, keep all filtered chat candidates across all generations (do NOT filter out `retired_gemini_api` or older generations).
6. **Live probing** (when `probe=True`, the default):
   - Concurrently probe kept candidates via `ThreadPoolExecutor(max_workers=6)` using:
     `POST https://generativelanguage.googleapis.com/v1beta/models/{name}:generateContent?key={key}`
     with JSON body `{"contents": [{"parts": [{"text": "Reply with OK"}]}], "generationConfig": {"maxOutputTokens": 64}}` and `timeout=probe_timeout`.
   - On HTTP 200: mark working and record `resp.get("modelVersion")`.
   - On HTTP error (e.g. 404 `"no longer available"`) or timeout/network error: drop from working list and record a concise, redacted reason in `skipped[name]`.
   - Deduplicate redirected aliases: if a working model `A` returned `modelVersion == B` where `B != A` and `B` is also in the working set (e.g. `gemini-3.5-flash` returning `modelVersion: "gemini-3.6-flash"`), drop `A` and record `skipped[A] = f"aliased to {B}"`.
7. **Ordering (`gemini_sort_key`):**
   - Sort working models by descending `major`, descending `minor`, then tier rank:
     `carbon` (0), `neon` (1), `argon` (2), `hydrogen` (3), `pro` (4), `flash` (5, when not `flash-lite`), `flash-lite` (6), other (7), then alphabetical name.
   - Return `models = {name: f"gemini/{name}" for name in ordered}`.

#### Claude CLI Discovery (`discover_claude_models`)
1. Locate `claude` via `shutil.which("claude")`. Determine config dir from `CLAUDE_CONFIG_DIR` env var (if set and non-empty) or `Path.home() / ".claude"`.
2. Clean environment helper `_claude_env()`: strips `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN`.
3. Optionally run `[claude_bin, "auth", "status"]` (timeout 10s, `stdin=subprocess.DEVNULL`, `encoding="utf-8", errors="replace"`) to parse `orgId` from JSON output (ignore non-zero exit / non-JSON / timeout gracefully).
4. **Cache sync** (when `probe=True` and `claude_bin` is present):
   - Inspect `<claude_dir>/cache/model-catalog/` for existing `*-cc.json` matching `orgId` (if known), else newest `*-cc.json`.
   - If no `*-cc.json` exists, OR `force_claude_sync=True`, OR `staleAt` is missing/expired (`time.time() * 1000 >= staleAt`):
     run ONE lightweight CLI sync call:
     `[claude_bin, "-p", "Reply with OK", "--model", "haiku", "--max-turns", "1", "--no-session-persistence", "--output-format", "stream-json", "--verbose"]`
     with `stdin=subprocess.DEVNULL`, `env=_claude_env()`, `timeout=30`.
5. **Parse Claude catalog cache:**
   - Locate cache files under `<claude_dir>/cache/model-catalog/` in priority order:
     1. `{orgId}*-cc.json` (newest mtime first) when `orgId` is known
     2. Any `*-cc.json` (newest mtime first)
     3. Any `published-*.json` (newest mtime first)
   - Extract `cfg`:
     - For `*-cc.json`: `data["catalog"]["config"]`
     - For `published-*.json`: `data["document"]["surfaces"]["cc"]["model_selector_config"][0]`
   - Extract `provider_alias_targets`: build reverse map `target_id -> alias_name` for each alias whose `"default"` value is a non-empty string (e.g. `"claude-opus-5-5": "opus"`, `"claude-sonnet-5-5": "sonnet"`, `"claude-haiku-5-5": "haiku"`).
   - Iterate `cfg.get("models", [])` in catalog order:
     - Skip non-dict entries or entries missing `"id"`.
     - If `model_id.lower()` is in excluded set: record `skipped[model_id] = "excluded by user"` and skip.
     - If `m.get("billing") == "usage_credits"` and not `include_credits`:
       record `skipped[model_id] = "requires usage credits (pass --include-credits to include)"` and skip.
     - Compute `cli_arg = target_to_alias.get(model_id, model_id)`.
     - If `m.get("section") == "main"` or `include_legacy`:
       add `active[model_id] = cli_arg`.
     - Else:
       add `overflow[model_id] = cli_arg`.
6. **Fallback when no catalog cache file exists** (and `claude_bin` is present and `probe=True`):
   - Concurrently probe `("opus", "sonnet", "haiku")` via:
     `[claude_bin, "-p", "Reply with OK", "--model", alias, "--max-turns", "1", "--no-session-persistence", "--output-format", "stream-json", "--verbose"]` (`stdin=subprocess.DEVNULL`, `env=_claude_env()`, `timeout=30`).
   - Parse JSON lines for `type == "system"` and `subtype == "init"` (`model`) and `type == "result"` (`is_error`).
   - Add `{init_model: alias}` for each non-error probe.
7. If `claude_bin` is absent and no catalog cache exists, return empty models with warning:
   `"Claude CLI (`claude`) not found and no local catalog cache available; keeping existing Claude models"`.

#### Unified Refresh Function (`refresh_models`)
```python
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
```
- Loads existing active models (`active_claude_cli_models`, `active_gemini_api_models`) as `before`.
- Runs requested discoveries (`discover_claude_models`, `discover_gemini_models`).
- **Safety invariant:** If a refreshed provider returns 0 models, preserve its existing/default models (and overflow models if any) rather than overwriting with `{}`.
- Computes `added`, `removed`, `kept` per provider.
- Saves `<data_dir>/models_catalog.json` atomically unless `dry_run=True`.
- Returns a JSON-serializable summary dict:
  `{"version": 1, "updated_at": ..., "catalog_path": ..., "dry_run": ..., "models": [...], "claude": {...}, "gemini": {...}}`.

---

### 3.2 Update `backend/agent.py`
1. Import `model_catalog`.
2. Update built-in default model tables:
   ```python
   CLAUDE_CLI_MODELS: dict[str, str] = {
       "claude-opus-5-5": "opus",
       "claude-sonnet-5-5": "sonnet",
       "claude-haiku-5-5": "haiku",
       "claude-opus-4-6": "claude-opus-4-6",
       "claude-sonnet-4-6": "claude-sonnet-4-6",
   }
   RETIRED_CLAUDE_CLI_MODELS: dict[str, str] = {
       "claude-haiku-4-5": "claude-haiku-5-5",
   }
   ```
   ```python
   GEMINI_API_MODELS: dict[str, str] = {
       "gemini-4-neon": "gemini/gemini-4-neon",
       "gemini-4-argon": "gemini/gemini-4-argon",
       "gemini-4-hydrogen": "gemini/gemini-4-hydrogen",
       "gemini-3.1-pro-preview": "gemini/gemini-3.1-pro-preview",
   }
   RETIRED_GEMINI_API_MODELS: dict[str, str] = {
       "gemini-3.8-flash": "gemini-4-hydrogen",
       "gemini-3.5-flash": "gemini-4-hydrogen",
   }
   ```
   Keep `GEMINI_CLI_MODELS` and `RETIRED_GEMINI_CLI_MODELS` intact.
3. Add internal helpers backed by `model_catalog`:
   - `_claude_cli_models(settings: Settings | None = None) -> dict[str, str]`
   - `_all_claude_cli_models(settings: Settings | None = None) -> dict[str, str]`
   - `_gemini_api_models(settings: Settings | None = None) -> dict[str, str]`
4. Update model resolution & listing functions:
   - `bare_model_name(model: str | None, *, settings: Settings | None = None) -> str`:
     Strip `gemini/`, `claude/`, `models/` prefixes. If the stripped `name` is explicitly in `_gemini_api_models(settings)` or `_claude_cli_models(settings)`, return `name` directly (so `--include-legacy` works when a retired model is re-enabled). Otherwise apply `RETIRED_GEMINI_CLI_MODELS`, `RETIRED_GEMINI_API_MODELS`, `RETIRED_CLAUDE_CLI_MODELS`.
   - `is_claude_cli_model(model: str | None, *, settings: Settings | None = None) -> bool`:
     `return bare_model_name(model, settings=settings) in _all_claude_cli_models(settings)`
   - `is_gemini_cli_model(model: str | None, *, settings: Settings | None = None) -> bool`:
     `bare = bare_model_name(model, settings=settings)`
     `return bare in GEMINI_CLI_MODELS and bare not in _gemini_api_models(settings)`
   - `list_models(settings: Settings | None = None) -> list[str]`:
     `settings = settings or get_settings()`
     `configured = bare_model_name(settings.chat_model, settings=settings)`
     `return list(dict.fromkeys([configured, *_claude_cli_models(settings), *_gemini_api_models(settings)]))`
   - `chat_model_id(model: str | None, settings: Settings) -> str`:
     Uses `bare_model_name(model, settings=settings)` and `_gemini_api_models(settings)`.
   - `_cli_command(claude_bin, model, turn, reasoning_effort, *, settings: Settings | None = None)`:
     Uses `_all_claude_cli_models(settings).get(model, model)`.
   - Pass `settings` through `_run_claude_cli`, `_stream_claude_cli`, `run_chat`, and `stream_chat` (keep `settings: Settings | None = None` optional with backward-compatible defaults).

---

### 3.3 Update `backend/main.py`
1. Import `model_catalog`.
2. Keep `GET /api/models` returning `agent.list_models()`.
3. Add `POST /api/models/refresh`:
   ```python
   @app.post("/api/models/refresh")
   def refresh_models_endpoint(
       probe: bool = True,
       include_legacy: bool = False,
       include_credits: bool = False,
   ) -> dict[str, Any]:
       """Discover available Claude CLI and Gemini API models, update the hot-reloaded catalog, and return the summary."""
       result = model_catalog.refresh_models(
           probe=probe,
           include_legacy=include_legacy,
           include_credits=include_credits,
           default_claude_models=agent.CLAUDE_CLI_MODELS,
           default_gemini_models=agent.GEMINI_API_MODELS,
           retired_gemini_api=tuple(agent.RETIRED_GEMINI_API_MODELS),
       )
       result["models"] = agent.list_models()
       return result
   ```

---

### 3.4 New Standalone Script: `scripts/refresh_models.py`
Create `scripts/refresh_models.py`, runnable via `python scripts/refresh_models.py` from either repo root or `backend/`:
- Adds `<repo_root>/backend` to `sys.path`.
- CLI arguments (`argparse`):
  - `--dry-run`: preview changes without writing `models_catalog.json`
  - `--gemini-only` / `--claude-only` (mutually exclusive): refresh only one provider
  - `--no-probe`: skip live Gemini endpoint probing and forced Claude probe
  - `--force`: force Claude CLI catalog sync even if local cache is fresh
  - `--include-legacy`: include older model generations (e.g. Gemini 3.x/2.5, Claude overflow models)
  - `--include-credits`: include Claude models billed via usage credits (e.g. Fable)
  - `--probe-timeout <float>`: timeout in seconds per Gemini model probe (default `15.0`)
  - `--exclude <model>` (repeatable): exclude a bare model ID
  - `--reset`: remove `models_catalog.json` and revert to built-in defaults
  - `--json`: print raw JSON output
- Prints a clean, concise human-readable report:
  - Per-provider source, active models, added/removed models, skipped models + reasons, warnings
  - Catalog file path and `"No backend restart required."` (or dry-run notice)
- Exits `1` only if both requested providers failed (returned warnings and made no discovery), otherwise `0`.

---

### 3.5 Update `desktop/src/components/CopilotChat.tsx`
1. Fix the stale comment on line 120 (`Gemini models run on the Gemini API via LiteLLM`).
2. Add state:
   - `const [refreshingModels, setRefreshingModels] = useState(false);`
   - `const [refreshNote, setRefreshNote] = useState<string | null>(null);`
3. Add `refreshModels()` async handler:
   - Sets `refreshingModels = true`, `refreshNote = null`.
   - Calls `sendJson<{ models: string[]; claude?: { warnings?: string[] }; gemini?: { warnings?: string[] } }>("POST", "/api/models/refresh")`.
   - Updates `models` with `res.models`.
   - Checks `model`: if current `model` is not in `res.models`, calls `localStorage.removeItem(MODEL_KEY)` and sets `model` to `res.models[0] ?? null`.
   - Sets `refreshNote` concisely (e.g. `"Updated"` or `"Updated (N warnings)"` when `claude.warnings`/`gemini.warnings` are non-empty), or an error string on failure.
   - Clears `refreshingModels = false` in `finally`.
4. Clear `refreshNote` when the model popover closes (`onClose={() => { setModelMenu(false); setRefreshNote(null); }}`).
5. Inside the model picker `<Popover>`, add a compact header above `MODEL_GROUPS` matching the `"Reasoning effort"` and `"Chat history"` popovers:
   - Title `"Models"` on the left (`text-[11px] font-semibold uppercase tracking-wider text-text-muted`)
   - Compact `"Refresh"` button on the right (`aria-label="Refresh available models"`, disabled when `refreshingModels || sending`, with a small refresh icon that spins via `animate-spin` when `refreshingModels` is true).
   - Optional 1-line `refreshNote` directly below the header when present.

---

### 3.6 Tests & Documentation
1. **`backend/tests/conftest.py`:**
   Import `model_catalog` and add `monkeypatch.setattr(model_catalog, "get_settings", lambda: settings)` inside the autouse `data_dirs` fixture so tests never touch the real `backend/data/models_catalog.json`.
2. **`backend/tests/test_agent.py`:**
   - Verify `test_list_models_lists_the_cli_models`, `test_list_models_without_api_key_and_a_cli_default`, `test_is_claude_cli_model`, `test_is_gemini_cli_model`, and `test_claude_cli_is_used_as_the_configured_default` pass with the updated defaults.
   - Add tests verifying `gemini-3.8-flash` -> `gemini-4-hydrogen` aliasing and `claude-haiku-4-5` -> `claude-haiku-5-5` aliasing (`list_models` excludes retired names while `bare_model_name` / `chat_model_id` / `is_claude_cli_model` map them cleanly).
3. **`backend/tests/test_model_catalog.py` (new):**
   Mock all HTTP and CLI calls (no real network or subprocess execution) and test:
   - Gemini filtering (excludes `tts`, `image`, `nano-banana`, `transcribe`, `omni`, `robotics`, `computer-use`, `customtools`, `gemma-*`, `lyria-*`, `antigravity-*`, `deep-research-*`, `-latest`, duplicate `-preview`, dated snapshots).
   - Gemini curation (`include_legacy=False` keeps max major generation + previous gen Pro fallback and excludes retired `gemini-3.8-flash`/`gemini-3.5-flash`; `include_legacy=True` keeps older generations).
   - Gemini live probing (drops 404/timeouts, deduplicates `modelVersion` redirects like `gemini-3.5-flash -> gemini-3.6-flash`, never leaks API key in skipped reasons/warnings).
   - Gemini sort order (`gemini-4-carbon`, `gemini-4-neon`, `gemini-4-argon`, `gemini-4-hydrogen`, `gemini-3.1-pro-preview`).
   - Claude catalog parsing (`{orgId}*-cc.json` priority, `published-*.json` fallback, excludes `usage_credits` unless `include_credits=True`, splits `main` vs `overflow`, maps `provider_alias_targets`, falls back to CLI alias probe when cache missing).
   - Empty/failed provider safety (retains prior/default models and surfaces warning).
   - Hot-reload (`save_catalog` immediately changes `/api/models`, `agent.list_models()`, `agent.chat_model_id()`, `agent.is_claude_cli_model()`; `reset_catalog()` reverts to defaults).
   - `POST /api/models/refresh` FastAPI endpoint.
   - `scripts/refresh_models.py` (`--dry-run`, `--reset`, `--json`).
4. **`backend/README.md` & `backend/.env.example`:**
   Update documentation for the Gemini 4 + 3.1 Pro API models, Claude 5.5 CLI models, `models_catalog.json` hot-reload, `POST /api/models/refresh`, and `python scripts/refresh_models.py`.

---

## 4. User-Driven Manual Testing Plan (REQUIRED)
After Local QA passes on branch `phase-18-model-refresh`, the User will verify hands-on:
1. Run `python scripts/refresh_models.py --dry-run` in PowerShell from the repository root and confirm it lists active Gemini 4 models + `gemini-3.1-pro-preview` (with `gemini-3.8-flash` retired/skipped) and active Claude 5.5 models (`claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`).
2. Run `python scripts/refresh_models.py` to write `backend/data/models_catalog.json`.
3. Start the dev servers using the Daily Co-Pilot system tray icon (**Start Servers**) and open `http://localhost:5173`.
4. Open the Co-Pilot Chat model picker dropdown:
   - Confirm `gemini-3.8-flash` is no longer listed.
   - Confirm Gemini Agent lists the refreshed Gemini 4 models (`gemini-4-neon`, `gemini-4-argon`, `gemini-4-hydrogen`) and `gemini-3.1-pro-preview`.
   - Confirm Claude Agent lists `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`.
   - Confirm if `gemini-3.8-flash` was previously stored in `localStorage`, the picker automatically switched to a valid model.
5. Click the **Refresh** button inside the model picker popover and confirm it spins briefly and shows `"Updated"`.
6. Send a test question with `gemini-4-hydrogen` or `gemini-4-neon` (e.g., `"What tasks are overdue?"`) and confirm it responds using tools without errors.
7. Send a test question with `claude-haiku-5-5` or `claude-opus-5-5` and confirm it responds cleanly.
8. *(Optional)* Run `python scripts/refresh_models.py --include-legacy`, reopen the model picker without restarting the backend to verify hot-reload updates the list, then run `python scripts/refresh_models.py` to restore the curated list.
