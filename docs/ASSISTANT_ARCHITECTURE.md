# AI Assistant Architecture & Implementation Blueprint

This document is a complete, portable reference for how the Daily Copilot assistant is architected and implemented—covering the stateless backend / client-owned chat loop, multi-backend model setup and hot-reloadable discovery catalog, prompt/tool/attachment wiring, NDJSON streaming and cancellation, access-control diff approval, and the full Markdown, KaTeX math, theme, and rich-clipboard rendering pipeline.

> **Snapshot note (`2026-11-24`, Phase 18):** Documents the core assistant architecture through Phase 18 (stateless streaming, model catalog, tools/attachments, access-mode diff approval, Markdown/KaTeX/clipboard). Later extensions — Phase 19 linked note conversations, Phase 20 technical SVG illustrations & multimodal image attachments, and Phase 21 CAD/Autodesk Vault MCP mode — are tracked in `PROJECT_PLAN.md` and the corresponding implementation plans.

---

## 1. Overview & High-Level Architecture

The assistant uses a **two-box topology**: a Python FastAPI backend (`backend/`) and a React + TypeScript + Tailwind SPA (`desktop/`).

### Core Architectural Choices

1. **Stateless Backend Turns (`POST /api/chat/stream`, `POST /api/chat`):**
   - The server keeps no in-memory conversation state. Every turn sends the full conversation `messages[]`, `access_mode`, workspace `space_id`, open `note_path`, selected `model`, and `reasoning_effort` (`backend/schemas.py`).
2. **Client-Owned History with Debounced Atomic Sync (`desktop/src/components/CopilotChat.tsx`, `backend/main.py`):**
   - Threads (capped at `MAX_THREADS = 50` per workspace, `TITLE_LENGTH = 60` chars from the first user prompt) are saved immediately in `localStorage`:
     - `copilot.chatHistory.<spaceId>` — array of `ChatThread` objects (`id`, `title`, `createdAt`, `updatedAt`, `entries`).
     - `copilot.activeChat.<spaceId>` — currently open thread ID (or `"__new__"` for a blank new chat).
   - Local changes trigger a `1000ms`-debounced `PUT /api/chat/history` that writes `<data_dir>/spaces/<space_id>/chat_history.json` atomically via a temporary file + `os.replace`.
   - On workspace switch or window `focus` (skipped if a stream is currently in flight), the client pulls `GET /api/chat/history` and merges threads by `id` (`mergeThreads`—newest `updatedAt` wins).
   - `sanitizeThread()` resets any edit left in `"applying"` state (e.g., if the window closed mid-save) back to `"pending"`.
3. **Persistent Collapsible Drawer (`desktop/src/components/Layout.tsx`):**
   - Resizable right-hand pane (`min: 320px`, `initial: 400px`, `max: 1200px`, widths persisted in `copilot.paneWidths`), with collapse (`copilot.chatOpen`) and pin (`copilot.chatPinned`) toggles.
   - When collapsed, the drawer stays **mounted** (`className="hidden"`) so active streams, tool progress, and thread state survive collapsing/expanding or navigating between pages.
   - Opening a task details panel automatically collapses the chat unless pinned, and restores it when the task panel closes.

### End-to-End Request & Stream Flow

```text
[CopilotChat.tsx]
   │  POST /api/chat/stream
   │  Body: { messages, access_mode, space_id, note_path, model, reasoning_effort }
   ▼
[backend/main.py: chat_stream()] ──► StreamingResponse (media_type="application/x-ndjson")
   │  await anyio.to_thread.run_sync(next_line, abandon_on_cancel=True)
   │  finally: cancel.cancel()
   ▼
[backend/agent.py: stream_chat()]
   ├──► is_claude_cli_model() ──► _stream_claude_cli()  (local `claude` CLI subprocess, stream-json)
   ├──► is_gemini_cli_model() ──► _stream_gemini_cli()  (local `gemini` CLI subprocess, stream-json)
   └──► else                  ──► _litellm_turn()       (LiteLLM Gemini API + up to 16 tool rounds)
   │
   ▼  NDJSON lines: thought | tool_start | tool_end | text_delta | notice | done | error
[CopilotChat.tsx]
   ├──► readResponse()      ──► LiveActivityCard (Thinking -> Researching -> Writing -> Finished)
   ├──► payoutReply()       ──► Smooth adaptive reveal when backend returns bulk reply text
   └──► ChatMarkdown        ──► remark-gfm + remark-math + rehype-katex + custom links & copy
```

---

## 2. Model Setup, Routing & Hot-Reloadable Catalog

The backend routes requests across **three execution backends** behind a single model picker and a unified `stream_chat` / `run_chat` interface (`backend/agent.py`).

### 2.1 Environment & Settings (`backend/config.py`)

Configuration uses `pydantic-settings` with `env_prefix="COPILOT_"` loaded from `backend/.env`:

- `COPILOT_CHAT_MODEL` (default `"claude-opus-5-5"`) — default bare model name used when the client omits `model` or has none stored.
- `COPILOT_GEMINI_API_KEY` (`SecretStr | None`) — API key for Gemini models routed via LiteLLM; blank strings are coerced to `None`, and `SecretStr` keeps keys out of `repr()` and logs.
- `COPILOT_ANTHROPIC_API_KEY` (`SecretStr | None`) — reserved/optional (Claude runs via the local CLI subscription by default).
- `COPILOT_DATA_DIR` (default `"data"`) — holds `<data_dir>/models_catalog.json` and space folders.

Example `backend/.env.example`:

