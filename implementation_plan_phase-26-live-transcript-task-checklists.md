# Implementation Plan — `phase-26-live-transcript-task-checklists`

**Task:** Two features for the Mobile Companion PWA (`mobile/`) and shared backend (`backend/`), with zero `desktop/` edits:
1. **Live Progressive Meeting Transcript** during mobile meeting recording (`POST /api/voice/transcribe-chunk` + client-side 16 kHz mono WAV pause-aligned chunking + expandable live transcript pane inside `MobileListenWidget`).
2. **One-Tap Checklist Toggling in Mobile Task Descriptions** (interactive one-byte markdown flip in `TaskDetailSheet` via `NoteMarkdown`, plus a compact `done/total` progress counter in the Description header, while Published Notes, Co-Pilot replies, and Task Discussion comments stay strictly inert).

**Branch:** `phase-26-live-transcript-task-checklists`

---

## Decisions Locked with Iris (UI/UX Consultation)

1. **Collapsed recording bar unchanged:** `CollapsedBar` stays discreet and bare (borderless hairline + brass dot + `"Meeting in progress, taking notes"` / `"Meeting paused"` / `"Transcribing meeting…"`). Zero border, zero card bg, zero mic icon, zero `LISTEN`/`PAUSED` text, zero live preview teaser.
2. **Live transcript pane lives inside the expanded state only:**
   - Default open when user expands the recording bar; remember per-session hide/show toggle in component state/ref (not persisted).
   - Header row (`h-8`, 12px text): mono `LIVE` badge + sentence-case status (`Listening`, `Transcribing…`, `Paused`, `Offline · will catch up`) + toggle chevron. (Never uppercase `LISTEN` or `PAUSED`.)
   - Scrollable `max-h-[30vh] overflow-y-auto overscroll-contain` list so the pane never pushes Jose's notes down while typing.
   - Natively selectable `.listen-transcript select-text cursor-text`, `aria-live="off"` on the `<ol>`.
   - Smart auto-scroll pins only when within `24px` of bottom; respects `prefers-reduced-motion: reduce`; shows compact `26px` `↓ Latest` pill when scrolled up.
   - Unattributed live lines with `"Speakers are added when you stop"` caption.
   - Chunk errors show quiet inline `"Offline · live text paused. Recording continues."` (no danger red, never trips `failed` card or `reportFetch(false)`).
   - Keep `liveSegments` intact through `processing` and `failed`: dimmed read-only preview beneath the processing bar when expanded & open, and collapsed-by-default `"Show live preview"` fallback inside the `failed` alert card so Jose can still copy live text before retrying or discarding.
   - On Stop completion, the uninterrupted full recording still uploads to `POST /api/voice/transcribe` for full-file Whisper + CAM++ speaker diarization + voiceprint recognition + seekable audio playback + topic auto-titling, replacing the live preview cleanly.
3. **One-tap checklist toggling in Task Descriptions only:**
   - Checkbox-only tap (text taps keep selecting text and opening links/pills).
   - Preserve `<input type="checkbox">` as the direct child of `li.task-list-item` (`:scope > input[type=checkbox]`), `18px × 18px`, `gap: 8px`, `margin-top: 2px` in `.note-body-compact`. Do NOT wrap in `<label>` or `<button>`.
   - Expanded left-gutter touch target via `::before` (`inset: -3px -6px -3px -10px`) so it does not overlap adjacent items or `.task-list-content` pills/links.
   - Exact one-byte markdown flip (`' '` ↔ `'x'`) verified against the HAST `li.position.start.offset` before mutating. Non-matching or raw-HTML checkboxes stay inert.
   - Compact mono `done/total` counter next to `Description` `h3` (`aria-label="${done} of ${total} done"`, turns `text-accent` when complete, hidden when `total === 0`).
   - Offline state dims checkboxes (`opacity: 0.6`, `disabled`, `aria-disabled="true"`) with no tap toast. Published Notes, Co-Pilot replies, and Task Discussion comments pass no toggle handler and stay strictly inert.

---

## Backend Specification (Jibby — strictly `backend/` and `backend/tests/`)

1. **`backend/schemas.py`**:
   - Add `VoiceLiveSegment(BaseModel)`:
     - `start: float`
     - `end: float`
     - `text: str`
   - Add `VoiceChunkResult(BaseModel)`:
     - `segments: list[VoiceLiveSegment] = Field(default_factory=list)`
     - `text: str = ""`