```env
COPILOT_DATA_DIR=data
COPILOT_CHAT_MODEL=claude-opus-5-5
COPILOT_GEMINI_API_KEY=
COPILOT_ANTHROPIC_API_KEY=
```

### 2.2 The Three Execution Backends

#### A. Claude CLI (Subscription-Backed, Zero API Key)

- **Built-in defaults (`CLAUDE_CLI_MODELS`):** Maps bare UI model names to CLI `--model` flags:
  - `"claude-opus-5-5": "opus"`
  - `"claude-sonnet-5-5": "sonnet"`
  - `"claude-haiku-5-5": "haiku"`
  - `"claude-opus-4-6": "claude-opus-4-6"`
  - `"claude-sonnet-4-6": "claude-sonnet-4-6"`
- **Environment isolation (`_claude_env()`):** Removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the subprocess environment so `claude` always uses the user's signed-in subscription rather than billing an API key.
- **CLI invocation (`_cli_command()`):**
  ```text
  claude -p --model <cli_arg> --output-format stream-json --verbose
         --no-session-persistence --dangerously-skip-permissions
         --tools Read,Glob,Grep,WebSearch,WebFetch
         --add-dir <space_content_dir> [--add-dir <rag_folder> ...]
         [--effort low|medium|high]
  ```
- **Windows stdin/pipe handling (`_cli_lines()`):**
  - The full system + task + conversation prompt is sent via **`stdin`** (never as a CLI argument) because on Windows `claude` is a `.cmd` shim run by `cmd.exe`, whose command line is limited to 8,191 characters and cannot hold newlines.
  - Separate daemon threads feed `stdin` (`_feed`) and drain `stderr` concurrently so neither a large prompt nor a full `stderr` buffer stalls stdout streaming.
- **Stream-JSON parsing (`_claude_events()`):**
  - `type == "assistant"`: iterates `message.content[]`:
    - `type == "thinking"` -> `{"type": "thought", "subject": None, "text": ...}`
    - `type == "text"` -> `{"type": "text_delta", "delta": ...}`
    - `type == "tool_use"` -> `{"type": "tool_start", "id": ..., "name": ..., "arguments": ...}`
  - `type == "user"`: `type == "tool_result"` -> `{"type": "tool_end", "id": ..., "name": ..., "ok": not is_error}`
  - `type == "result"`: captures final `result` text and `is_error`.

#### B. Gemini API via LiteLLM (API-Key Backed)

- **Built-in defaults (`GEMINI_API_MODELS`):** Maps bare UI names to LiteLLM strings (`"gemini-4-neon": "gemini/gemini-4-neon"`, `"gemini-4-argon": "gemini/gemini-4-argon"`, `"gemini-4-hydrogen": "gemini/gemini-4-hydrogen"`, `"gemini-3.1-pro-preview": "gemini/gemini-3.1-pro-preview"`).
- **Tool loop (`_litellm_turn()`):**
  - Runs `litellm.completion(model=..., api_key=..., messages=history, tools=..., tool_choice="auto")` for up to `MAX_TOOL_ROUNDS = 16` rounds.
  - **Thought signatures:** Appends the raw provider `response.choices[0].message` object directly to `history` (not a reconstructed plain dict) so Gemini's internal thought signatures are echoed back across tool rounds.
  - **Final-round guarantee:** On round `MAX_TOOL_ROUNDS`, `tools` and `tool_choice` are omitted from `kwargs` completely and `FINAL_ANSWER_PROMPT` is appended as a user message (because Gemini ignores `tool_choice="none"` if tools are still declared and keeps attempting tool calls).
  - **Reasoning effort fallback:** Passes `reasoning_effort` (`"low"`, `"medium"`, or `"high"`); if LiteLLM raises `litellm.UnsupportedParamsError`, deletes `reasoning_effort`, retries the call, and stops passing it for remaining rounds.
  - **Reply extraction:** Uses `message.content or getattr(message, "reasoning_content", None) or _fallback_reply(summaries)`.

#### C. Gemini CLI (Google Account Sign-In — Optional/Legacy Path)

- **Built-in defaults (`GEMINI_CLI_MODELS`):** `gemini-3-pro-preview`, `gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-2.5-flash-lite`.
- **Environment isolation (`_gemini_env()`):** Strips `GEMINI_API_KEY` and `GOOGLE_API_KEY`, and sets `GOOGLE_GENAI_USE_GCA="true"` to force Google sign-in.
- **Invocation (`_gemini_command()`):**
  ```text
  gemini -p "Follow the system instructions and answer the latest user message in the conversation above."
         -m <model> -o stream-json --skip-trust --yolo
         --include-directories <space_content_dir> [--include-directories <rag_folder> ...]
  ```
- **Auth detection & auto-fallback:**
  - Checks output for `_GEMINI_AUTH_MARKERS` (`"Authentication cancelled"`, `"Opening authentication page"`, `"Please set an Auth method"`) and surfaces actionable sign-in instructions (`AgentNotConfiguredError` -> HTTP 503).
  - If the chosen model fails before emitting any reply or tool call with `ModelNotFoundError` / `"Requested entity was not found"`, retries once on `GEMINI_CLI_FALLBACK` (`"gemini-2.5-flash"`) and emits a `notice` event + italic notice prefix in the final reply.
- **Thought-streaming patch (`scripts/patch_gemini_cli_stream.py`):** Stock `@google/gemini-cli` drops `Thought` events in headless `stream-json` mode; this idempotent script instruments the global npm bundle's `runNonInteractive2` and `runNonInteractive` functions to emit `type: "thought"` and surface context-window overflow errors cleanly.