2. **`backend/voice.py`**:
   - Add constants: `MAX_LIVE_PROMPT_CHARS = 300`, `LIVE_MIN_AUDIO_SECONDS = 0.2`.
   - Add `_decode_audio_bytes(raw: bytes, suffix: str) -> np.ndarray`:
     - Returns 1D `np.ndarray` (`dtype=np.float32`, 16 kHz mono, `-1.0..1.0`).
     - Fast zero-disk path for `.wav`: read via `wave.open(io.BytesIO(raw), "rb")`.
       - If `sampwidth == 2`: call `resample_and_downmix(frames, rate, channels, TARGET_RATE).astype(np.float32) / 32768.0`.
       - If `sampwidth == 1`: convert unsigned 8-bit PCM to signed float32 `((uint8 - 128.0) / 128.0)`, downmix channels and resample to `TARGET_RATE`.
       - Otherwise fall through to PyAV.
     - Fallback path (non-WAV or exotic WAV): open `av.open(io.BytesIO(raw))`, find first audio stream, resample via `av.AudioResampler(format="flt", layout="mono", rate=TARGET_RATE)`, concatenate to 1D `np.float32`. Raise `VoiceError` on unreadable/corrupt audio or missing audio stream.
   - Add `transcribe_chunk(raw: bytes, suffix: str = ".wav", *, offset_seconds: float = 0.0, previous_text: str = "") -> dict[str, Any]`:
     - Stateless & read-only: writes NO files, NO DB rows, NO `SESSION` mutations.
     - Calls `samples = _decode_audio_bytes(raw, suffix)`.
     - If `len(samples) < int(TARGET_RATE * LIVE_MIN_AUDIO_SECONDS)`: return `{"segments": [], "text": ""}` without loading Whisper.
     - Clean `prompt = re.sub(r"\s+", " ", previous_text or "").strip()[-MAX_LIVE_PROMPT_CHARS:] or None`.
     - Resolve `language = settings.whisper_language if settings.whisper_language not in ("", "auto") else None`.
     - Acquire `_TRANSCRIBE_LOCK`:
       - `model = get_whisper_model()`
       - Call `model.transcribe(samples, beam_size=1, language=language, vad_filter=True, vad_parameters={"min_silence_duration_ms": 350}, condition_on_previous_text=False, initial_prompt=prompt, no_speech_threshold=0.6, log_prob_threshold=-1.0)`.
       - Note: `faster-whisper 1.2.1` accepts a 1D `np.float32` array directly in memory.
       - Build `segments = [{"start": round(base + float(seg.start), 2), "end": round(base + float(seg.end), 2), "text": text}, ...]` for non-empty trimmed `seg.text`, where `base = max(0.0, float(offset_seconds))`.
     - Return `{"segments": segments, "text": " ".join(s["text"] for s in segments)}`.

3. **`backend/main.py`**:
   - Add `MAX_VOICE_CHUNK_BYTES = 5 * 1024 * 1024` (5 MB).
   - Add `@app.post("/api/voice/transcribe-chunk")`:
     - Parameters: `file: UploadFile = File(...)`, `offset_seconds: float = Form(0.0, ge=0.0)`, `previous_text: str = Form("", max_length=500)`.
     - Validate `suffix = Path(file.filename or "").suffix.lower() or ".wav"` is in `_VOICE_UPLOAD_SUFFIXES` (else HTTP `400`).
     - Read bytes incrementally up to `MAX_VOICE_CHUNK_BYTES`; if exceeded, raise HTTP `413`.
     - If `not raw`: return `schemas.VoiceChunkResult(segments=[], text="")`.
     - Run `voice.transcribe_chunk` in `anyio.to_thread.run_sync(...)`.
     - Map `voice.VoiceError` → HTTP `400`; unexpected errors → HTTP `500`.
     - Return `schemas.VoiceChunkResult.model_validate(result)`.

4. **`backend/tests/test_voice.py`**:
   - Unit tests for `_decode_audio_bytes` (16 kHz mono WAV, 48 kHz stereo WAV resampling/downmix, 8-bit WAV, in-memory PyAV WebM/Ogg, corrupt bytes raising `VoiceError`).
   - Unit tests for `transcribe_chunk` (sub-0.2s returns empty without loading Whisper; mocked Whisper verifies `beam_size=1`, `vad_filter=True`, `condition_on_previous_text=False`, `initial_prompt` capped to last 300 chars, `offset_seconds` applied to `start`/`end`, empty segments filtered).
   - Endpoint tests for `POST /api/voice/transcribe-chunk` (happy path returns offset-adjusted segments + joined text and writes ZERO files to `recordings_dir()` or `notes_dir`; empty upload returns empty result; invalid extension `400`; oversized upload `413`; negative `offset_seconds` `422`; `previous_text` > 500 chars `422`).
   - Run `cd backend && python -m pytest -q -p no:warnings`.

---

## Mobile UI Specification (Iris — strictly `mobile/`, `mobile/tests/`, `mobile/screenshots/`)

### Part A — Live Progressive Meeting Transcript

1. **`mobile/src/lib/clientAudio.ts`**:
   - Extend `ClientRecordingOptions` with optional `onChunk?: (chunk: { blob: Blob; offsetSeconds: number; durationSeconds: number }) => void`.
   - Export pure helpers `downsampleTo16k(samples: Float32Array, inputRate: number): Float32Array` and `encodeWav16k(samples: Float32Array): Blob` (16-bit mono 16 kHz RIFF PCM WAV).
   - Keep `MediaRecorder` (`chunks[]`, `recorder.start(1000)`) completely untouched as the master uninterrupted full-meeting recording.
   - When `options.onChunk` is provided and `context` exists, tap the existing `MediaStreamAudioSourceNode` into a lightweight PCM collector:
     - Prefer `AudioWorkletNode` loaded from an inline `Blob` URL (`registerProcessor("pcm-tap", ...)`, revoking URL after `addModule`), falling back cleanly to `context.createScriptProcessor(4096, 1, 1)` routed through a `GainNode` with `gain.value = 0` to `context.destination` (zero feedback).
     - Track active (non-paused) 16 kHz sample cursor so each emitted chunk has accurate `offsetSeconds = chunkStartSample / 16000`.
     - Ignore incoming samples while `recorder.state !== "recording"` (paused/inactive).
     - Pause-aligned chunking constants: `MIN_CHUNK_SEC = 4.0`, `MAX_CHUNK_SEC = 7.0`, `PAUSE_MS = 350`, `SILENCE_RMS = 0.008`, `PAUSE_RMS = 0.014`, `FLUSH_MIN_SEC = 0.6`.
     - Emit a chunk when accumulated duration `>= MIN_CHUNK_SEC` AND trailing low-energy pause `>= PAUSE_MS`, OR when accumulated duration `>= MAX_CHUNK_SEC` (when forced at `MAX_CHUNK_SEC`, split at the lowest-RMS 100ms frame in the last 1.0s and carry the remainder forward to avoid clipping words).
     - Silence gate: if max RMS across the window `< SILENCE_RMS`, skip `onChunk` and advance `chunkStartSample` silently.
     - On `pause()`: if buffered non-silent audio `>= FLUSH_MIN_SEC`, emit it immediately before pausing.
     - On `stop()` / `cleanup()`: disconnect/close PCM tap immediately and emit no further chunks.

2. **`mobile/src/lib/voiceContext.tsx`**:
   - Export `LiveSegment = { start: number; end: number; text: string }` and `LiveStatus = "idle" | "listening" | "transcribing" | "offline"`.
   - Expose `liveSegments: LiveSegment[]` and `liveStatus: LiveStatus` on `VoiceContextValue`.
   - In `acquireMic()`, wire `onChunk`:
     - Serialize chunk uploads so at most **1** `POST /api/voice/transcribe-chunk` request is in flight at a time, guarded by an `AbortController` (`chunkAbortRef`).
     - Queue pending chunks up to a bounded cap (max 3 queued chunks; drop oldest if offline for a long stretch so memory never grows unbounded).
     - Send `FormData` with `file` (`chunk.wav`), `offset_seconds`, and `previous_text` (last 300 chars of joined `liveSegments`).
     - While sending: set `liveStatus = "transcribing"`. On success: append non-empty `segments` to `liveSegments` and set `liveStatus = "listening"`.
     - On chunk error (network/5xx, excluding `AbortError`): set `liveStatus = "offline"`, do NOT interrupt recording, do NOT raise `stopError`/`failed` status, and do NOT call `reportFetch(false)`.
     - Ignore stale responses if session changed or was stopped (`sessionRef.current?.widgetId !== activeId`).
   - On `attachSession()`: reset `liveSegments = []`, `liveStatus = "listening"`, clear pending chunk queue.
   - On `stop()`: abort `chunkAbortRef` and clear pending chunk queue immediately before flushing note & uploading final audio; **keep `liveSegments` intact** through `processing` and `failed`.
   - On `finish()` (Stop succeeded) and `cancel()` (Discard): abort `chunkAbortRef`, clear queue, reset `liveSegments = []` and `liveStatus = "idle"`.