### 2.3 Model Normalization, Retirement & Routing (`backend/agent.py`)

- `bare_model_name(model)` strips leading provider prefixes (`gemini/`, `claude/`, `models/`) and maps deprecated names via:
  - `RETIRED_CLAUDE_CLI_MODELS`: `{"claude-haiku-4-5": "claude-haiku-5-5"}`
  - `RETIRED_GEMINI_API_MODELS`: `{"gemini-3.8-flash": "gemini-4-hydrogen", "gemini-3.5-flash": "gemini-4-hydrogen"}`
  - `RETIRED_GEMINI_CLI_MODELS`: `{"gemini-3.5-flash-lite": "gemini-2.5-flash-lite"}`
  - (If a refreshed catalog explicitly restores a retired model via `--include-legacy`, the active catalog entry takes precedence over the retirement map.)
- **Routing precedence in `stream_chat()` / `run_chat()`:**
  1. `is_claude_cli_model(chosen)` — bare name is in `_all_claude_cli_models()` (built-in defaults + catalog overflow + catalog active).
  2. `is_gemini_cli_model(chosen)` — bare name is in `GEMINI_CLI_MODELS` and **not** in `_gemini_api_models()` (API models always take precedence over CLI).
  3. Otherwise -> `chat_model_id(chosen)` -> LiteLLM (`gemini/<bare>`).
- **`list_models()` ordering (`GET /api/models`):** Returns deduplicated bare names with `settings.chat_model` first, then active Claude CLI models, then active Gemini API models.

### 2.4 Hot-Reloadable Model Discovery Catalog (`backend/model_catalog.py`, `scripts/refresh_models.py`)

Instead of requiring code edits or server restarts when model providers release or deprecate versions:

- **Catalog file:** `<data_dir>/models_catalog.json` (git-ignored). Schema (`CATALOG_VERSION = 1`):
  ```json
  {
    "version": 1,
    "updated_at": "2026-11-24T12:00:00Z",
    "claude_cli_models": {
      "claude-opus-5-5": "opus",
      "claude-sonnet-5-5": "sonnet"
    },
    "claude_cli_overflow_models": {
      "claude-opus-4-6": "claude-opus-4-6"
    },
    "gemini_api_models": {
      "gemini-4-neon": "gemini/gemini-4-neon",
      "gemini-4-argon": "gemini/gemini-4-argon"
    }
  }
  ```
- **Zero-restart hot reload:** `load_catalog()` caches parsed JSON in memory keyed by `(resolved_path, stat.st_mtime_ns, stat.st_size)` under a `threading.Lock()`. Updating the file via `POST /api/models/refresh` or `python scripts/refresh_models.py` takes effect immediately on the next request. Writes use `tempfile.mkstemp` + `os.replace` for atomicity.
- **Gemini API discovery (`discover_gemini_models()`):**
  1. Calls paginated `GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=200`.
  2. Keeps entries with `"generateContent"` in `supportedGenerationMethods`, `gemini-*` prefix, and excluding non-chat segment patterns (`tts`, `image`, `nano-banana`, `transcribe`, `omni`, `robotics`, `computer-use`, `customtools`, `live`, `audio`, `vision`, `embedding`, `aqa`, `exp`, `latest`).
  3. Deduplicates dated/numbered snapshots (`-001`, `-09-2025`) when their base/GA name is present, and `-preview` models when their GA name is present.
  4. Curates to the newest major generation (plus the previous major generation's best `pro` variant if the newest has none), unless `include_legacy=True`.
  5. Sorts by `(-major, -minor, tier_rank, name)` where tier rank orders `carbon`, `neon`, `argon`, `hydrogen`, `pro`, `flash`, `flash-lite`, `other`.
  6. Live-probes candidates concurrently (`ThreadPoolExecutor(max_workers=6)`) with a minimal `generateContent` call (`"Reply with OK"`, `maxOutputTokens: 64`), dropping 404/failing endpoints and redundant aliases whose `modelVersion` points to another working candidate. All errors/warnings scrub the API key via `_redact_key()`.
- **Claude CLI discovery (`discover_claude_models()`):**
  1. Runs `claude auth status` to get `orgId`, then checks `~/.claude/cache/model-catalog/` (`<orgId>-cc.json` first, then any `*-cc.json`, then `published-*.json`).
  2. If missing, stale (`time.time() * 1000 >= staleAt`), or `force_claude_sync=True`, runs one lightweight `"haiku"` CLI call (`--max-turns 1 --no-session-persistence`) to refresh the CLI's local cache.
  3. Maps `provider_alias_targets` back to short aliases (`opus`, `sonnet`, `haiku`), skips `billing == "usage_credits"` unless `include_credits=True`, puts `section == "main"` into `claude_cli_models`, and puts older models into `claude_cli_overflow_models` (still routable if already saved in a user's `localStorage`).
  4. Falls back to probing `("opus", "sonnet", "haiku")` directly if no catalog cache exists.
- **Fail-safe retention:** If discovery fails or finds zero models for a provider, that provider retains its previously active models so the UI picker is never wiped out.

### 2.5 Frontend Model & Effort Pickers (`desktop/src/components/CopilotChat.tsx`)

- **Model persistence & hydration:**
  - Persists choice in `localStorage` under `copilot_chat_model`.
  - On mount, fetches `/health` (for server default `chat_model`) and `GET /api/models`. If the stored model is no longer offered, removes the stale key and selects `list[0]`.
- **Grouped Popover (`desktop/src/components/Popover.tsx`):**
  - Portal-rendered floating menu (prevents clipping inside `overflow-hidden` columns; flips above/below anchor automatically and tracks scroll/resize via `ResizeObserver`).
  - Groups models into:
    - **Claude Agent** (`Local CLI · No API`) — `name.startsWith("claude-")`
    - **Gemini Agent** (`Gemini API`) — all other models
  - Header includes a **Refresh** button calling `POST /api/models/refresh` and displaying `"Updated"` or `"Updated (N warning(s))"`.
- **Reasoning effort selector:**
  - Persists under `copilot_reasoning_effort` (`"auto" | "low" | "medium" | "high"`).
  - `"auto"` sends `reasoning_effort: null` (leaving behavior to the model's native default); explicit levels pass `"low"`, `"medium"`, or `"high"` to both Claude CLI (`--effort`) and LiteLLM (`reasoning_effort`).

---

## 3. Prompt Assembly, Context Injection, Tools, Attachments & Write Safety

### 3.1 System Prompt & Workspace Context (`backend/agent.py`)

Every turn formats `SYSTEM_PROMPT` with:
- Current ISO date (`{today}`), active workspace (`{space_name}`, `{space_id}`), folder structure rules, and markdown link/pill formatting rules:
  - Tasks: `[Task title](/tasks/backlog?taskId=<id> "ref:task")`
  - Notes: `[Note title](/note?space={space_id}&path=<encoded_path> "ref:note")` or `[Note title](<relative_path>.md "ref:note")`
  - Local files: `[File name](<local_path> "ref:url")`
  - Web URLs: `[Site name](https://... "ref:url")`
- **Reference Data (`_reference_block()`):** Automatically injects notes inside folders flagged `is_reference`, wrapped in `<reference_note>...</reference_note>` up to `REFERENCE_LIMIT = 40_000` chars (any remaining files are listed by path for on-demand reading).
- **Configured Local Folders (`_rag_block()`):** Lists external directory paths configured for the workspace without pre-crawling them, instructing the agent to search/crawl on demand.
- **Open-Page Context:**
  - **Backend (`space_context()`):** If `note_path` belongs to a Project folder, injects up to `CONTEXT_TASK_LIMIT = 50` open tasks for that project plus any tasks linked to the note.
  - **Frontend (`pageContext()` + `withTask()`):** Derives a context label and hint from `location.pathname` and `?taskId=` query param, prepending `[The user is looking at <hint>]` to the outgoing user message.

### 3.2 Dual-Mode Tooling

- **LiteLLM API Mode (`TOOLS`):** Declares 11 OpenAI-compatible function schemas, executed inside `_Turn.call()`:
  - **Knowledge base & tasks:** `search_notes`, `read_note`, `write_note`, `list_tasks`
  - **Local filesystem (`backend/local_files.py`):** `search_local_files` (recursive `os.scandir` capped at `10,000` scanned entries / `100` matches), `list_local_directory` (capped at `500` entries), `read_local_file` (extracts text files, PDFs via `pymupdf`, Outlook `.msg` via `extract-msg`, spreadsheets via `openpyxl`/CSV; capped at `READ_LIMIT = 20_000` chars; binary formats return metadata only)
  - **Spreadsheets (`backend/read_spreadsheet.py`):** `read_spreadsheet`, `edit_spreadsheet`
  - **Live web research:** `search_web` (DuckDuckGo HTML endpoint + stdlib `HTMLParser`), `fetch_web_page` (stdlib `HTMLParser` stripping `script`, `style`, `noscript`, `svg`, `template`, `nav`, `footer`, `aside`, capped at `20_000` chars)
  - Tool errors raise `ToolError` and are returned to the model as `{"error": "..."}` JSON so it can recover gracefully.
- **CLI Modes (`_CLI_TOOLS_GUIDE`, `_GEMINI_TOOLS_GUIDE`):**
  - Appends a mapping guide telling the CLI to use its native search/read/web tools (`Read`/`Glob`/`Grep`/`WebSearch`/`WebFetch` for Claude; `read_file`/`glob`/`grep_search`/`list_directory`/`google_web_search`/`web_fetch` for Gemini) with `--add-dir` / `--include-directories` scoping.
  - Injects `<open_tasks today="..." count="...">` (up to `CLI_TASK_LIMIT = 200` tasks) and `<conversation><user>...</user><assistant>...</assistant></conversation>` directly on `stdin`.

### 3.3 File Attachments (`_attachment_block()`)

- Users attach files via file picker, drag-and-drop onto the composer, or clipboard paste.
- The frontend uploads files via XHR (`POST /api/notes/image` -> `{ url }`) before sending and stores `ChatAttachment` metadata (`name`, `url`, `size`, `content_type`) on the user entry.
- On the backend, `_message_text()` formats each attachment as:
  `[Attached file: "<name>" (size: <N> bytes, local path: <abs_path>)]`
  For readable formats (`TEXT_SUFFIXES`, `SPREADSHEET_SUFFIXES`, `.pdf`, `.msg`), it immediately extracts and appends `<attachment_content name="...">...</attachment_content>` so both CLI and API models can analyze attachments directly without extra tool calls.

### 3.4 Saved Slash Commands (`/api/prompts`)

- Per-workspace reusable commands stored in SQLite (`SavedPrompt`: `command`, `description`, `instruction`).
- Typing `/...` (single token, no spaces yet) opens a keyboard-navigable `CommandMenu` (`ArrowUp`/`ArrowDown`/`Enter`/`Tab`/`Escape`) above the composer.
- In the UI transcript, `/cmd rest` renders cleanly as an accented monospace badge with the instruction in its hover tooltip.
- In `historyContent()` sent to the LLM, it expands to:
  ```text
  [Saved prompt /cmd]
  <instruction>

  User input: <rest>
  ```

### 3.5 Three-Tier Access Control & Approval Diff Flow

Write safety is enforced **server-side** in `backend/file_layer.py`, never solely via prompts:

| `AccessMode` | API Tools Offered | Server Enforcement (`file_layer.write_note`) | UX Behavior |
| :--- | :--- | :--- | :--- |
| `read_only` | `write_note`, `edit_spreadsheet` omitted | Raises `AccessDeniedError` | Agent explains user must switch modes |
| `ask_first` | `write_note` offered (`edit_spreadsheet` refuses) | Raises `ApprovalRequiredError` unless `approved=True` | Emits `ProposedEdit` diff card (`Approve` / `Reject`) |
| `write_directly` | All write tools offered | Writes atomically + records version in SQLite `history` | Immediately updates disk and shows `Wrote <file>` chip |

- **CLI `<write_note>` protocol:** Since CLI subprocesses are denied direct file-edit tools, `_CLI_WRITE_PROTOCOL` instructs them to emit `<write_note path="relative/path.md">...</write_note>` blocks (with optional YAML front-matter). `_apply_write_blocks()` extracts each block with regex, strips it from the reply text, executes it through `_Turn.write_note()`, and appends synthetic `write_note` summaries to `tool_calls`.
- **Optimistic locking & diff UI (`EditCard` in `CopilotChat.tsx`):**
  - Each `ProposedEdit` carries `path`, `content`, `frontmatter`, `previous_content`, `previous_frontmatter`, and SHA-256 `base_hash`.
  - `EditCard` computes an O(n*m) LCS line diff (`diffLines()`), folding unchanged stretches beyond `CONTEXT_LINES = 3` lines.
  - Clicking **Approve** calls `POST /api/notes/apply-edit`, which checks `file_layer.note_hash(path) == request.base_hash` (returning `409 Conflict` if the note was modified externally since proposal), writes the note atomically, and records `source="copilot_agent_approved"`.
  - `historyContent()` appends `[The user approved and saved the edit to <path>]` or `[The user rejected the edit to <path>]` to past assistant entries on subsequent turns.
  - **Cross-tab live sync (`desktop/src/lib/notes.ts`):** After any write or approval, `notifyNoteUpdated(spaceId, path)` dispatches both a `window` `CustomEvent("copilot:note-updated")` and a `BroadcastChannel("copilot:notes")` message so open note editors refresh immediately.

---

## 4. Streaming Protocol, Cancellation & Live Activity UX

### 4.1 NDJSON Wire Contract (`POST /api/chat/stream`)

FastAPI returns `StreamingResponse(lines(), media_type="application/x-ndjson")`, one JSON event per newline:

| Event `type` | Fields | Meaning |
| :--- | :--- | :--- |
| `thought` | `subject: string \| null`, `text: string` | Model thinking / reasoning update |
| `tool_start` | `id: string`, `name: string`, `arguments: object \| null` | Tool execution began (`content` stripped from `write_note` args) |
| `tool_end` | `id: string`, `name: string`, `ok: boolean` | Tool execution completed (`ok` false on error) |
| `text_delta` | `delta: string` | Incremental reply markdown chunk |
| `notice` | `text: string` | Non-fatal system notice (e.g., Gemini fallback) |
| `done` | `response: ChatResponse` | Terminal authoritative payload (`reply`, `proposed_edits`, `written_paths`, `tool_calls`) |
| `error` | `detail: string`, `status_code: number` | Stream error (`503` unconfigured, `502` upstream/CLI failure) |

### 4.2 Cooperative Cancellation & Windows Subprocess Cleanup

- **FastAPI bridge (`backend/main.py`):**
  ```python
  cancel = agent.StreamCancel()
  events = agent.stream_chat(..., cancel=cancel)
  ...
  async def lines() -> AsyncIterator[str]:
      try:
          while True:
              line = await anyio.to_thread.run_sync(next_line, abandon_on_cancel=True)
              if line is None:
                  return
              yield line
      finally:
          cancel.cancel()
  ```
  `abandon_on_cancel=True` ensures client disconnects / **Stop** clicks do not block waiting for the next stdout line from a blocking subprocess.
- **Process tree termination (`_terminate_process()` in `backend/agent.py`):**
  - On Windows (`os.name == "nt"`), CLI wrappers like `claude.cmd` / `gemini.cmd` spawn child `node.exe` processes that survive `process.kill()` on the parent shell. `_terminate_process()` runs `taskkill /F /T /PID <pid>` to terminate the entire process tree cleanly. On POSIX it uses `process.terminate()` + `process.kill()`.
  - CLI subprocesses also enforce a `900s` timeout via `threading.Timer`.

### 4.3 Frontend Stream Decoder, Live Activity Card & Smooth Payout (`CopilotChat.tsx`)

- **Partial-line NDJSON buffering (`readResponse()`):** Reads `res.body.getReader()` with `new TextDecoder()` (`{ stream: true }`), splitting on `"\n"` and retaining the incomplete trailing fragment in `buffer` until the next chunk arrives.
- **Paragraph-break protection (`textBroken`):** Whenever a `thought` or `tool_start` event occurs after partial reply text, both `_gemini_events()` (backend) and `progressWith()` (frontend) ensure at least `"\n\n"` precedes the next `text_delta`, preventing headings, lists, or tables from concatenating mid-line onto earlier prose.
- **Hiding `<write_note>` during live streaming:** `LiveActivityCard` strips any complete or in-progress `<write_note...>` blocks via `.replace(/<write_note[\s\S]*?(?:<\/write_note>|$)/g, "")` so raw XML never flickers in the chat bubble.
- **Human-readable tool descriptions (`describeToolCall()`):** Maps both internal Python tools and Claude/Gemini CLI tools into friendly labels (e.g., `search_local_files`/`Glob`/`glob` -> `"Searching files"`, `read_local_file`/`Read`/`read_file` -> `"Reading file"`, `search_web`/`WebSearch`/`google_web_search` -> `"Searching the web"`), putting the raw `tool(args)` signature in the element's `title` tooltip.
- **Phased status indicator (`LiveActivityCard`):**
  1. `thinking` (`SpinnerIcon`, badge `"Thinking"` or `"Researching"` with step counter + scrollable tool list + truncated 2-line thought preview)
  2. `answering` (`PencilIcon`, badge `"Writing response"`, live `ChatMarkdown` preview + pulsing `●` caret)
  3. `finished` (`CheckIcon`, badge `"Finished"`, held for `400ms` before committing the `Entry` to the thread)
- **Smooth typewriter payout (`payoutReply()`):** Because LiteLLM runs non-streaming tool rounds and delivers the full `reply` only in the final `done` event, if `latestProgress.streamingText.trim() !== body.reply.trim()`, `payoutReply()` splits `body.reply` on `/\S+\s*|\n+/g` and emits chunks every `20ms` with adaptive step size `Math.max(1, Math.min(6, Math.ceil(totalTokens / 60)))`—typing short answers word-by-word while finishing long replies in ~1.5–2 seconds. Clicking **Stop** during payout completes the text immediately without aborting or discarding the answer.

---

## 5. Formatting, Markdown Rendering, Math & Clipboard Setup

### 5.1 Frontend Markdown & Math Dependencies (`desktop/package.json`)

```json
{
  "dependencies": {
    "katex": "^0.19.0",
    "react-markdown": "^9.1.0",
    "rehype-katex": "^7.0.1",
    "remark-gfm": "^4.0.1",
    "remark-math": "^6.0.0"
  }
}
```

- **Security boundary (`ChatMarkdown` vs. `NoteMarkdown`):**
  - `ChatMarkdown` (`CopilotChat.tsx`) intentionally **omits `rehype-raw`**, so raw HTML emitted by an LLM is escaped as text rather than parsed into DOM.
  - Saved document notes (`NotePage.tsx`) additionally compose `rehypeRaw` -> `[rehypeSanitize, NOTE_HTML_SCHEMA]` -> custom AST plugins (`liftCellColors`, `layoutMedia`) -> `rehypeKatex` to allow controlled inline colors, cell tints, alignment divs, and sized media while stripping unsafe tags.

### 5.2 `ChatMarkdown` Component, URL Transform & Custom Elements (`desktop/src/components/CopilotChat.tsx`)

```tsx
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import { Link } from "react-router-dom";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";

// Matches file: URLs, Windows drive paths (C:\..., C:/...), or UNC paths (\\server\...)
export function isLocalHref(href: string | null | undefined): href is string {
  return !!href && /^(file:|[a-z]:[\\/]|\\\\)/i.test(href);
}

/** Keeps links to local files and folders, which react-markdown's defaultUrlTransform would strip. */
function chatUrlTransform(url: string): string {
  if (/^file:/i.test(url)) return url;
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // Stray `%`: leave untouched.
  }
  return isLocalHref(decoded) ? decoded : defaultUrlTransform(url);
}

const CHAT_MARKDOWN_COMPONENTS: Components = {
  // 1. Three-way link handling: SPA route -> <Link>, local file -> OS launcher, web URL -> new tab
  a: ({ node: _node, ref: _ref, ...props }) => {
    const href = props.href;
    if (href && /^\/(?!\/|api\/)/.test(href)) {
      const { href: _href, ...rest } = props;
      return <Link {...rest} to={href} />;
    }
    if (!isLocalHref(href)) return <a {...props} target="_blank" rel="noopener noreferrer" />;
    return (
      <a
        {...props}
        title={href}
        onClick={(e) => {
          e.preventDefault();
          void openLocalFile(href);
        }}
      />
    );
  },
  // 2. Inline code spans containing local file paths become clickable links
  code: ({ node: _node, ref: _ref, ...props }) => {
    const text = typeof props.children === "string" ? props.children.trim() : "";
    if (/language-/.test(props.className ?? "") || text.includes("\n") || !isLocalHref(text)) {
      return <code {...props} />;
    }
    return (
      <code
        {...props}
        role="link"
        tabIndex={0}
        title={`Open ${text}`}
        className="cursor-pointer hover:border-accent hover:text-accent"
        onClick={() => void openLocalFile(text)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void openLocalFile(text);
        }}
      />
    );
  },
};

function ChatMarkdown({ content }: { content: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      urlTransform={chatUrlTransform}
      components={CHAT_MARKDOWN_COMPONENTS}
    >
      {content}
    </Markdown>
  );
}
```

**Why `chatUrlTransform` matters:** By default, `react-markdown` treats `C:\Projects\Report.pdf` as an unknown URL scheme (`c:`) and strips `href` to `""`. Decoding and whitelisting `isLocalHref(decoded)` keeps local citations functional, while `openLocalFile()` verifies path existence via `/api/local-files/check`, copies the UNC path to the clipboard as fallback, and opens a custom OS protocol URL (`copilot-open://open?path=...&unc=...&origin=...`).

### 5.3 CSS Theme Tokens, Tailwind Config & `.markdown` Styling

#### Brand Variables (`desktop/public/styles/brand.css`)

```css
:root {
  --dc-ink: #101820;
  --dc-stone-50: #F3F5F6;
  --dc-stone-300: #C4CBD0;
  --dc-stone-500: #6F7B84;
  --dc-stone-600: #4B5762;
  --dc-stone-800: #18232D;
  --dc-brass-light: #B07A1A;
  --dc-brass-text: #8A5A0C;
  --dc-brass-dark: #E0A94A;
  --dc-font-mono: "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace;
  color-scheme: light dark;
}

:root, [data-theme="light"] {
  --dc-bg: var(--dc-stone-50);
  --dc-surface: #FFFFFF;
  --dc-fg: var(--dc-ink);
  --dc-muted: var(--dc-stone-600);
  --dc-line: var(--dc-stone-300);
  --dc-accent: var(--dc-brass-light);
  --dc-accent-text: var(--dc-brass-text);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --dc-bg: var(--dc-ink);
    --dc-surface: var(--dc-stone-800);
    --dc-fg: var(--dc-stone-50);
    --dc-muted: #AAB4BC;
    --dc-line: #2E3A45;
    --dc-accent: var(--dc-brass-dark);
    --dc-accent-text: var(--dc-brass-dark);
  }
}
```

#### Tailwind Opacity-Aware Variable Bridge (`desktop/tailwind.config.js`)

Using `color-mix` lets Tailwind opacity modifiers (`bg-accent/15`, `bg-background/70`) work cleanly on CSS custom properties:

```js
const brand = (name) => `color-mix(in srgb, var(--dc-${name}) calc(<alpha-value> * 100%), transparent)`;

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "media",
  theme: {
    extend: {
      colors: {
        background: brand("bg"),
        surface: {
          raised: brand("surface"),
          panel: brand("bg"),
          active: brand("line"),
          hover: "color-mix(in srgb, var(--dc-line) calc(<alpha-value> * 50%), transparent)",
        },
        border: {
          default: brand("line"),
          light: brand("line"),
          strong: brand("muted"),
        },
        text: {
          primary: brand("fg"),
          secondary: brand("muted"),
          muted: brand("stone-500"),
          onAccent: brand("ink"),
        },
        accent: {
          DEFAULT: brand("accent"),
          primary: brand("accent"),
          soft: brand("accent-text"),
        },
      },
      fontFamily: {
        sans: ["IBM Plex Sans", "sans-serif"],
        mono: ["var(--dc-font-mono)"],
      },
      // Two pixels above Tailwind's defaults (12px / 14px) for readable compact chat panes.
      fontSize: {
        xs: ["0.875rem", { lineHeight: "1rem" }],
        sm: ["1rem", { lineHeight: "1.25rem" }],
      },
    },
  },
};
```

#### Font Metric Tuning & `.markdown` Stylesheet (`desktop/src/index.css`)

- `@font-face` declarations for `"IBM Plex Sans"` and `"IBM Plex Mono"` set `ascent-override: 108%; descent-override: 22%;` so text-selection highlight boxes sit centered over capitals rather than shifted downward.
- Instead of `@tailwindcss/typography` (`prose`), chat bubbles wrap `<ChatMarkdown />` in `<div className="markdown" onCopy={copyCleanSelection}>` styled with explicit, compact Tailwind `@apply` rules:

```css
/* Co-pilot chat replies (rendered markdown). */
.markdown > * + * { @apply mt-2; }
.markdown h1 { @apply mt-3 text-base font-semibold text-text-primary; }
.markdown h2 { @apply mt-3 text-sm font-semibold text-text-primary; }
.markdown h3 { @apply mt-2.5 text-xs font-semibold text-text-primary; }
.markdown h4, .markdown h5, .markdown h6 { @apply mt-2 text-xs font-semibold text-text-primary; }
.markdown strong, .markdown b { @apply font-semibold text-text-primary; }
.markdown hr { @apply my-3 border-border-default; }
.markdown ul { @apply list-disc space-y-1 pl-5; }
.markdown ol { @apply list-decimal space-y-1 pl-5; }
.markdown li > ul, .markdown li > ol { @apply mt-1; }
.markdown a { @apply text-accent underline; }
.markdown code {
  @apply rounded border border-border-default bg-background/70 px-1 py-0 align-baseline font-mono text-[0.85em] text-text-primary;
}
.markdown pre {
  @apply overflow-x-auto rounded-md border border-border-default bg-background/80 p-2.5 font-mono text-[0.85em] text-text-primary;
}
.markdown pre code { @apply border-0 bg-transparent p-0 text-[1em]; }
.markdown table { @apply border-collapse text-xs; }
.markdown th, .markdown td { @apply border border-border-default px-2 py-1 text-left; }
.markdown th { @apply bg-background/60 font-semibold text-text-primary; }
.markdown blockquote { @apply border-l-2 border-border-light pl-3 text-text-secondary; }

/* Inline math at ~prose height; keep hidden MathML out of visual drag-selection highlights. */
.markdown .katex {
  font-size: 1.05em;
  line-height: 1;
}
.katex .katex-mathml {
  user-select: none;
}
```

### 5.4 Clean Math & Rich Clipboard Pipeline (`desktop/src/components/noteFormatting.ts`, `CopilotChat.tsx`)

KaTeX renders every formula as two sibling layers: visible layout spans (`.katex-html`) and hidden MathML (`.katex-mathml` containing `<annotation encoding="application/x-tex">`). Without special handling, browser copy-paste either duplicates the formula in garbled plain text or loses the original LaTeX delimiters.

The assistant solves this with three coordinated functions:

1. **`cleanMathForClipboard(root)`:**
   - Queries `annotation[encoding="application/x-tex"]` inside `.katex-display` and `.katex`.
   - Stamps `data-math-block="<tex>"` / `data-math-inline="<tex>"` attributes onto the container elements.
   - Deletes `.katex-html` (leaving only clean MathML for external rich-text apps like Word/Confluence).
   - Walks text nodes with `createTreeWalker(..., NodeFilter.SHOW_TEXT)` to strip `\u200B` zero-width spaces padded by KaTeX.
2. **`selectionToClipboard(root)` + `copyCleanSelection(event)` (wired to `onCopy` on `.markdown`):**
   - If the user's selection starts or ends inside a `.katex-display` or `.katex` element, expands the cloned `Range` via `setStartBefore` / `setEndAfter` to capture the entire formula.
   - Re-wraps the cloned fragment in semantic ancestor elements (`H1`–`H6`, `UL`, `OL`, `LI`, `PRE`, `CODE`, `BLOCKQUOTE`, `TABLE`, `THEAD`, `TBODY`, `TR`, `STRONG`, `B`, `EM`, `I`, `DEL`, `S`, `A`) so partial selections inside headings/lists/tables paste cleanly.
   - Builds **two** representations:
     - `text/html`: cloned DOM processed by `cleanMathForClipboard()`.
     - `text/plain`: cloned DOM where `.katex-display` nodes are replaced with `\n$$\n<tex>\n$$\n` and `.katex` nodes with `$<tex>$` (using `$...$` delimiters), serialized with block line breaks, `"- "` list bullets, and `"\t"` table column tabs.
3. **Full-reply "Copy" button (`copyReply()` in `CopilotChat.tsx`):**
   - Clones the rendered `.markdown` element, runs `cleanMathForClipboard(clone)`, and writes **both** `text/html` (the cleaned rendered HTML) and `text/plain` (the original raw markdown string) using `navigator.clipboard.write([new ClipboardItem(...)])`, falling back to `navigator.clipboard.writeText(markdown)`.
4. **Optional rich-editor paste normalizer (`transformNotePastedHTML()`):**
   - If your app also includes a TipTap/ProseMirror rich editor, `transformNotePastedHTML()` parses pasted HTML, converts `.katex-display` / `[data-math-block]` and `.katex` / `.katex-mathml` / `[data-math-inline]` back into native editor math nodes (`div[data-math-block]`) and marks (`span[data-math-inline]`), strips `.katex-html` and `\u200B`, and unwraps redundant `<strong>`/`<b>` inside headings `<h1>`–`<h6>`.

---

## 6. Quick-Start Replication Checklist & Dependencies

### Backend Dependencies (`backend/requirements.txt`)

Minimum core for the chat + model routing + catalog backend:

```txt
fastapi>=0.115
uvicorn[standard]>=0.30
pydantic-settings>=2.4
pyyaml>=6.0
litellm>=1.50
python-multipart>=0.0.9
# Optional local file extractors used by tools & attachments:
pymupdf>=1.24          # PDF text extraction
openpyxl>=3.1          # Excel read/edit
extract-msg>=0.48      # Outlook .msg email parsing
```

### Frontend Dependencies (`desktop/package.json`)

```json
{
  "dependencies": {
    "katex": "^0.19.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "react-markdown": "^9.1.0",
    "react-router-dom": "^6.28.0",
    "rehype-katex": "^7.0.1",
    "remark-gfm": "^4.0.1",
    "remark-math": "^6.0.0"
  }
}
```

### Recommended Build Order for a New Project

1. **Settings & Catalog (`config.py`, `model_catalog.py`):** Set up `pydantic-settings` with `SecretStr`, default model tables, `models_catalog.json` mtime/size-cached loader, and `/api/models` + `/api/models/refresh`.
2. **Agent Runner (`agent.py`):** Implement `StreamCancel` (with Windows `taskkill /F /T`), `_litellm_turn()` (with thought-signature preservation and final-round tool removal), and CLI `stream-json` adapters with `stdin` piping.
3. **FastAPI Stream & Sync Routes (`main.py`):** Expose `POST /api/chat/stream` (`anyio.to_thread.run_sync(..., abandon_on_cancel=True)` + `cancel.cancel()` in `finally`), `GET`/`PUT /api/chat/history`, `/api/prompts`, and `/api/notes/apply-edit` (if supporting gated edits).
4. **Collapsible Chat Shell & History Sync (`Layout.tsx`, `CopilotChat.tsx`):** Keep the chat mounted while hidden, store threads in `localStorage` + debounced remote sync, and implement `readResponse()` + `LiveActivityCard` + `payoutReply()`.
5. **Markdown, Math & Theme (`brand.css`, `tailwind.config.js`, `index.css`):** Wire `ChatMarkdown` (`remark-gfm`, `remark-math`, `rehype-katex`), `urlTransform`, custom `<a>`/`<code>` handlers, and the `.markdown` + `.katex` CSS rules.
6. **Rich Clipboard & Diff Cards (`noteFormatting.ts`, `EditCard`):** Add `cleanMathForClipboard`, `selectionToClipboard`, dual-MIME `copyReply()`, and SHA-256-guarded diff approval cards.