3. **`mobile/src/notes/MobileListenWidget.tsx`**:
   - **Collapsed bar (`CollapsedBar`):** Keep **100% unchanged** — bare borderless, backgroundless hairline + `BrassDot` + `"Meeting in progress, taking notes"` / `"Meeting paused"` / `"Transcribing meeting…"`. Zero border, zero card bg, zero mic icon, zero `LISTEN`/`PAUSED` text, zero live preview teaser.
   - **Expanded recording/paused (`bare === "expanded"`):**
     - Keep `<RecordingControls onCollapse={() => setExpanded(false)} />` and the compact wake-lock / interrupted caption unchanged.
     - Directly underneath inside the same borderless `bg-surface-raised` container (separated only by `border-t border-border/60`, padding `<= 10px` — NO nested card border), render `<LiveTranscriptPane />`:
       - Header row (`flex h-8 items-center gap-2 px-2.5`):
         - Mono tag `LIVE` (`font-mono text-xs font-medium tracking-[0.08em] text-accent`)
         - Status text (`text-xs text-text-muted`, sentence-case — **NEVER** uppercase `"LISTEN"` or `"PAUSED"`): `"Paused"` when `voice.status === "paused"`, `"Offline · will catch up"` when `liveStatus === "offline"`, `"Transcribing…"` when `liveStatus === "transcribing"`, else `"Listening"`.
         - Right-aligned toggle button (`h-7 w-7`, `aria-expanded={liveOpen}`, `aria-label={liveOpen ? "Hide live transcript" : "Show live transcript"}`) remembering per-session choice in state/ref (default `true` when expanded).
       - When `liveOpen`:
         - Scroll container (`relative`): `<div ref={scrollRef} onScroll={onScroll} className="max-h-[30vh] overflow-y-auto overscroll-contain px-2.5 pb-2">`
         - When `voice.liveStatus === "offline"`: quiet muted inline row (`pb-1.5 text-xs text-text-muted`): `"Offline · live text paused. Recording continues."` (no danger red).
         - When `voice.liveSegments.length === 0`: `<p className="py-1 text-xs text-text-muted">Listening… text appears every few seconds</p>`.
         - When segments exist: `<ol data-testid="live-transcript" aria-live="off" tabIndex={-1} className="listen-transcript !m-0 !list-none space-y-2 !p-0 select-text cursor-text focus:outline-none">` with each `<li>` showing `<span className="mr-1.5 font-mono text-xs text-text-muted">{mmss(seg.start)}</span><span className="text-sm leading-5 text-text-primary">{seg.text}</span>`.
         - Footer caption (`pt-1.5 text-xs text-text-muted`): `"Speakers are added when you stop"`.
         - Smart auto-scroll: pin to bottom only while within `24px` of bottom; use `behavior: "auto"` when `prefers-reduced-motion: reduce`. If user scrolls up (`!pinned`), show compact docked button `<button type="button" data-testid="live-jump-latest" className="absolute bottom-2 right-2.5 flex h-[26px] items-center rounded-full border border-border-light bg-surface-panel px-2.5 font-mono text-xs text-accent shadow-md">↓ Latest</button>` to re-pin.
   - **Processing (`voice.status === "processing"`):**
     - If `expanded && liveOpen && voice.liveSegments.length > 0`: show the discreet processing bar (`CollapsedBar status="processing"`) plus a dimmed read-only live preview box beneath (`mt-1 rounded-xl bg-surface-raised/80 opacity-75`, header `LIVE · Finalizing speakers…`, same `max-h-[30vh]` scrollable `.listen-transcript` list) so the transcript stays readable until the final speaker-diarized card replaces it cleanly.
     - Otherwise keep the bare `CollapsedBar status="processing"` unchanged.
   - **Failed (`voice.status === "failed"`):**
     - Inside the existing `role="alert"` card, when `voice.liveSegments.length > 0`, add a collapsed-by-default `"Show live preview"` disclosure row (`h-8 text-xs text-text-secondary`, `data-testid="failed-live-toggle"`) expanding the selectable `.listen-transcript` list so Jose can read/copy the live text while retrying or before discarding.

### Part B — One-Tap Checklist Toggling in Task Descriptions

1. **`mobile/src/notes/checklist.ts`** (new pure helper module):
   - `TASK_MARKER = /^((?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\])/`
   - `canToggleChecklistAtOffset(markdown: string, offset: number): boolean`
   - `toggleChecklistAtOffset(markdown: string, offset: number, checked: boolean): string | null`: validates `offset` and `TASK_MARKER` match at `markdown.slice(offset)`, verifies byte at `offset + match[1].length` is `' '`, `'x'`, or `'X'`, and flips **only that single byte** (`' '` ↔ `'x'`), preserving all surrounding markdown, HTML spans, math, pills, CRLF/LF, and blank lines byte-identical. Returns `null` on mismatch.
   - `countChecklistItems(markdown: string): { done: number; total: number }`: skips fenced code blocks (```` ``` ```` / `~~~`), counts every GFM checklist item (top-level, nested, blockquote-prefixed, ordered/unordered).

2. **`mobile/src/notes/NoteMarkdown.tsx`**:
   - Extend `NoteMarkdownHandlers` with optional `onToggleChecklist?: (offset: number, checked: boolean) => void` and optional `checklistDisabled?: boolean`.
   - In `normalizeTaskLists()` (which already runs after `rehypeSanitize`):
     - Read `offset = typeof node.position?.start?.offset === "number" ? node.position.start.offset : null`.
     - Extract plain-text label from `own` nodes (recursive text join, normalized whitespace, capped at 80 chars).
     - Attach `"data-task-offset": String(offset)` (when `offset !== null`) and `"data-task-label": label` (when non-empty) onto `input.properties`.
   - Keep `components.current` stable across renders (no image remounting), passing a ref reader `() => ({ onToggle: latest.current.onToggleChecklist, disabled: !!latest.current.checklistDisabled, content: contentRef.current })` into `makeComponents` so `components.input` always reads fresh `offline`/`onToggleChecklist`/`content` at render time.
   - In `components.input`:
     - Extract `offset` (from `data-task-offset`) and `label` (from `data-task-label`).
     - Interactive ONLY when `Boolean(onToggle) && offset !== null && canToggleChecklistAtOffset(content, offset)`.
     - **Inert (Published Notes, Co-Pilot replies, Task Comments, or non-markdown HTML checkboxes):** keep exact existing `<input type="checkbox" checked={!!props.checked} readOnly tabIndex={-1} aria-label="Checklist item" onChange={() => {}} onClick={(e) => e.preventDefault()} />`.
     - **Interactive + `disabled` (Task Description while offline):** render `<input type="checkbox" checked={!!props.checked} disabled aria-disabled="true" aria-label={label || "Checklist item"} className="task-check-interactive task-check-offline" onChange={() => {}} />`.
     - **Interactive + enabled (Task Description while online):** render `<input type="checkbox" checked={!!props.checked} tabIndex={0} aria-label={label || "Checklist item"} className="task-check-interactive" onChange={(e) => { navigator.vibrate?.(8); onToggle!(offset!, e.target.checked); }} />`.
     - Keep `<input type="checkbox">` as the direct child of `li.task-list-item` (`:scope > input[type=checkbox]`). Do NOT wrap in `<label>` or `<button>`.

3. **`mobile/src/tasks/TaskDetailSheet.tsx`**:
   - Compute `checklist = useMemo(() => (task ? countChecklistItems(task.description) : { done: 0, total: 0 }), [task?.description])`.
   - In the Description section header, right beside `<h3>Description</h3>` (using `flex-1` spacer before `Edit description` so Edit never gets pushed off):
     - When `checklist.total > 0`, render `<span data-testid="description-checklist-progress" aria-label={`${checklist.done} of ${checklist.total} done`} className={`font-mono text-xs ${checklist.done === checklist.total ? "text-accent" : "text-text-muted"}`}>{checklist.done}/{checklist.total}</span>`.
   - Add `toggleDescriptionChecklist = useCallback((offset: number, checked: boolean) => { if (offline || !taskRef.current) return; const current = taskRef.current.description; const next = toggleChecklistAtOffset(current, offset, checked); if (next !== null && next !== current) queue({ description: next }, true); }, [offline, queue])`.
   - Pass `onToggleChecklist: toggleDescriptionChecklist, checklistDisabled: offline` ONLY to the Task Description `<NoteMarkdown>` (NOT to Discussion comment `<NoteMarkdown>`).

4. **`mobile/src/index.css`**:
   - Keep existing `li.task-list-item` flex layout, `18px × 18px` checkbox, `margin-top: 2px` in `.note-body-compact`, and `gap: 8px` unchanged.
   - Add interactive checkbox styles:
     - `.note-body li.task-list-item > input[type="checkbox"].task-check-interactive { position: relative; cursor: pointer; touch-action: manipulation; transition: background-color 100ms ease, border-color 100ms ease, box-shadow 100ms ease; }`
     - `.note-body li.task-list-item > input[type="checkbox"].task-check-interactive::before { content: ""; position: absolute; inset: -3px -6px -3px -10px; }`
     - `.note-body li.task-list-item > input[type="checkbox"].task-check-interactive:active:not(:disabled) { box-shadow: 0 0 0 4px rgba(242, 181, 68, 0.2); }`
     - `.note-body li.task-list-item > input[type="checkbox"].task-check-offline { opacity: 0.6; cursor: default; }`

5. **Playwright Mocks, Tests & Screenshots (`mobile/tests/` & `mobile/screenshots/`)**:
   - Update `mobile/tests/fixtures.ts`: add mock handler for `POST /api/voice/transcribe-chunk` with configurable `liveChunks`, `liveChunkFail`, `liveChunkDelay`, and recorded `liveChunkRequests`.
   - Add comprehensive Playwright tests (`mobile/tests/mobile-phase26.spec.ts` plus density audit checks) covering:
     - **Live transcript:** collapsed bar unchanged; expanded `LIVE` pane + real chunk uploads with `offset_seconds`/`previous_text` + hide/show chevron; auto-scroll pinning & `↓ Latest` (`<= 26px`); drag-selectable `.listen-transcript`; Pause freeze & chunk failure quiet offline row; Stop dimmed preview during `processing` → completed block swap; `failed` card `"Show live preview"` fallback.
     - **One-tap checklist:** `2/4` progress indicator; single tap sends 1 `PATCH` differing by 1 byte (`[ ]` ↔ `[x]`), preserving inline HTML/links/code/blank lines; rapid multi-tap coalesces to `4/4` brass; pill/link tap opens target without toggling; offline dims/disables checkboxes with zero PATCH; Published Notes & Task Discussion comments remain strictly inert; fenced `- [ ]` excluded from count and offset shifts.
     - **Density audit:** run `assertCompactDensity` on expanded live-transcript state and interactive checklist task sheet, keeping all existing 9 screens green.
   - Capture screenshots in `mobile/screenshots/` (390×844):
     - `phase26-live-collapsed.png`
     - `phase26-live-expanded-entries.png`
     - `phase26-live-scrolled-up.png`
     - `phase26-live-offline.png`
     - `phase26-live-processing.png`
     - `phase26-live-failed.png`
     - `phase26-task-checklist-idle.png`
     - `phase26-task-checklist-toggled.png`
     - `phase26-task-checklist-offline.png`
   - Restore any unrelated regenerated screenshots to `HEAD`. Run `npm run typecheck`, `npm run build`, and full `npx playwright test`.

---

## Manual Verification Steps for Jose

1. **Live Progressive Transcript — Discreet Collapsed Bar:** Open [https://designer.tailf76a98.ts.net/m/](https://designer.tailf76a98.ts.net/m/) (or [http://localhost:5173/m/](http://localhost:5173/m/)). Tap `+` → **Meeting minutes** → **Use defaults**. Confirm the recording bar still starts collapsed as the bare hairline with `"Meeting in progress, taking notes"` (zero border, zero live teaser, zero mic icon).
2. **Live Progressive Transcript — Speaking & Scrollback:** Tap the horizontal line to expand the controls and `LIVE` transcript pane. Speak continuously for 15–20 seconds (with a short pause between sentences). Confirm timestamped live text appears progressively every ~4–7 seconds while you keep typing notes below it. Confirm you can select/copy text from the live list, scroll up to trigger the `↓ Latest` pill, tap Pause to freeze the pane cleanly, and collapse it back to the hairline.
3. **Live Progressive Transcript — Stop Finalization:** Tap **Stop**. Confirm the live preview stays dimly readable under the transcribing bar if expanded, then seamlessly swaps into the completed speaker-attributed block with seekable audio playback, speaker tags, and auto-title.
4. **Live Progressive Transcript — Offline Resilience:** Start another short meeting, temporarily toggle airplane mode / disconnect Tailscale for ~10s while speaking, and verify the quiet muted `"Offline · live text paused. Recording continues."` row appears without interrupting the recording or showing a red error. Reconnect, stop, and confirm the full recording uploads and transcribes cleanly.
5. **One-Tap Checklist Toggling in Task Descriptions:** Open a task on Mobile that has a checklist in its Description (including nested items, inline formatting, or a task/note pill). Verify the compact `done/total` counter appears beside `DESCRIPTION`. Tap an unchecked checkbox once and confirm it flips immediately with strikethrough and updates `done/total` (turn brass when all checked), reload to verify persistence, and confirm tapping a pill or link inside a checklist item opens it without toggling the checkbox.
6. **Offline & Inert Checklists:** Verify checklists inside Task Discussion comments and Published Notes remain inert when tapped, and that disconnecting (offline · read only) dims and disables Task Description checkboxes.


---

## Feedback Round 1 — Full-Width Comment Body/Editor & Unified Comment Composer

Per Jose's screenshot on 2026-12-31 (strictly `mobile/`, `mobile/tests/`, `mobile/screenshots/` — zero `backend/` or `desktop/` changes):

### Item A — Flush-left comment body & edit-comment box (`mobile/src/tasks/TaskDetailSheet.tsx`)
- Change Discussion comment `<li key={c.id} data-testid="comment">` from `<li className="flex gap-3">` (which pushed body & editor `40px` right past the avatar column) to a vertical stack `<li className="space-y-1.5">`:
  - Row 1 (author header): `<div className="flex items-center gap-2">` containing `<Avatar name={c.author ?? "?"} person={people.find((p) => p.name === c.author)} size={24} />`, author name, timestamp / `· edited`, and `Comment actions` (`⋮`) button.
  - Row 2 (comment body or edit-comment editor): direct child of `<li>`, aligned flush left under the avatar & author name at 100% width.

### Item B — Unified toolbar + `Cancel` / `Post` row (`mobile/src/notes/EditorToolbar.tsx`, `mobile/src/notes/CompactRichEditor.tsx`, `mobile/src/tasks/TaskDetailSheet.tsx`)
1. **`mobile/src/notes/EditorToolbar.tsx`:**
   - Remove `SubmitAction`, `submitAction` prop, `attachInStrip`, the inline `Send` icon button, and unused `Send` import (keep `Spinner` if used by NotePicker/TaskRefPicker).
   - With `hideHeading`, `EditorToolbar` now always renders the exact same toolbar for new comment, edit comment, and status-change comment: `Undo | Redo | Bold | Italic | Strikethrough | Bullet list | Numbered list | Checklist | Text colour` in the strip, with `Attach` pinned on the right behind `border-l border-border`.
2. **`mobile/src/notes/CompactRichEditor.tsx`:**
   - Remove `submitAction` prop, `resting-send` icon, `pr-12` resting padding, and unused `Send` / `SubmitAction` imports.
   - Add `blur: () => void` to `CompactHandle` (`editorRef.current?.commands.blur()`).
3. **`mobile/src/tasks/TaskDetailSheet.tsx`:**
   - Extend `SaveButton` with optional `label?: string` (default `"Save"`) and `ariaLabel?: string` so `Edit description` (`Save`), `Edit comment` (`Save`), and `Add a comment` (`Post`, `aria-label="Post comment"`) share the exact same brass-tinted pill component & `44px` tap target.
   - Add `composing` state + `commentRef` + `composerWrap` ref + `blurTimer` ref (cleaned up on unmount) for the footer comment composer:
     - `const commentActive = !offline && (composing || !!comment.trim() || !!commentError);`
     - Wrap footer composer in `<div ref={composerWrap} className="pb-1" onFocus={...} onBlur={...}>`:
       - `onFocus`: clears `blurTimer`; if `!offline`, `setComposing(true)`.
       - `onBlur`: after `150ms`, if `!commentRef.current.trim()` AND focus is outside `composerWrap.current` AND not inside a portaled toolbar dialog (`[role="dialog"][aria-label="Attach"],[role="dialog"][aria-label="Web link"],[role="dialog"][aria-label="Reference a note"],[role="dialog"][aria-label="Reference a task"],[role="dialog"][aria-label="Text colour"]`), `setComposing(false)`. While text is typed, keep `commentActive` open until `Cancel` or `Post`.
     - Pass `toolbar={commentActive ? "always" : "focus"}` and `hideHeading` (no `submitAction`) to `<CompactRichEditor />`.
     - When `commentActive`, render directly below `<CompactRichEditor />`:
       ```tsx
       <div className="mt-1.5 flex items-center justify-end gap-2">
         <CancelButton onClick={cancelComment} />
         <SaveButton
           label={commentBusy ? "Posting…" : "Post"}
           ariaLabel="Post comment"
           disabled={!comment.trim() || offline || commentBusy}
           onClick={() => void post()}
         />
       </div>
       ```
     - `cancelComment()`: clears `blurTimer`, `setComment("")`, `setCommentError(null)`, `composer.current?.clear()`, `composer.current?.blur()`, `setComposing(false)`.
     - `post()`: on success, clears `comment`, calls `composer.current?.clear()`, calls `composer.current?.blur()`, and sets `setComposing(false)` so the box returns to the resting 1-line state. On failure, keeps `comment`, `commentError`, and `composing = true`.

### Playwright Tests & Screenshots (`mobile/tests/` & `mobile/screenshots/`)
- Update `mobile/tests/mobile-m2-feedback.spec.ts` (remove obsolete `resting-send` check at line 164; verify `Post comment` posts, clears, and collapses composer back to resting 1-line without needing an extra blur).
- Update `mobile/tests/mobile-m2-feedback2.spec.ts` (`round 2 · C) the comment composer`): verify resting 1-line full-width composer (`<= 52px`, no `resting-send`, no `Cancel`/`Post`), identical toolbar button order (`Undo`, `Redo`, `Bold`, `Italic`, `Strikethrough`, `Bullet list`, `Numbered list`, `Checklist`, `Text colour` + pinned right `Attach`, zero `Text style`), right-aligned `Cancel` & brass-tinted `Post` (`aria-label="Post comment"`), `Cancel` discards typed text and collapses back to resting with zero POST, and `Post` submits & collapses cleanly.
- Add Round 1 assertions in `mobile/tests/mobile-phase26.spec.ts`:
  - Comment body (`[data-testid="comment"] [data-testid="note-body"]`) and edit-comment editor (`[data-testid="comment"] [data-testid="compact-editor"]`) align flush left with `[data-testid="comment"]` (`Math.abs(child.x - li.x) <= 2`).
  - New-comment toolbar button `aria-label` list equals edit-comment toolbar button `aria-label` list identically (`toEqual`).
  - New-comment `Cancel` discards typed text, clears box, closes toolbar & action row, and sends zero POST.
- Capture 3 screenshots in `mobile/screenshots/` (390×844):
  - `phase26-r1-comment-edit-fullwidth.png`
  - `phase26-r1-comment-new-unified.png`
  - `phase26-r1-comment-resting.png`
- Restore any unrelated regenerated screenshots to `HEAD`. Run `npm run typecheck`, `npm run build`, and full `npx playwright test`.


---

## Feedback Round 2 — Compact Editing Font & Padding Parity

Per Jose's screenshots on 2026-12-31 (strictly `mobile/`, `mobile/tests/`, `mobile/screenshots/` — zero `backend/` or `desktop/` changes):

Match `CompactRichEditor` editing typography, checklist spacing, and box padding to saved `<NoteMarkdown compact />` (`14px / 21px`, `8px` checkbox-to-text gap, `8px 10px` scroll padding, compact `36px` embedded toolbar buttons) across Task Description editing, Edit comment, and New comment — leaving the full-page Note Editor (`embedded={false}`) untouched.

1. **`mobile/src/notes/CompactRichEditor.tsx`:**
   - Update `editorProps.attributes.class` from `"note-body compact-body"` to `"note-body note-body-compact compact-body"`.
2. **`mobile/src/index.css`:**
   - `.compact-editor .compact-scroll { padding: 8px 10px; }`
   - `.compact-editor .compact-body { font-size: 14px; line-height: 21px; min-height: 21px; user-select: text; -webkit-user-select: text; }`
   - `.compact-editor[data-size="comment"] .compact-body { min-height: 21px; }`
   - `.compact-editor[data-size="edit"] .compact-body { min-height: 60px; }`
   - `.compact-editor[data-size="description"] .compact-body { min-height: 84px; }`
   - `.compact-editor .compact-placeholder { left: 10px; top: 8px; font-size: 14px; line-height: 21px; }`
   - Compact TipTap `TaskItem` checklist alignment inside `.compact-editor` only (leave full-page Note Editor's `44×44px` checkbox label untouched):
     ```css
     .compact-editor .compact-body li[data-checked] > label {
       min-width: auto;
       min-height: auto;
       margin: -4px -2px -4px -6px;
       padding: 4px 2px 4px 6px;
     }
     .compact-editor .compact-body li[data-checked] input[type="checkbox"] {
       margin-top: 2px;
     }
     .compact-editor .compact-body li[data-checked] > div > p {
       margin: 0;
     }
     ```
3. **`mobile/src/notes/EditorToolbar.tsx`:**
   - Keep full-page Note Editor (`embedded={false}`) untouched at `h-11 min-w-11` (`44px`).
   - When `embedded={true}`: pass `compact={embedded}` into `TbButton` (`h-9 min-w-9 text-[14px]`, icons `size={18}`, divider `h-5`), and use compact `px-1 py-0.5` on the scrolling strip and right `Attach` wrapper.
4. **Playwright Tests & Screenshots (`mobile/tests/` & `mobile/screenshots/`):**
   - Update `mobile/tests/mobile-m2-feedback.spec.ts`:
     - Line 99: `expect(h).toBeGreaterThanOrEqual(72)`.
     - Line 101: `fontSize === "14px"`.
     - Lines 162–163: resting comment composer height `>= 36 && <= 46`.
   - Add Round 2 parity test in `mobile/tests/mobile-phase26.spec.ts`:
     - Verify saved vs. editing description `fontSize` (`14px`), `lineHeight` (`21px`), checkbox-to-text gap within `2px`, scroll padding `8px 10px`, and embedded toolbar button height `36px`.
     - Verify new-comment and edit-comment boxes also render at `14px` / `21px`.
   - Capture `phase26-r2-description-saved.png` and `phase26-r2-description-edit-compact.png` (`390×844`).
   - Restore unrelated regenerated screenshots to `HEAD`. Run `npm run typecheck`, `npm run build`, and full `npx playwright test`.
