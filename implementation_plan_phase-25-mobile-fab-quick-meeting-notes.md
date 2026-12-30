# Implementation Plan — `phase-25-mobile-fab-quick-meeting-notes`

**Task:** Google Keep–style brass FAB speed dial on the Mobile Companion PWA (`Quick note`, `New note`, `Meeting minutes`), per-space configurable default note folders (`Space.default_folders` + Desktop `SpacePreferences.tsx`), lazy-creating zero-menu Quick Notes, interactive Mobile `Listen` widgets (replacing the locked `"Edit on desktop"` card for `listen` blocks only) with a Wispr Flow–style floating recording pill, and topic-based automatic meeting titling on `POST /api/voice/transcribe`.

**Branch:** `phase-25-mobile-fab-quick-meeting-notes`

---

## Decisions Locked with Jose & Iris

1. **Speed dial on Mobile `NotesBrowser` brass FAB**:
   - Replaces single-action `+` FAB (`mobile/src/notes/NotesBrowser.tsx`) with a 3-option speed dial stacked vertically above the brass FAB, bottom-to-top (nearest thumb first):
     1. **Quick note** (bottom — nearest thumb)
     2. **New note** (middle — opens existing `NewNoteSheet`)
     3. **Meeting minutes** (top — opens new `MeetingSetupSheet`)
   - Styled as right-aligned `h-12` (`48px`) rounded-full dark pills (`bg-surface-raised border border-border-light shadow-2xl`) with a `40×40px` `bg-accent/15 text-accent` icon circle and `text-[15px] font-medium text-text-primary` label (`12px` gap, right-aligned at `right-4`). Solid brass fill stays reserved for the main `56×56px` FAB (`Plus` rotates `45°` over `150ms` respecting `prefers-reduced-motion`).
   - Scrim `bg-background/70` at `z-20`, pills & FAB at `z-30` (sticky search bar is `z-10`).
   - Accessibility & Back: FAB uses `aria-label={dialOpen ? "Close create menu" : "Create"}`, `aria-haspopup="menu"`, `aria-expanded={dialOpen}`; pill container `role="menu"`, pills `role="menuitem"`; focus moves to first menuitem on open and returns to FAB on close; Escape, scrim tap, and Android Back (`useLayerHistory`) close the dial first; close dial before opening any sheet or quick note; hide FAB/dial while search input is focused on short viewports so it never rides over the virtual keyboard.

2. **Default folders (per-space, strictly `space_id`-scoped)**:
   - Built-in defaults: `quick_notes: "Inbox"`, `meeting_notes: "Meetings"`.
   - Configurable per space in `Space.default_folders` JSON column and editable on Desktop in `SpacePreferences.tsx` (**Default Note Folders** section placed directly after **General**).
   - Folders are created lazily on disk on first note write (`file_layer.write_note` calls `path.parent.mkdir(parents=True, exist_ok=True)` inside `_recorded` for full `history` tracking).
   - `spaces.relocate()` keeps `Space.default_folders` in sync when a configured folder (or ancestor) is renamed or moved.

3. **Quick note (zero-menu instant draft canvas)**:
   - Tapping **Quick note** pushes a lazy draft `NoteScreen` immediately with zero API call yet: blank title (`placeholder="Untitled"`), cursor focused in body (`focusBody: true`).
   - Header shows a compact tappable mono folder pill (`<Folder /> Inbox` / `Top level`, `44px` tap height) before first save opening `FolderList` so the user can redirect before typing; `SavePill` shows muted `"Draft · not saved"` while empty (never `"Saved"`).
   - Lazy creation on first real edit (`transaction.docChanged`, title input, tag add, or attachment): serialized via a single create promise ref so rapid keystrokes never double-POST.
   - Whitespace-only body + blank title + no tags = empty → tapping Back discards silently with zero `POST /api/notes` request.
   - If non-empty and untitled on save: creates via `POST /api/notes` with `path: folder ? "${folder}/Quick note YYYY-MM-DD HH-mm" : "Quick note YYYY-MM-DD HH-mm"`, `content`, `tags` (if any), `unique: true`, and NO `frontmatter.title` (so `spaces.note_summary` automatically displays the first non-blank line in Tree & Recent, and typing a title later renames the file via `PUT /api/notes/file`).
   - Flush immediately on `visibilitychange: hidden`, `pagehide`, Back/unmount, Publish, or Co-Pilot launch if non-empty.

4. **Meeting minutes setup sheet + Mobile Listen widget + Wispr-style floating recording pill**:
   - **Scope**: Mobile PWA + shared backend + Desktop `SpacePreferences.tsx` Default Note Folders (Desktop note creation/sidebar unchanged; ```` ```listen ```` markdown format stays 100% Desktop-compatible).
   - **Layout**: Clean draft canvas with an idle/recording ```` ```listen ```` block at the top (no Meeting note boilerplate template).
   - **`MeetingSetupSheet.tsx`** (fits `390×520` keyboard-up via `Sheet` `visualViewport` anchoring):
     - Header: `Meeting minutes` / kind `LISTEN`.
     - Title input (`h-12`, `data-autofocus`, `aria-label="Meeting title"`, `placeholder="Meeting title (optional)"`, Enter submits).
     - Destination folder row (`h-12`, folder icon + mono path defaulting to `space.default_folders?.meeting_notes ?? "Meetings"` + chevron opening existing `FolderList`).
     - Sticky footer: inline error banner (`text-danger`), primary full-width brass CTA (`h-12`, mic icon) **Start Meeting & Listen**, and secondary text-style **Use defaults** button (`h-11`, `text-text-secondary`) with `text-xs font-mono text-text-muted` hint (`Saves to <defaultFolder> · auto-title from topic`) — enabled whenever title is empty, disabled (`opacity-45`) when a custom title has been typed.
     - **Mic-first creation safety**: On tap, check no active recording exists; acquire mic via `startClientAudioRecording("mic")` directly inside the tap gesture; if permission denied/unavailable, stay on sheet with inline error and create NO note; only once mic stream is live, call `POST /api/notes` with ```` ```listen\n{"id":"lw_<hex>","status":"idle","source":"mic"}\n```\n\n ```` and bind live recorder to `(widgetId, spaceId, note.path, autoTitle: !hasCustomTitle)`; if `POST /api/notes` fails (e.g. 409 custom title collision), immediately release mic stream (`cleanup()`) and show error.
   - **App-level `MobileVoiceContext` + `FloatingListenPill`**:
     - Mounted at `App.tsx` shell level so recording survives tab switches and browsing other notes.
     - Requests `navigator.wakeLock?.request("screen")` while recording (re-acquiring on `visibilitychange`, releasing on stop/cancel); handles track interruption gracefully; guards `beforeunload`.
     - `AnalyserNode` audio level read inside `requestAnimationFrame` DOM refs (NEVER React state per frame, never marks TipTap doc dirty).
     - `FloatingListenPill`: `h-12 rounded-full bg-surface-raised border border-border-strong shadow-2xl`, pulsing `#EF6461` (`bg-danger`) dot (static when paused, spinner when processing), live waveform bars, mono `MM:SS` timer (`role="timer"`, state transitions announced via `aria-live="polite"`), 44×44px Pause/Resume & Stop buttons, tap body jumps back to meeting note. Docked via CSS var `--dock-bottom` above `EditorToolbar` (editing) or `BottomNav` (browsing), left-aligned `max-w-[calc(100%-88px)]` on Notes browser so it never overlaps the `right-4` FAB; hidden when the meeting note's own inline `MobileListenWidget` is currently visible in the viewport (via `IntersectionObserver`).
   - **Interactive `MobileListenWidget` (Draft + Published)**:
     - Replaces locked `"Edit on desktop"` card for `listen` blocks only (the other 4 blocks `whiteboard`, `spreadsheet`, `pdf`, `illustration` stay locked in `DESKTOP_BLOCKS`).
     - Draft: supports Idle (`Start listening`), Recording/Paused (waveform, timer, Pause/Resume, Stop), Processing (spinner + stage), Completed (audio player via `apiUrl(audio_url)`, collapsible speaker-diarized transcript, tagged/untagged participant chips + **`SpeakerTagSheet`** bottom sheet with snippet playback + Space People picker + batched Save via `POST /api/voice/tag-participant` / `untag-participant`, and Co-Pilot chips **`Summarize`**, **`Action items`**, **`Decisions`** launching a fresh note-linked Co-Pilot conversation with prompt).
     - Published: read-only completed view (audio player, collapsible transcript, participant tagging, Co-Pilot action chips); if idle in Published view, shows muted `"No recording yet · tap Edit to record"`.
     - `DesktopBlockGuard` continues to prevent accidental Backspace/Delete removal of `listen` blocks while permitting programmatic updates marked with `tr.getMeta("listenUpdate") === true`.
   - **Auto-title on Stop (`auto_title=true`)**:
     - If user manually edited the meeting title before Stop, `MobileNoteEditor` calls `voice.markTitleEdited(widgetId)` so `auto_title=false` is sent and user edits are NEVER overwritten.
     - Right before uploading audio on Stop, `MobileVoiceContext` calls the registered `flushNote` callback so any notes typed during the meeting are saved on disk BEFORE `POST /api/voice/transcribe` reads the note.
     - On `POST /api/voice/transcribe` with `auto_title=True`: after transcribing and updating the ```` ```listen ```` block, if `full_text` has ≥ 3 words (≥ 15 chars), call best-effort `voice.generate_meeting_title(transcript)` (15s fast Gemini API via `litellm` if `COPILOT_GEMINI_API_KEY` set, else 20s `claude -p --model haiku --output-format text --no-session-persistence --tools ""` with prompt on **stdin** and `agent._claude_env()`, else `None`), atomically rename note via `_move_entry` (collision-safe suffix ` (YYYY-MM-DD)` / ` (YYYY-MM-DD 2)`), set `frontmatter["title"]`, and return updated `note_path` + `note_title` in `VoiceResult`.
     - Mobile receives `VoiceResult`, updates the live TipTap `listen` node in-place (`listenUpdate` + `skipAutoSave` so no redundant PUT clobbers the block), updates open `NoteScreen` path & title input seamlessly without losing concurrent body edits, and bumps NotesBrowser `version`.

---

## Backend Specification (Jibby — strictly `backend/` and `backend/tests/`)

1. **`backend/models.py`**:
   - Add `default_folders: Mapped[dict | None] = mapped_column(JSON, default=None)` on `Space` (auto-migrated via `database._add_missing_columns`).
2. **`backend/schemas.py`**:
   - Add `DEFAULT_QUICK_NOTE_FOLDER = "Inbox"`, `DEFAULT_MEETING_NOTES_FOLDER = "Meetings"`.
   - Add `SpaceDefaultFolders(BaseModel)` with `quick_notes: str = Field(default=DEFAULT_QUICK_NOTE_FOLDER, max_length=200)` and `meeting_notes: str = Field(default=DEFAULT_MEETING_NOTES_FOLDER, max_length=200)`.
     - Validator normalizes `\` → `/`, strips leading/trailing `/`, rejects `..`, `.`, any `.`-prefixed hidden segment, and illegal chars `[<>:"|?*\x00-\x1f]`; allows `""` for Top level (`content/`), maps `None` to the field's default.
   - Add `clean_default_folders(value: Any) -> SpaceDefaultFolders` (gracefully falls back to defaults if stored value is invalid/None).
   - Add `default_folders: SpaceDefaultFolders | None = None` to `SpaceUpdate` and `default_folders: SpaceDefaultFolders = Field(default_factory=SpaceDefaultFolders)` to `Space` (with `mode="before"` validator calling `clean_default_folders`).
   - Extend `NoteCreate`: add optional `content: str | None = Field(default=None, max_length=200_000)`, `tags: list[str] | None = None` (validated with `clean_tags`), `unique: bool = False`.
   - Extend `VoiceResult`: add optional `note_title: str | None = None`.
3. **`backend/spaces.py`**:
   - Add `"default_folders"` to the updatable keys in `update_space()`.
   - Add `_relocate_default_folders(db, space_id, old, new)` called inside `relocate()` right beside `_relocate_rules_note`, keeping `quick_notes` and `meeting_notes` updated when their folder (or ancestor) is renamed or moved.
4. **`backend/voice.py`**:
   - Add `generate_meeting_title(transcript: str, settings: Settings | None = None) -> str | None`:
     - Returns `None` if cleaned transcript has `< 15` chars or `< 3` words.
     - Truncates transcript excerpt to first 4,000 chars.
     - Prompt asks for a concise 3–7 word meeting title describing the main topic, plain text only, no quotes, no trailing punctuation, no markdown.
     - Best-effort LLM call (NEVER raises out of function; catches exceptions and logs warning):
       1. If `settings.gemini_api_key` is set: call `litellm.completion` with fastest active Gemini API model (prefer model id containing `hydrogen` or `flash` from `model_catalog.active_gemini_api_models(agent.GEMINI_API_MODELS, settings)`, else first active value), `api_key=settings.gemini_api_key.get_secret_value()`, `max_tokens=40`, `temperature=0.2`, `timeout=15`. Never log API key!
       2. Else if `shutil.which("claude")`: run `subprocess.run([claude_bin, "-p", "--model", "haiku", "--output-format", "text", "--no-session-persistence", "--tools", ""], input=prompt, capture_output=True, text=True, encoding="utf-8", errors="replace", env=agent._claude_env(), timeout=20)` (prompt on stdin for Windows `.cmd` safety).
       3. Else return `None`.
     - Sanitize reply: first non-empty line, strip surrounding quotes/backticks/leading `#*:- `, collapse whitespace, strip trailing punctuation (`.` `,` `;` `:`), cap at 80 chars, return `None` if empty or `< 3` chars.
5. **`backend/main.py`**:
   - In `create_note` (`POST /api/notes`):
     - If `request.unique` is `True` and `resolved.exists()`: find unique sibling stem `f"{stem}_{n}"` (`n = 2, 3, ...`) before computing `rel` (keeping 409 behavior unchanged when `unique=False`).
     - When neither `request.type == "whiteboard"` nor `request.template` is set and `request.content is not None`: use `content = request.content`.
     - If `request.tags`: merge cleaned tags into `frontmatter["tags"]` without duplicates (before/alongside project tag merge).
     - **Critical invariant**: Do NOT add `"title"` to `frontmatter` on `POST /api/notes` when no template puts it there — `backend/tests/test_spaces.py::test_create_whiteboard_note` asserts exact `frontmatter == {"type": "whiteboard", "created": "2026-10-09", "state": "draft"}`.
   - In `transcribe_upload` (`POST /api/voice/transcribe`):
     - Add `auto_title: bool = Form(False)`.
     - When `widget_id and note_path` and `written is not None`:
       - `final_path = note_path`, `final_title: str | None = None`.
       - If `auto_title`: call `generated = await anyio.to_thread.run_sync(voice.generate_meeting_title, result.get("dialogue") or result.get("full_text") or "")`.
       - If `generated`:
         - Compute safe filename stem via `sanitize_note_filename(generated)`.
         - Find collision-free sibling path in `final_path`'s folder: try `f"{stem}.md"`, then `f"{stem} ({_today().isoformat()}).md"`, then `f"{stem} ({_today().isoformat()} {n}).md"`.
         - If target differs case-insensitively from `final_path`: move via `_move_entry(db, space_id, root, ContentEntry(kind=ContentKind.NOTE, path=final_path), target)` so `history`, `Task.note_path`, and `chat_history.json` `linkedNotes` all follow. Set `final_path` to the moved path.
         - Read the note at `final_path`, set `frontmatter["title"] = generated`, write via `file_layer.write_note(..., source=VOICE_SOURCE)`.
         - Set `final_title = generated`.
       - Return `VoiceResult` with `note_path=final_path`, `note_title=final_title`.
6. **`backend/tests/`**:
   - In `backend/tests/test_spaces.py`: default `default_folders` on spaces, `PUT /api/spaces/{id}` updating `default_folders` + history snapshot + validation errors (`..`, hidden `.foo`, illegal chars) + `""` Top level allowed, `spaces.relocate()` updating `default_folders` on folder rename/move, `POST /api/notes` with `content`, `tags`, `unique=True` suffixing vs `unique=False` 409, and lazy parent directory creation (`Meetings/foo.md`).
   - In `backend/tests/test_voice.py`: `generate_meeting_title` (short/empty transcript returns `None`, sanitization, mocked Gemini API path, mocked Claude CLI fallback passing prompt on stdin, error resilience returning `None`), `POST /api/voice/transcribe` with `auto_title=True` renaming the note + updating `frontmatter["title"]` + updating task/chat links + handling filename collision + gracefully keeping original path when `generate_meeting_title` returns `None`, and `auto_title=False` leaving path/title untouched.

---

## Frontend UI Specification (Iris — strictly `desktop/`, `mobile/`, tests & screenshots)

### A. Desktop (`desktop/`) — Space Preferences Default Note Folders
- **`desktop/src/lib/space.tsx`**:
  - Add `SpaceDefaultFolders = { quick_notes: string; meeting_notes: string }`.
  - Add `default_folders?: SpaceDefaultFolders` to `Space` and `SpaceUpdate`.
- **`desktop/src/pages/SpacePreferences.tsx`**:
  - Add `DefaultFoldersEditor` section (`<section id="default-folders" className="panel flex flex-col gap-3" aria-label="Default note folders">`) placed directly after **General** (before `StatusFlowEditor`).
  - Fetches `GET /api/tree?space_id=${space.id}` to list all folders in the space's content tree.
  - Two rows: **Quick notes folder** (default `Inbox`) and **Meeting minutes folder** (default `Meetings`), each with:
    - `<select>` offering `Top level (content/)`, default (`Inbox` / `Meetings`), every flattened existing folder in the space tree (`font-mono text-[13px]`), and `Custom folder…` (revealing a clean mono text input when chosen).
    - Inline `"Reset"` button when value differs from default.
    - Subtle inline notice when the chosen non-empty folder doesn't currently exist in the tree (`"Will be created automatically on first note."`).
  - Uses existing `useSaver` + primary `Save` button calling `updateSpace(space.id, { default_folders: { quick_notes, meeting_notes } })`.
- **`desktop/tests/space-preferences-default-folders.spec.ts`**:
  - Verify **Default Note Folders** renders after General, persists selections via `PUT /api/spaces/{id}`, supports custom folder + Reset, and saves screenshot `desktop/screenshots/space-preferences-default-folders.png`.

### B. Mobile PWA (`mobile/`)
- **`mobile/src/lib/types.ts`**:
  - Add `SpaceDefaultFolders = { quick_notes: string; meeting_notes: string }` and `default_folders?: SpaceDefaultFolders` to `Space`.
- **`mobile/src/components/icons.tsx`**:
  - Add crisp 24×24 stroke icons matching existing style: `Mic`, `Pause`, `Play`, `Bolt`, `Users`.
- **`mobile/src/lib/clientAudio.ts`** (new, modeled on `desktop/src/lib/clientAudio.ts`, mic-only):
  - `clientAudioUnavailable()`, `startClientAudioRecording({ onEnded, onMuteChange })` using `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })`, `MediaRecorder` (`audio/webm;codecs=opus` → `audio/webm` → `audio/ogg` → `audio/mp4`), plus Web Audio `AudioContext` + `AnalyserNode` exposing `getLevel(): number` (`0..1`, zero React state) and safe cleanup.
- **`mobile/src/lib/voiceContext.tsx`** (new, mounted at `App.tsx` shell level):
  - Manages the single active recording session (`status`, `elapsed`, `busy`, `results`, `stopErrors`, `wakeLockActive`, `interrupted`, `inlineVisible` via `setInlineVisible(widgetId, visible)`, `getLevel()`).
  - Supports **mic-first flow**: `acquireMic()` returns a `ClientRecorder` inside the user's click handler, then `attachSession({ recorder, widgetId, spaceId, notePath, autoTitle })` starts tracking it (or `start({ widgetId, spaceId, notePath, autoTitle })` for starting from an idle inline widget).
  - Manages `navigator.wakeLock?.request("screen")` (re-acquiring on `visibilitychange`, releasing on stop/cancel).
  - `registerNoteFlush(widgetId, fn)` so Stop flushes unsaved draft body edits BEFORE uploading audio to `POST /api/voice/transcribe` (sending `file`, `space_id`, `note_path`, `widget_id`, `source="mic"`, `auto_title="true"|"false"`).
  - `markTitleEdited(widgetId)` flips `autoTitle = false` so user-typed titles are never overwritten.
  - `onResult` listener / `results[widgetId]` delivery so `App.tsx` updates `NotesBrowser` version and open `NoteScreen` path & title when auto-titling renames the note.
  - `beforeunload` warning while recording or uploading/transcribing.
  - Strict invariant: zero `/api/local-files/*` calls, zero Google Fonts CDN URLs.
- **`mobile/src/notes/NotesBrowser.tsx`** (Brass FAB Speed Dial):
  - Replace the single-action brass `+` button with the Google Keep–style 3-option speed dial:
    - Closed FAB: `56×56px` `rounded-2xl bg-accent text-text-onAccent`, `aria-label={dialOpen ? "Close create menu" : "Create"}`, `aria-haspopup="menu"`, `aria-expanded={dialOpen}`, `Plus` icon rotating `45°` over `150ms` when open.
    - Scrim `bg-background/70` (`z-20`) closing dial on tap; Android Back (`useLayerHistory(dialOpen, closeDial)`) and Escape close dial first.
    - Right-aligned `role="menu"` vertical stack (`z-30`, `gap-3`, right-aligned to `right-4`) above FAB, bottom-to-top:
      1. **Quick note** (`Bolt` icon in 40px `bg-accent/15 text-accent` circle) → closes dial, calls `onQuickNote(space?.default_folders?.quick_notes ?? "Inbox")`
      2. **New note** (`NotePlus` icon) → closes dial, opens existing `NewNoteSheet`
      3. **Meeting minutes** (`Mic` icon) → closes dial, opens `MeetingSetupSheet`
    - Staggered entrance animation (respecting `prefers-reduced-motion`). Hide FAB/dial when search box is focused on short viewports so it never rides over the virtual keyboard.
    - Move focus to first menuitem on open and return focus to FAB on close.
- **`mobile/src/notes/MeetingSetupSheet.tsx`** (new):
  - Uses existing `Sheet` (keyboard-safe `visualViewport` anchoring at `390×520`).
  - Header: `Meeting minutes` / kind `LISTEN`.
  - Title input (`h-12`, `data-autofocus`, `aria-label="Meeting title"`, `placeholder="Meeting title (optional)"`, Enter starts).
  - Folder row (`h-12`, defaults to `space?.default_folders?.meeting_notes ?? "Meetings"`, opens `FolderList` sub-picker).
  - Sticky footer: inline error (`role="alert"` `text-danger`), full-width brass **`Start Meeting & Listen`** (`h-12`, mic icon), secondary text-style **`Use defaults`** (`h-11`, `text-text-secondary`, disabled `opacity-45` if a custom title has been typed) + mono hint `Saves to <defaultFolder || "Top level"> · auto-title from topic`.
  - Mic-first flow: refuses if `voice.busy`, calls `voice.acquireMic()`, creates note via `POST /api/notes` with ```` ```listen\n{"id":"lw_<hex>","status":"idle","source":"mic"}\n```\n\n ```` (`unique: true` when untitled/defaults; `unique: false` when custom title so 409 shows collision error and cleans up mic), attaches session to `voice`, and opens the note in Draft mode (`focusBody: true`).
- **`mobile/src/notes/NoteScreen.tsx` & `mobile/src/notes/MobileNoteEditor.tsx`** (Quick Note lazy-create + auto-title sync):
  - Extend `NoteEntry`: optional `quickFolder?: string` (when `path === ""`, this is an unsaved lazy Quick Note).
  - In `NoteScreen`: when `entry.path === ""` (`isQuickNew`), mount `MobileNoteEditor` immediately without fetching `GET /api/notes/file`, using a synthetic empty draft `NoteFile`.
  - Header when `isQuickNew && !createdPath`: show compact tappable mono folder button (`<Folder size={13} /> {folder || "Top level"}`, `44px` tap target) opening `FolderList` sheet, plus `SavePill` showing `"Draft · not saved"` (`saveState === "empty"`).
  - In `MobileNoteEditor`:
    - Add `"empty"` to `SaveState` (`SAVE_LABEL.empty = "Draft · not saved"`).
    - Serialize lazy creation in `ensureCreated()`: if `pathRef.current === ""`, check non-empty (`title.trim() || content.trim() || tags.length > 0`); if empty, do nothing (returns `null`); if non-empty, `POST /api/notes` with `path: folder ? "${folder}/${stem}" : stem` (where `stem = fileStem(title) || "Quick note YYYY-MM-DD HH-mm"`), `content`, `tags`, `unique: true`, and ONLY pass `title` if user actually typed one! Set `pathRef.current = res.path`, call `onPath(res.path)`, clear `isQuickNew`.
    - Guard lazy-create strictly behind `transaction.docChanged` (or title/tag edit).
    - On unmount / Back: if still empty, discard silently with zero `POST /api/notes`; if non-empty, flush creation immediately.
    - On `Publish` or `Ask Co-Pilot` while `isQuickNew`: flush/ensureCreated first (if completely empty on Publish, toast `"Write something before publishing"` and stay).
    - When `MobileVoiceContext` delivers an auto-titled `VoiceResult` (`note_path` changed / `note_title` set) for a widget inside this note: update `pathRef.current`, call `onPath(result.note_path)`, update `titleText` + `latest.current.title = result.note_title` (keeping `dirty.current.title = false`), and update the TipTap `listen` node cleanly with `tr.setMeta("listenUpdate", true).setMeta("skipAutoSave", true)`.
    - When user types in the Title textarea while a recording is active in this note: call `voice.markTitleEdited(activeWidgetId)`.
- **`mobile/src/lib/desktopBlocks.ts`, `mobile/src/notes/mobileNoteFormatting.ts`, `mobile/src/notes/NoteMarkdown.tsx`, `mobile/src/notes/MobileListenWidget.tsx`, `mobile/src/notes/SpeakerTagSheet.tsx`, `mobile/src/notes/FloatingListenPill.tsx`**:
  - Remove `"listen"` from `DESKTOP_BLOCKS` (4 locked blocks remain: `whiteboard`, `spreadsheet`, `pdf`, `illustration`).
  - Create `MobileListenBlock` TipTap Node (byte-identical ```` ```listen\n<json>\n``` ```` markdown tokenizer/renderer, `ReactNodeViewRenderer(MobileListenNodeView)`).
  - Update `DesktopBlockGuard` to protect BOTH the 4 `DESKTOP_BLOCKS` (immutable payload + no deletion) AND `listen` nodes (no deletion, mutations allowed ONLY when `tr.getMeta("listenUpdate") === true`).
  - Build `MobileListenWidget.tsx` (used in both TipTap Draft NodeView and `NoteMarkdown` Published viewer):
    - Reports viewport visibility via `IntersectionObserver` to `MobileVoiceContext` so `FloatingListenPill` hides when this recording's inline widget is visible on screen.
    - Idle (Draft: `Start listening` button; Published: muted `"No recording yet · tap Edit to record"`), Recording/Paused (`rAF` waveform + mono timer + Pause/Resume + Stop + wake lock caption if unsupported), Processing (spinner + stage), Completed (`<audio controls preload="metadata" src={apiUrl(data.audio_url)} />`, collapsible transcript turns, participant chips + **`Tag speakers`** opening `SpeakerTagSheet`, and horizontally scrollable Co-Pilot chips **`Summarize`**, **`Action items`**, **`Decisions`** calling `onPromptChat(notePath, prompt)`).
  - Build `SpeakerTagSheet.tsx`: bottom `Sheet`, `52px` speaker rows, play button per speaker snippet (`apiUrl(snippet_url)`), name input with Space People quick-pick suggestions, untag toggle, batched **Save** calling `POST /api/voice/tag-participant` / `untag-participant` and updating the block in-place.
  - Build `FloatingListenPill.tsx` mounted in `App.tsx`: docked cleanly above `EditorToolbar` or `BottomNav` via `--dock-bottom`, never overlaps FAB (`max-w-[calc(100%-88px)]` left-aligned on NotesBrowser), live `rAF` waveform, pulsing `#EF6461` dot, mono timer, 44px Pause/Resume & Stop buttons, tap body navigates back to the meeting note.
- **`mobile/src/App.tsx` & `mobile/src/chat/CopilotTab.tsx`**:
  - Wrap app in `<MobileVoiceProvider>`.
  - Mount `<FloatingListenPill />` inside the `visualViewport`-sized shell.
  - Extend `ChatCommand`: `{ kind: "new"; notePath: string; prompt?: string } & { n: number }` so tapping `Summarize` / `Action items` / `Decisions` from `MobileListenWidget` opens Co-Pilot, creates a note-linked thread, and immediately sends that prompt (respecting `access_mode`).
  - When a voice recording finishes and auto-titles while its note is on `stack`, update that `stack` entry's `path` and bump `version`.
- **Playwright tests & screenshots**:
  - Update `mobile/tests/fixtures.ts` (`Space.default_folders`, `POST /api/notes` `content`/`tags`/`unique`, `POST /api/voice/transcribe` with `auto_title` rename, `POST /api/voice/tag-participant`, `POST /api/voice/untag-participant`).
  - Update `mobile/tests/mobile-notes.spec.ts` (update the 2 New Note tests to open the FAB speed dial first; update locked desktop-card count from `5` to `4` + verify `listen` widget renders interactively and still round-trips byte-for-byte in `FENCES` and resists Backspace/Delete).
  - Add `mobile/tests/mobile-fab-meeting.spec.ts` covering speed dial, Quick note lazy-create/empty-discard/redirect, MeetingSetupSheet at `390×844` and `390×520`, mic denial safety, Use defaults, FloatingListenPill + Pause/Resume/Stop + flush + auto-title + manual title override, SpeakerTagSheet, and Co-Pilot action chips.
  - Capture screenshots in `mobile/screenshots/`:
    - `fab-01-speed-dial.png`
    - `fab-02-quick-note-empty.png`
    - `fab-03-meeting-setup.png`
    - `fab-04-meeting-setup-keyboard.png`
    - `fab-05-meeting-recording-widget.png`
    - `fab-06-floating-listen-pill.png`
    - `fab-07-listen-completed.png`
    - `fab-08-speaker-tag-sheet.png`
  - Capture Desktop screenshot: `desktop/screenshots/space-preferences-default-folders.png`.

---

## Manual Verification Steps for Jose

1. **Desktop — Configure Default Note Folders:** Open [https://designer.tailf76a98.ts.net/space-preferences](https://designer.tailf76a98.ts.net/space-preferences) (or [http://localhost:5173/space-preferences](http://localhost:5173/space-preferences)). Confirm **Default Note Folders** appears directly below **General** showing `Quick notes folder` (`Inbox`) and `Meeting minutes folder` (`Meetings`). Change one temporarily, click **Save**, reload to verify persistence, then click **Reset** and **Save** back to defaults (or pick your preferred folders).
2. **Mobile — Brass FAB Speed Dial:** Open [https://designer.tailf76a98.ts.net/m/](https://designer.tailf76a98.ts.net/m/) (or [http://localhost:5173/m/](http://localhost:5173/m/)) on your phone. Tap the brass `+` button. Verify it rotates to `×` over a dark scrim and reveals 3 pill rows bottom-to-top: **Quick note**, **New note**, **Meeting minutes**. Verify Android Back / scrim tap closes the menu cleanly, and **New note** still opens the existing `NewNoteSheet`.
3. **Mobile — Quick Note (Discard + Lazy Save):** Tap `+` → **Quick note**. Confirm it drops straight into a blank draft canvas with the cursor in the body, `"Draft · not saved"`, and the tappable folder pill (`Inbox`). Tap Back without typing — confirm no note is created. Tap `+` → **Quick note** again, type a sentence (and optionally tap the folder pill before typing to change destination), wait ~2s or tap Back — confirm the note saves automatically in your configured Quick notes folder using its first line as display title.
4. **Mobile — Meeting Minutes ("Use defaults" + Real Mic + Wake Lock + Top-Left Glowing Logo + Collapsed Bar):** Tap `+` → **Meeting minutes**. Check that compact **Start Meeting & Listen** and **Use defaults** are both visible even when the keyboard is up. Tap **Use defaults**, allow microphone permission, speak 10–15 seconds discussing a concrete topic (e.g., hull framing or stability review), and type a bullet note while recording. Verify the screen stays awake (Wake Lock), the top-left Ashlar logo glows brass, and the inline `Listen` bar starts collapsed as a horizontal line with a glowing brass dot in the center. Tap the horizontal line (or the glowing logo on the meeting note itself) to expand the compact waveform, timer, Pause/Resume, Stop, and Collapse buttons. Navigate to the Notes list or Tasks tab — verify there is NO bottom floating pill and ONLY the glowing top-left Ashlar logo indicates recording, and tapping it returns to the meeting note.
5. **Mobile — Stop, Auto-Title, Speaker Tagging, Co-Pilot Summary & Desktop Round-Trip:** Tap **Stop**. Wait for Whisper transcription and topic auto-titling to finish. Confirm the note renames cleanly to a topic title, the typed bullet note is preserved, the audio player plays back, the collapsible transcript renders, **Tag speakers** opens the speaker sheet with snippet playback, and tapping **Summarize** opens Co-Pilot with the note linked. Open that same meeting note on Desktop to confirm the ```` ```listen ```` block renders identically with playback, transcript, and speaker chips.
6. **Manual Title Protection:** Start another meeting note, type a custom title (confirm **Use defaults** disables), speak briefly, and tap **Stop** — verify your custom title is NOT overwritten.


---

## Feedback Round 1 — Top-Left Glowing Logo, Collapsed Horizontal Listen Bar & Compact Controls

Per Jose's review on 2026-12-29 (strictly `mobile/` UI-only — zero `backend/` or `desktop/` changes):

1. **Remove `FloatingListenPill` completely:** delete `mobile/src/notes/FloatingListenPill.tsx`, remove its import/JSX from `App.tsx`, and remove unused `inlineVisible`/`setInlineVisible` from `voiceContext.tsx` and `MobileListenWidget.tsx`. Add `revealNonce` + `requestReveal()` to `voiceContext.tsx` so tapping the glowing logo on the meeting note itself scrolls to and expands the Listen bar.
2. **Top-left glowing Ashlar logo (sole global recording indicator):**
   - Add subtle `brass-glow` animation in `mobile/tailwind.config.js` (`#F2B544`, respecting `prefers-reduced-motion`).
   - Add a reusable `RecordingLogo` helper (`mobile/src/components/Shell.tsx`): wraps `<AshlarMark />` with a pulsing brass halo while `recording`, steady softer brass halo when `paused`/`processing`, subtle danger halo when `failed`, explicit `aria-label`, and `sr-only` `role="status"` `aria-live="polite"` state announcer.
   - `TopBar`: unchanged when `voice.status === "idle"`; when active, swaps the static mark for the tappable glowing logo (`data-testid="recording-logo"`, `h-9 w-9`, `size={26}`) calling `onOpenRecording(voice.session.notePath)`.
   - `NoteScreen`: unchanged when `voice.status === "idle"`; when active, displays compact glowing logo (`data-testid="note-recording-logo"`, `h-8 w-8`, `size={22}`) beside the Back chevron — on another note it jumps back to the meeting note; on the meeting note itself it calls `voice.requestReveal()`.
3. **Collapsed horizontal line Listen bar (default while recording) & compact controls:**
   - Default `expanded = false` during `recording`/`paused`/`processing` (auto-expands on `failed` or when `voice.revealNonce` increments).
   - Collapsed state (`data-testid="listen-collapsed"`, `aria-expanded="false"`, `h-9 w-full`): thin horizontal hairline (`bg-border-light`) on left and right with a glowing brass dot in the center (`recording`: pulsing `bg-accent` + ping halo + glow; `paused`: steady dimmed brass dot; `processing`: compact `14px` brass spinner).
   - Expanded state: single compact row (`px-2.5 py-2`): glowing brass dot, compact mono timer (`text-xs`, `w-[40px]`), compact `rAF` waveform (`h-6`, 16 thin `2px` brass bars), compact `h-8 w-8` Pause/Resume, Stop (`bg-danger`), and Collapse buttons. Wake-lock/interrupted note shown only while expanded.
   - Compact sizing across `MobileListenWidget.tsx` (idle `Start listening` `h-9 px-3.5 text-sm`, Co-Pilot chips `h-8 px-2.5 text-xs gap-1` so all 3 fit on one row at `390px`, `Tag speakers` `h-8 px-2 text-xs`, `Transcript` `h-9 text-sm`, `<audio>` `h-9`, failed actions `h-8 px-3 text-xs`), `MeetingSetupSheet.tsx` (`Start Meeting & Listen` `h-10 text-sm`, `Use defaults` `h-9 text-sm`), `SpeakerTagSheet.tsx` (play `h-8 w-8`, `Untag` `h-8 px-2 text-xs`, `Save` `h-10 text-sm`), and `NotesBrowser.tsx` speed-dial pills (`h-10`, `h-7 w-7` icon circle, `text-sm`, main FAB `h-12 w-12`).
4. **Tests & Screenshots:** Update `mobile/tests/mobile-fab-meeting.spec.ts` to assert no `listen-pill`, verify `recording-logo` / `note-recording-logo`, collapsed-by-default `listen-collapsed` + expand/collapse cycle, and compact button sizes. Capture `fab-01-speed-dial.png`, `fab-03-meeting-setup.png`, `fab-04-meeting-setup-keyboard.png`, `fab-05a-meeting-recording-collapsed.png` (new), `fab-05-meeting-recording-widget.png`, `fab-06-recording-top-logo.png` (replaces deleted `fab-06-floating-listen-pill.png`), `fab-07-listen-completed.png`, `fab-08-speaker-tag-sheet.png`, and `11a-editor-desktop-cards.png` (if visually changed).

---

## Feedback Round 2 (Discreet recording bar, top-bar meeting icon, selectable transcript)

Per Jose's review on 2026-12-29 (strictly `mobile/` UI-only — zero `backend/` or `desktop/` changes):

### Item A — Discreet recording indicator (`mobile/src/notes/MobileListenWidget.tsx`)
- While `mine && (voice.status === "recording" || voice.status === "paused" || voice.status === "processing")`:
  - **Collapsed (default while recording/paused, and during processing):** Render **ONLY** a bare borderless, backgroundless wrapper `<div ref={root} className="my-2" data-testid="listen-widget" data-state={active} contentEditable={false}>` containing `<CollapsedBar status={active} onExpand={() => setExpanded(true)} />` (plus the `sr-only` status paragraph during processing).
    - **Zero** outer border, **zero** card background (`bg-transparent`), **zero** `"LISTEN"` text, **zero** `"PAUSED"` text, **zero** `<Mic />` icon. Only the thin horizontal hairline (`h-px flex-1 bg-border-light`) with the glowing brass dot (`BrassDot`) centered (or subtle brass `<Spinner size={14} />` while transcribing).
    - Update `CollapsedBar`'s `aria-label` so it doesn't say `"Listen bar"` (`"Meeting in progress. Show controls"`, `"Meeting paused. Show controls"`, `"Transcribing meeting"`).
  - **Expanded (`expanded && active !== "processing"`):** Render a compact, borderless subtle surface `<div ref={root} className="my-2 rounded-xl bg-surface-raised" data-testid="listen-widget" data-state={active} contentEditable={false}>` containing ONLY `<RecordingControls onCollapse={() => setExpanded(false)} />` and the small muted wake-lock / interrupted note underneath — **no** `"LISTEN"` header, **no** `"PAUSED"` badge, **no** `<Mic />` icon, **no** card border.
- While `mine && voice.status === "failed"`: render the `role="alert"` retry/discard card directly inside `<div ref={root} className="my-3" data-testid="listen-widget" data-state="failed" contentEditable={false}>` without a `"LISTEN"` header or `<Mic />` icon.
- While `completed` (finished recording, both Draft and Published): keep the structured card (`my-3 rounded-xl border border-border-light bg-surface-raised p-3`) with a quiet meeting header (`<Users size={15} />` + `MEETING` + optional `mmss(view.duration)` — no mic icon), audio player, participants + Tag speakers, expandable selectable transcript, and compact single-row Co-Pilot prompt chips.
- While `idle` / `published`-empty: keep the card with `Start listening` (Draft) or `"No recording yet · tap Edit to record"` (Published).
- Apply `contentEditable={published ? undefined : false}` on the outer `[data-testid="listen-widget"]` div so Published mode doesn't carry an unnecessary `contentEditable="false"` attribute.

### Item B — Replace glowing logo with top-bar meeting-in-progress icon (`mobile/src/components/Shell.tsx`, `mobile/src/notes/NoteScreen.tsx`, `mobile/tailwind.config.js`, `mobile/src/index.css`, `mobile/src/App.tsx`)
- **Remove glowing logo completely:**
  - In `mobile/src/components/Shell.tsx`: delete `RecordingLogo` and `TopLogo`; restore plain static `<AshlarMark size={28} />` inside `TopBar` (`data-testid="connection-status"`).
  - In `mobile/src/notes/NoteScreen.tsx`: delete `NoteRecordingLogo` and its import of `RecordingLogo` from `Shell.tsx`; remove it from beside the Back button.
  - In `mobile/tailwind.config.js` and `mobile/src/index.css`: remove the now-unused `brass-glow` keyframe, `animate-brass-glow` utility, and its `@media (prefers-reduced-motion)` rule.
- **Add compact non-microphone meeting-in-progress icon button (`MeetingIndicator` in `Shell.tsx`):**
  - Export `MeetingIndicator({ status, label, onClick, testId })` from `mobile/src/components/Shell.tsx`.
  - Uses existing `<Users size={19} />` from `mobile/src/components/icons.tsx` (two-people meeting icon — **NOT** a microphone) plus a tiny `6px` status dot at the top-right corner (`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full`):
    - `recording`: icon `text-accent`, dot `bg-accent animate-pulse2 shadow-[0_0_6px_1px_rgba(242,181,68,0.7)]`
    - `paused` / `processing`: icon `text-accent/70`, dot `bg-accent/70`
    - `failed`: icon `text-danger`, dot `bg-danger`
  - Compact `relative flex h-9 w-9 flex-none items-center justify-center rounded-xl active:bg-surface-active`, `data-testid={testId}`, `data-state={status}`, `aria-label={label}`, and `<span className="sr-only" role="status" aria-live="polite">{statusText}</span>`.
- **Placement:**
  - **`NoteScreen.tsx` header:** Place `<NoteMeetingIndicator notePath={entry.path} onOpenRecording={onOpenRecording} />` (`testId="note-meeting-indicator"`) **directly to the left of the assistant chat symbol** (`[data-testid="note-open-copilot"]`, `<Chat size={20} />`) — and before `Publish`/`Edit` even when `quick === true`.
    - Tap behavior: if `voice.session.notePath === notePath`, call `voice.requestReveal()` (scrolls to and expands the discreet horizontal line); otherwise call `onOpenRecording(voice.session.notePath)` to return to the meeting note.
  - **`Shell.tsx` `TopBar`:** Place `<MeetingIndicator testId="meeting-indicator" ... />` cleanly at the right end of `TopBar` (to the right of the Space switcher) whenever `voice.status !== "idle" && voice.session`. Tap calls `onOpenRecording?.(voice.session.notePath)` to jump back to the meeting note from Notes Browser, Tasks, or Co-Pilot.
  - Update the doc comment on `showNote` in `mobile/src/App.tsx` (no longer "The glowing logo's tap").

### Item C — Fix transcript text selection in Draft and Published views (`mobile/src/notes/mobileNoteFormatting.ts`, `mobile/src/notes/MobileListenWidget.tsx`, `mobile/src/index.css`)
- **Root causes:**
  1. `ListenBlock` used `ReactNodeViewRenderer(MobileListenNodeView)` without `stopEvent: () => true`, so TipTap's default `NodeView.stopEvent` passed `mousedown`, `copy`, `cut`, and `paste` to ProseMirror.
  2. TipTap v3's `NodeView.ignoreMutation` (`@tiptap/core/dist/index.js:8000`) short-circuits `if (!this.contentDOM) return mutation.type !== "selection";` BEFORE checking `options.ignoreMutation`, so ProseMirror's `DOMObserver.ignoreSelectionChange` receives `false` for `type: "selection"` and re-syncs/wipes native DOM selection inside the widget.
  3. `ListenBlock` inherited `selectable: true` from `desktopBlock(...)`.
  4. `[data-testid="transcript"]` lacked explicit `user-select: text; -webkit-user-select: text; -webkit-touch-callout: default; cursor: text;` and `tabIndex={-1}`.
- **Fixes:**
  1. In `mobile/src/notes/mobileNoteFormatting.ts`, update `ListenBlock`:
     ```ts
     export const ListenBlock = desktopBlock("listen", '{"id":"","status":"idle"}').extend({
       selectable: false,
       addNodeView() {
         const render = ReactNodeViewRenderer(MobileListenNodeView, { stopEvent: () => true });
         return (props) => {
           const view = render(props);
           view.ignoreMutation = () => true;
           return view;
         };
       },
     });
     ```
     (Leave the 4 locked `DesktopBlocks` untouched.)
  2. In `mobile/src/notes/MobileListenWidget.tsx`, add `className="listen-transcript !m-0 !list-none space-y-3 !p-0 border-t border-border !pt-3 select-text cursor-text focus:outline-none"` and `tabIndex={-1}` on `<ol data-testid="transcript">`.
  3. In `mobile/src/index.css`, add:
     ```css
     .listen-transcript,
     .listen-transcript * {
       user-select: text;
       -webkit-user-select: text;
       -webkit-touch-callout: default;
       cursor: text;
     }
     ```
  4. In `mobile/src/notes/MobileListenWidget.tsx`, add `onMouseDown` (`keepCaret`) on the widget root calling `e.preventDefault()` only when `(e.target as Element).closest("button")`, so tapping a widget button (e.g., Pause/Resume) does not pull the ProseMirror caret away and break first-tap typing below it.

### Playwright tests & screenshots (`mobile/tests/mobile-fab-meeting.spec.ts`)
- Collapsed active `listen-widget` has zero border (`borderTopWidth === "0px"`), transparent background (`rgba(0, 0, 0, 0)`), no `"LISTEN"` or `"PAUSED"` text, and zero microphone `<svg>` inside (only the hairline + glowing brass dot).
- Expanded active `listen-widget` has zero border and no `"LISTEN"` or `"PAUSED"` text, keeping compact 32px controls and 24px waveform.
- `recording-logo` and `note-recording-logo` never exist; `note-meeting-indicator` is visible in `NoteScreen` strictly to the left of `note-open-copilot` (`meetingBox.x + meetingBox.width <= chatBox.x + 2`), and `meeting-indicator` appears in `TopBar` across Notes/Tasks/Co-Pilot while active and disappears when stopped.
- Real pointer drag-selection assertions for `[data-testid="transcript"]` in BOTH Draft mode (after focusing `.ProseMirror` first) and Published mode (`Minutes/Done.md`): drag with `page.mouse` across a turn paragraph, wait 150ms for any ProseMirror `selectionchange`/`DOMObserver` pass, verify `window.getSelection()?.toString().trim()` contains the selected words and `.ProseMirror-selectednode` count is `0`.
- Refresh screenshots: `fab-05a-meeting-recording-collapsed.png`, `fab-05-meeting-recording-widget.png`, `fab-07-listen-completed.png`, and replace `fab-06-recording-top-logo.png` with `fab-06-recording-topbar-icon.png` (delete obsolete `mobile/screenshots/fab-06-recording-top-logo.png`).

---

## Feedback Round 3 (Playback duration/progress, slimmer header/Publish, read-only References, intelligible meeting titles, collapsed bar label)

Per Jose's review on 2026-12-29 (Items **A–E** only; Item **F** is a feasibility answer, NOT implemented in this round). `backend/` (Jibby) and `mobile/` (Iris) only — zero `desktop/` changes.

### Backend changes — Jibby (`backend/` only)
1. **Item A — Seekable WebM audio with full `Duration` & `Cues` (`backend/voice.py`, `backend/main.py`):**
   - Root cause verified on `voice_20261229_174706.webm`: Chrome/Android `MediaRecorder` writes WebM/Opus with `Duration = None` and no `Cues`, so `<audio>` reports `duration = Infinity` (`0:00 / 0:00`) and the progress bar cannot grow or seek. PyAV (`av 18.1.0`, already installed) stream-copy remuxes it losslessly in ~6.6ms with real `Duration` + `Cues`.
   - In `backend/voice.py`: add `ensure_seekable_audio(path: Path) -> bool`:
     - Return `False` immediately if `path.suffix.lower() != ".webm"` or not `path.is_file()`.
     - Guard remuxing with a lightweight module lock (`_REMUX_LOCK = threading.Lock()` or per-name lock) so concurrent Range requests to `GET /api/voice/audio/{name}` never collide.
     - Open `path` with `av.open(str(path))`: if `container.duration is not None and container.duration > 0`, return `False` (already seekable).
     - Otherwise remux the audio stream losslessly (`out_stream = out.add_stream_from_template(in_stream)`, writing every packet with `pkt.dts is not None`) into a sibling temp file (`path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.remux.webm")`), close both containers, verify temp file is non-empty, and atomically replace `path` via `os.replace(tmp, path)`.
     - Catch any `Exception` (e.g., corrupt/mock bytes in tests), unlink `tmp` if present, log a debug/warning, and return `False` without crashing upload or playback.
   - In `backend/main.py`:
     - Call `voice.ensure_seekable_audio(path)` inside `_transcribe(path)` (right before `voice.transcribe_audio(path, ...)`) so every uploaded `.webm` is immediately seekable with full duration.
     - In `get_voice_audio(name)` (`GET /api/voice/audio/{name}`), if `path.suffix.lower() == ".webm"`, call `voice.ensure_seekable_audio(path)` before returning `FileResponse` so existing recordings already on disk upgrade transparently on first play.
2. **Item D — Never show ```` ```listen ```` (or any code fence) as note title + intelligible meeting fallback title (`backend/spaces.py`, `backend/voice.py`, `backend/main.py`):**
   - In `backend/spaces.py`: update `note_title(content: str) -> str` to skip fenced code blocks (lines opening with 0–3 spaces + ```` ``` ```` or `~~~` through their matching closing fence of the same char and `>=` length) when looking for the first non-blank line. If only fenced blocks / blank lines exist, return `"(empty note)"` so `note_summary` cleanly falls back to the filename stem instead of ```` ```listen ````, ```` ```whiteboard ````, etc.
   - In `backend/voice.py`: add `fallback_meeting_title(recorded_at: str | datetime.datetime | None = None) -> str` formatting e.g. `"Untitled Meeting on 29 December 2026, 17:47"` (`f"Untitled Meeting on {dt.day} {_MONTHS[dt.month - 1]} {dt.year}, {dt:%H:%M}"` using a static tuple of 12 English month names independent of Windows locale).
   - In `backend/main.py` (`POST /api/voice/transcribe`): when `written is not None and auto_title`:
     - If `voice.transcript_long_enough(result.get("full_text"))`, try `generated = await anyio.to_thread.run_sync(voice.generate_meeting_title, transcript)`.
     - If `generated`: apply `_apply_meeting_title(db, space_id, root, note_path, generated)` (existing behavior).
     - Else (`generated is None` or transcript too short): check if the note's `frontmatter.get("title")` is empty/missing; **only** if empty/missing, apply `fallback = voice.fallback_meeting_title(block.get("recorded_at"))` via `_apply_meeting_title(...)`. (Preserves existing tests where the note already has a `frontmatter.title`, AND guarantees any untitled meeting note never stays blank or named ```` ```listen ````.)
3. **Backend tests (`backend/tests/test_spaces.py`, `backend/tests/test_voice.py`):**
   - `test_spaces.py`: test `note_title` & `note_summary` skip ```` ```listen ```` / ```` ```whiteboard ```` / `~~~` fenced blocks (falling back to subsequent prose line when present, or filename stem when the note only holds a widget block).
   - `test_voice.py`:
     - Test `ensure_seekable_audio` on a real duration-less WebM generated via PyAV (verifying duration becomes populated & non-webm/invalid stub bytes safely return `False` without raising) and that `GET /api/voice/audio/{name}` serves range requests (`Accept-Ranges: bytes`).
     - Test `fallback_meeting_title` formatting (`"Untitled Meeting on 29 December 2026, 17:47"`).
     - Test `POST /api/voice/transcribe` with `auto_title=true` on a note with NO `frontmatter.title` when `generate_meeting_title` returns `None` → applies `"Untitled Meeting on ..."` fallback title and renames cleanly.
   - Run `cd backend && python -m pytest -q -p no:warnings` and confirm all pass.

### Mobile UI changes — Iris (`mobile/` only)
1. **Item A — Custom Ashlar Audio Playback Bar with full duration + growing progress + seeking (`mobile/src/notes/MobileListenWidget.tsx`):**
   - Replace `<audio controls ... />` with a compact `AudioPlayer` component (`data-testid="audio-player"`, `flex h-9 items-center gap-2 rounded-lg border border-border bg-surface-panel px-2`):
     - Keeps a real `<audio ref={audioRef} preload="metadata" src={apiUrl(src)} className="hidden" />` in the DOM.
     - Play / Pause button (`h-7 w-7 flex-none rounded-full bg-accent/15 text-accent`, `aria-label={playing ? "Pause audio" : "Play audio"}`, `<Play size={12} />` / `<Pause size={12} />`).
     - Visual progress track (`relative flex h-6 flex-1 items-center`) with background track (`h-1.5 w-full overflow-hidden rounded-full bg-border-light`), brass fill (`h-full rounded-full bg-accent`, `data-testid="audio-progress"`, `style={{ width: `${pct}%` }}`), and full-overlay accessible `<input type="range" min={0} max={total || 0} step={0.05} value={current} disabled={!total} aria-label="Playback position" ... />` (`opacity-0 cursor-pointer absolute inset-0 w-full h-full`) for tap/drag scrubbing.
     - Mono time readout (`data-testid="audio-time"`, `flex-none font-mono text-xs tabular-nums text-text-secondary`): `${mmss(current)} / ${mmss(total)}`.
     - `total` = `Number.isFinite(metaDuration) && metaDuration > 0 ? metaDuration : typeof duration === "number" && duration > 0 ? duration : 0` — guarantees full meeting duration is shown immediately even before `<audio>` metadata loads.
     - While playing, drive smooth `current` updates via `requestAnimationFrame` + `<audio>` `timeupdate`/`loadedmetadata`/`durationchange`/`play`/`pause`/`ended`/`seeked` events so the brass progress bar grows visibly and continuously from 0% to 100%.
     - Update `MobileListenWidget` `completed` state to pass `src={view.audio_url}` and `duration={view.duration}` to `<AudioPlayer />`.
2. **Item B — Smaller Publish / Edit button & slimmer NoteScreen header bar (`mobile/src/notes/NoteScreen.tsx`):**
   - Slim `<header>` from `h-14` (`56px`) to **`h-11` (`44px`)** with compact padding (`pl-1 pr-2`).
   - Back button: `h-9 w-9` (`<ChevronLeft size={22} />`).
   - `quick-folder` button: `h-9`.
   - `SavePill`: compact `h-6 px-2` pill (`SavePill` Retry button `-my-1 h-8 px-1`).
   - Viewer filename block: compact `leading-tight`.
   - `NoteMeetingIndicator`: stays compact `h-9 w-9` left of `note-open-copilot`.
   - Co-Pilot chat button (`note-open-copilot`): `h-9 w-9` (`<Chat size={18} />`).
   - **`Publish` button:** `!h-8 flex-none !rounded-lg !px-2.5 !text-xs` (`32px` tall, smaller padding, crisp `12px` semibold).
   - **`Edit` button:** `!h-8 flex-none !rounded-lg !px-3 !text-xs` (`32px` tall, smaller padding, crisp `12px` semibold).
3. **Item C — Clean read-only References collapsible container (`mobile/src/notes/NoteReferences.tsx`, `mobile/src/notes/NoteScreen.tsx`, `mobile/src/notes/MobileNoteEditor.tsx`):**
   - Remove the `+ Link` and `+ New` buttons from the `TASKS` subheader and remove the `+ New` button from the `CONVERSATIONS` subheader.
   - Remove the now-unused `picking`/`creating` state, `TaskPickerSheet`, `NoteTaskCreate`, `createTask`, `patchTask`, `Plus`, `linkBtn`, `link`, `useToast`, and unused `onNewChat`/`onChanged` props (update callers in `NoteScreen.tsx` and `MobileNoteEditor.tsx` cleanly).
   - Keep `References` collapsed summary counts (`References · 2 tasks · 2 notes · 1 chat`), expandable sections (`TASKS`, `NOTES`, `CONVERSATIONS`), `None` empty placeholders, and tapping any task/note/conversation to open it.
4. **Item D — Intelligible default meeting title (`mobile/src/notes/MeetingSetupSheet.tsx`, `mobile/tests/fixtures.ts`):**
   - Replace `Meeting YYYY-MM-DD HH-mm` with explicit English month names:
     - `meetingTitle = "Untitled Meeting on ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}"`
     - `meetingStem = "Untitled Meeting on ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}-${pad(d.getMinutes())}"`
   - When `!named` (blank title or `"Use defaults"`): pass `path: where ? "${where}/${meetingStem}" : meetingStem`, **`title: meetingTitle`**, `unique: true`, AND keep `autoTitle: true` in `voice.attachSession(...)`.
   - In `mobile/tests/fixtures.ts`: update `Mock.title(path)` to mirror backend `spaces.note_title` (skip fenced code blocks when frontmatter `title` is absent).
5. **Item E — Collapsed horizontal bar label `"Meeting in progress, taking notes"` (`mobile/src/notes/MobileListenWidget.tsx`):**
   - Keep the bare borderless, backgroundless horizontal hairlines (`h-px flex-1 bg-border-light` on both sides, zero card border/bg, zero `"LISTEN"` label, zero mic icon).
   - Between the hairlines, display:
     - `recording`: `<BrassDot live={true} />` + `<span className="flex-none whitespace-nowrap text-xs text-text-muted">Meeting in progress, taking notes</span>`
     - `paused`: `<BrassDot live={false} />` + `<span className="flex-none whitespace-nowrap text-xs text-text-muted">Meeting paused</span>`
     - `processing`: `<span className="text-accent"><Spinner size={14} /></span>` + `<span className="flex-none whitespace-nowrap text-xs text-text-muted">Transcribing meeting…</span>`
   - Keep `aria-label` clean (`"Meeting in progress, taking notes. Show controls"` / `"Meeting paused. Show controls"` / `"Transcribing meeting"`).
6. **Mobile Playwright tests & screenshots:**
   - Update `mobile/tests/fixtures.ts` line 275: serve a real tiny valid 2-second silent PCM WAV (generated inline) for `/api/voice/audio/*` and `/api/voice/snippets/*` so `<audio>` loads & plays cleanly in Chromium.
   - Update `mobile/tests/mobile-fab-meeting.spec.ts`:
     - Update `quick-folder` height expectation to `36px` (`>= 34 && <= 38`) and assert slimmer `NoteScreen` header (`44px`) + compact `Publish` (`32px`) and `Edit` (`32px`).
     - Assert `"Use defaults"` creates path matching `/^Meetings\/Untitled Meeting on \d{1,2} [A-Z][a-z]+ \d{4}, \d\d-\d\d$/` with `title` matching `/^Untitled Meeting on \d{1,2} [A-Z][a-z]+ \d{4}, \d\d:\d\d$/` and `unique: true`, and when `voiceTitle = null` keeps `"Untitled Meeting on ..."` (never ```` ```listen ````).
     - Assert collapsed active bar contains `"Meeting in progress, taking notes"` (and `"Meeting paused"` when paused), still with `0px` border, transparent background, no `"LISTEN"` text, and no mic `<svg>`.
     - Assert `audio-player` shows `00:00 / 00:15` (full duration), tapping Play advances `audio-time` and grows `audio-progress` width (`> 0%`), and seeking via the range input updates `audio-time`.
   - Update affected existing tests for Items B & C:
     - `mobile/tests/mobile-notes.spec.ts` (line 277: compact `Edit` button `32px`).
     - `mobile/tests/mobile-references.spec.ts` (assert zero `Link`/`New` buttons inside `References`; update `note-open-copilot` box size to `36px` in the `44px` header; remove the removed `+ New in CONVERSATIONS` test while keeping all opening/navigation and header Co-Pilot button tests).
     - `mobile/tests/mobile-m2-feedback2.spec.ts` (update lines 165–189 to assert `References` has no `Link`/`New` buttons, keeping `/task` and `Attach → Create task` tests intact).
     - `mobile/tests/mobile-task-sheet.spec.ts` (update lines 423–449 to verify read-only `References` shows `TASKS` + `None` with no `Link`/`New` buttons, keeping opening linked tasks and `Attach → Reference task` tests intact).
   - Refresh screenshots: `fab-05a-meeting-recording-collapsed.png`, `fab-05-meeting-recording-widget.png`, `fab-07-listen-completed.png`, `m2f3-references-expanded.png`. Restore any unrelated regenerated screenshots to `HEAD`. Run `npm run typecheck`, `npm run build`, and full `npx playwright test`.

---

## Feedback Round 4 — Google Keep–Style Suggest-Title Button

Per Jose's request on 2026-12-29 (with Google Keep screenshot showing a small sparkle-pen button next to the note title). Strictly `backend/` (Jibby) + `mobile/` (Iris) — zero `desktop/` changes.

### Backend changes — Jibby (`backend/` only)
1. **Schemas (`backend/schemas.py`):**
   - `NoteTitleSuggestRequest(BaseModel)`: `content: str = Field(..., max_length=200_000)`.
   - `NoteTitleSuggestResponse(BaseModel)`: `title: str | None = None`.
2. **Content extraction & note title generation (`backend/voice.py`):**
   - Keep `generate_meeting_title(transcript, settings=None)` signature and behavior intact.
   - Extract the shared Gemini API (`hydrogen`/`flash`) → Claude CLI `haiku` (via stdin) → `None` completion logic into `_complete_title(prompt: str, settings: Any = None) -> str | None`, used by both `generate_meeting_title` and `generate_note_title`.
   - Add `NOTE_TITLE_PROMPT`:
     ```python
     NOTE_TITLE_PROMPT = (
         "Below is the content of a note (which may include meeting notes or a transcript). "
         "Reply with a concise title of 3 to 7 words describing its main subject. "
         "Plain text only: no quotes, no trailing punctuation, no markdown, nothing else.\n\n"
         "Note:\n{content}\n"
     )
     ```
   - Add `extract_title_source(content: str) -> str`:
     - Scans `content` handling fenced blocks (```` ``` ```` / `~~~`):
       - For ```` ```listen ```` blocks: parses the JSON payload; if `dialogue` or `full_text` is non-empty, appends it as readable text so meeting notes draw from both typed notes and the recording transcript.
       - For other opaque widget fenced blocks (`whiteboard`, `spreadsheet`, `pdf`, `illustration`): skips their raw JSON entirely.
       - Keeps all normal prose/headings/lists/text cleanly joined and whitespace-normalized.
   - Add `generate_note_title(content: str, settings: Any = None) -> str | None`:
     - Extracts `source = extract_title_source(content)`.
     - Returns `None` if `not transcript_long_enough(source)` (reusing the 15-char / 3-word floor).
     - Calls `_complete_title(NOTE_TITLE_PROMPT.format(content=source[:MEETING_TITLE_EXCERPT_CHARS]), settings=settings)`. Never raises.
3. **Endpoint (`backend/main.py`):**
   - Add `@app.post("/api/notes/suggest-title")`:
     - Calls `await anyio.to_thread.run_sync(voice.generate_note_title, request.content)` and returns `schemas.NoteTitleSuggestResponse(title=title)`.
     - Stateless / read-only (no disk writes, works before a Quick note is saved, respects `access_mode`).
4. **Backend tests (`backend/tests/test_voice.py`):**
   - Test `extract_title_source` (prose only, prose + completed `listen` block dialogue/full_text, strips `whiteboard`/`spreadsheet`/`pdf`/`illustration` JSON, empty/idle `listen` block yields empty string).
   - Test `generate_note_title` (short content returns `None`; Gemini API path and Claude CLI path return cleaned title; failures return `None`).
   - Test `POST /api/notes/suggest-title` (prose note, meeting note with completed `listen` block, too-short content returning `{"title": null}`).
   - Run `cd backend && python -m pytest -q -p no:warnings` and confirm all pass.

### Mobile UI changes — Iris (`mobile/` only)
1. **Sparkle-pen icon (`mobile/src/components/icons.tsx`):**
   - Add `SparkleEdit` icon matching the Google Keep screenshot: a crisp diagonal pencil/wand stroke with a small 4-point sparkle in the top-left (`24x24` viewBox, matching existing `Icon` style).
2. **Suggest-title button in the draft editor (`mobile/src/notes/MobileNoteEditor.tsx`):**
   - Add a small pure helper `hasSuggestibleContent(markdown: string): boolean` mirroring backend `extract_title_source` + 15-char / 3-word floor: extracts `dialogue` or `full_text` from any ```` ```listen ```` block; strips `whiteboard`/`spreadsheet`/`pdf`/`illustration` fenced blocks; checks remaining normalized text has `>= 15` chars and `>= 3` words.
   - Track reactive `canSuggest` state updated on initial mount, on `editor.onUpdate`, and when a `voice.onResult` updates a `listen` block with a completed transcript.
   - Wrap the Title `<textarea>` in a clean flex row (`flex items-start gap-2`):
     - `<textarea ... className="block min-w-0 flex-1 resize-none ...">`
     - When `canSuggest` is `true`, render the compact circular Google Keep–style button right beside the title:
       - `data-testid="suggest-title"`, `type="button"`, `disabled={suggesting}`, `aria-busy={suggesting}`, `aria-label={suggesting ? "Suggesting title…" : "Suggest title from content"}`
       - Compact `flex h-8 w-8 flex-none items-center justify-center rounded-full border border-border-light bg-surface-raised text-accent active:bg-surface-active disabled:opacity-60` (`32px × 32px`, subtle dark surface with brass sparkle-pen icon, swaps to `<Spinner size={14} />` while loading).
   - **Click behavior (`suggestTitle`):**
     - Guard against double clicks (`suggesting`) and stale/unmounted/manual-edit races (`suggestSeq` ref + tracking if `changeTitle` was called manually while in flight).
     - Remember `prevTitle = latest.current.title`.
     - Call `sendJson<{ title: string | null }>("POST", "/api/notes/suggest-title", { content: latest.current.content })`.
     - If still mounted and request is latest and user did not manually edit the title in the meantime:
       - If `res.title`: call `changeTitle(res.title)` and show `toast("Title suggested", "ok", { label: "Undo", onClick: () => changeTitle(prevTitle) })` via `useToast()`.
       - Else (`res.title === null`): `toast("Couldn't suggest a title from this note yet")`.
     - On error: `toast(isNetworkError(err) ? "Can't reach the server" : message(err), "error")`.
3. **Playwright tests & screenshot (`mobile/tests/fixtures.ts`, `mobile/tests/mobile-fab-meeting.spec.ts`):**
   - In `mobile/tests/fixtures.ts`: add `suggestedTitle: string | null = "Shelf and rack dimensions"`, `suggestTitleDelay = 0`, and `titleSuggestions: { content: string }[] = []` on `Mock`. Handle `POST /api/notes/suggest-title`: record `{ content }`, optionally wait `suggestTitleDelay`, return `{ title: mock.suggestedTitle }` (or `{ title: null }` if content stripped of widget JSON is under 15 chars / 3 words).
   - In `mobile/tests/mobile-fab-meeting.spec.ts`:
     1. **Quick note:** Empty quick note hides `suggest-title`; typing content reveals `suggest-title` (`32px × 32px`) beside the Title box; capture `fab-10-quick-note-suggest-title.png`; tapping it populates `"Shelf and rack dimensions"`, saves the quick note with that title, and tapping **Undo** in the toast restores the previous title.
     2. **Meeting note:** Opening a completed meeting note titled `"Untitled Meeting on 29 December 2026, 18:26"` shows `suggest-title`; tapping it sends the note content (including the ```` ```listen ```` transcript) to `POST /api/notes/suggest-title` and replaces the title with the suggestion.
     3. **Manual-edit race guard:** With `suggestTitleDelay = 250`, tapping `suggest-title` and immediately typing `"My manual title"` keeps `"My manual title"` even after the delayed response returns.
   - Restore any unrelated regenerated screenshots to `HEAD`, run `npm run typecheck`, `npm run build`, and full `npx playwright test`.

### Round 4b — Show Suggest-Title Button Only on Placeholder Titles (`mobile/` only)
- Export `isPlaceholderTitle(title: string): boolean` in `mobile/src/notes/MobileNoteEditor.tsx`:
  - Matches blank/whitespace (`""`), `"Untitled"`, `"Untitled Meeting on ..."`, reopened `"Quick note YYYY-MM-DD HH-mm"`, and legacy `"Meeting YYYY-MM-DD HH-mm"` (`_N` suffix allowed, case-insensitive).
- Gate the `suggest-title` button render on `{canSuggest && isPlaceholderTitle(titleText) && (...)}` so it stays hidden whenever the note already has a custom or generated real title (disappears once suggested or manually typed; reappears on Undo or clearing the title).
- Update `mobile/tests/mobile-fab-meeting.spec.ts` to assert:
  - `suggest-title` disappears after suggestion fills a real title and reappears on **Undo** (quick note).
  - `suggest-title` disappears after replacing `"Untitled Meeting on 29 December 2026, 18:26"` (meeting note).
  - `suggest-title` disappears once `"My manual title"` is typed (manual-edit race test).
  - A note with a real title (`"Rudder stock scantlings"` in Edit mode) hides `suggest-title`, clearing its title reveals `suggest-title`, and a reopened untitled quick note (`Inbox/Quick note 2026-12-29 18-26.md` with no `frontmatter.title` and prose content) shows `suggest-title`.


---

## Feedback Round 5 — Compact Mobile Padding & Checklist Layout Fix

Per Jose's screenshots on 2026-12-30 (strictly `mobile/` UI-only — zero `backend/` or `desktop/` changes).

### Item A — Compact Vertical Padding & Heights (`mobile/` only)

1. **Global TopBar (`mobile/src/components/Shell.tsx`):**
   - Slim `<header>` from `minHeight: 52` to `h-11` (`44px`), `pl-3 pr-2.5`, `<AshlarMark size={24} />`.
   - Slim Space switcher button from `h-11` (`44px`) to `h-8` (`32px`) with `px-2.5 rounded-lg`.

2. **Co-Pilot Tab (`mobile/src/chat/CopilotTab.tsx`):**
   - Context bar: `px-3 py-1.5`; context pill container & buttons `h-9` (`36px`, open/clear `w-8`, history/new-chat `h-9 w-9` with `size={19}`).
   - `Activity` (`AGENT ACTIVITY · N STEP(S)`): container `mb-1`, toggle button `h-7` (`28px`) instead of `min-h-11` (`44px`).
   - Message bubbles: user bubble `mb-2 py-2 px-3`, `AssistantBubble` `mb-2.5 px-3 py-2.5`, `LiveView` tool strip `mb-1.5 gap-1`. Pass `compact` to `<NoteMarkdown>` inside `AssistantBubble` and `LiveView`.
   - Composer input row: `gap-1.5 px-3 pb-1.5 pt-2`; textarea `min-h-[36px] py-[6px] !leading-[22px] px-3 rounded-[10px]` (preserve `font-size: 16px` so mobile doesn't zoom on focus; verify 1-line `scrollHeight` stays `36px`); Attach and Send/Stop buttons `h-9 w-9` (`36px`, `rounded-[10px]`, icon `size={18}`).

3. **Notes Browser (`mobile/src/notes/NotesBrowser.tsx`):**
   - Header row: `pt-3` (down from `pt-4`); sticky search wrapper `px-4 pb-1.5 pt-2`.
   - Search `<input>`: `h-9` (`36px`, down from `h-12`), `rounded-[10px] pl-9 pr-10 !leading-[20px]` (keeping `16px` font-size); `<Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />`; Clear button `h-9 w-9`; selected tag pills `h-7`, tag suggestion pills `h-8`.
   - `FolderRow`: `h-9` (`36px`, down from `h-12`) on outer `div` and main `button` (`gap-2`), `⋮` actions button `h-9 w-9` (`<Dots size={16} />`).
   - `NoteRow` and `SearchRow`: `min-h-[48px] py-1.5` (down from `min-h-[60px] py-2`), inner `gap-1`, `⋮` button `h-9 w-9` (`<Dots size={16} />`).

4. **Task Detail Sheet & Shared Task Form Cells (`mobile/src/tasks/bits.tsx`, `mobile/src/tasks/TaskDetailSheet.tsx`, `mobile/src/tasks/CreateTaskSheet.tsx`):**
   - `bits.tsx`:
     - Slim `cell` from `h-14` (`56px`, `rounded-xl`, `text-[16px]`, `px-3`) to `h-9` (`36px`, `rounded-lg`, `px-2.5`, `text-sm`) — keep `14px`/`15px` `!leading-5` on `<input>` cells so native `<input type="date">` and text/number inputs center cleanly inside `36px` without clipping.
     - Tighten `FieldLabel` from `mb-1` to `mb-0.5` (keep `text-xs` = `12px` per design brief minimum text floor).
     - Allow `CustomField` to accept an optional `fullSpan?: boolean` override (`span={fullSpan || field.type === "person"}` for dropdown/person, `span={fullSpan || field.type === "text"}` for number/text/date).
     - Export a `spanCustomFields(schema: CustomFieldDef[]): boolean[]` helper walking the custom fields in order tracking column parity (`0` or `1`); if a half-width field (`dropdown`, `number`, `date`) starts at column `0` and is either the last field or the next field is inherently full-width (`person`, `text`, `checkbox`, or unknown type), mark it `fullSpan = true` so no single half-width field (like `Job Type` before `Owner`) ever leaves an empty right half-row.
   - `TaskDetailSheet.tsx`:
     - Header: `px-2 pb-1.5 pt-0.5`; Back/Menu/Close buttons `h-9 w-9` (`36px`).
     - Title & tags block: `px-4 pb-2 pt-1`, tags container `mt-1.5 gap-1.5`; tag chip `h-7` with remove `×` button `h-7 w-7` (`size={13}`); `+ Tag` button `h-7 px-2` (down from `h-11`); new tag input `h-8 px-2.5 !leading-5`; tag suggestions `h-7`.
     - Metadata grid (`task-grid`): `gap-x-2.5 gap-y-2 px-4 pb-3` (down from `gap-3 px-4 pb-4`). Keep `ChevronDown` right offset on Priority `<select>` centered (`right-2.5`).
     - Use `spanCustomFields(schema)` to pass `fullSpan` to each `<CustomField />`.
     - Tighten remaining section chrome: Linked note (`py-2.5`, note pill `h-9 rounded-lg`, `Unlink` `h-9`, `+ Link note` `h-9 text-sm`), Dependencies (`py-0.5`, toggle `min-h-10`), Description (`py-2.5`, `Edit description` `h-8`), Discussion (`pb-3 pt-2.5`, comment `⋮` `h-8 w-8`). Leave `CompactRichEditor` resting height untouched (`~46px`) so `mobile-m2-feedback.spec.ts:161-163` (`>= 44 && <= 52`) stays green.
     - Pass `compact` to `<NoteMarkdown>` for both Task Description and Discussion comments.
   - `CreateTaskSheet.tsx`:
     - Title `<input>` `h-10` (down from `h-14`), `create-grid` `mt-3 gap-x-2.5 gap-y-2`, `More fields` toggle `min-h-10` (down from `min-h-14`), `more-fields` `gap-x-2.5 gap-y-2`, tag chips/`+ Tag` matched to `TaskDetailSheet` (`h-7`/`h-8`), use the same `spanCustomFields(schema)` helper. Keep `Add task` / `Cancel` `Button` height (`>= 44px`).
   - Check `NewNoteSheet.tsx` and `MeetingSetupSheet.tsx` inputs/folder buttons (`h-10` instead of `h-12`) if it does not break any existing height assertions in `mobile-fab-meeting.spec.ts` or `mobile-notes.spec.ts` (preserve `MeetingSetupSheet`'s `Start Meeting & Listen` `40px` and `Use defaults` `36px`).

### Item B — Checklist Layout & Compact Markdown Fix (`mobile/src/notes/NoteMarkdown.tsx`, `mobile/src/index.css`)

**Root cause (verified on Task #498):** A blank line between items makes GFM treat the checklist as a *loose list*, wrapping every item's `<input type="checkbox">` and text inside `<p>...</p>`. Because `.note-body li.task-list-item input[type="checkbox"]` set `display: grid` (block-level), the checkbox broke onto its own line *above* the text inside `<p>`. On tight lists with inline markup (`**bold**`, colored `<span>`, links, pills), `li.task-list-item { display: flex; gap: 10px; }` also split inline nodes into separate flex columns. Checked items in read-only `NoteMarkdown` also lacked `data-checked="true"` muted/strikethrough styling, and `.note-body`'s hardcoded `16px / 26px` overrode `TaskDetailSheet` and `AssistantBubble` wrapper sizing.

1. **`mobile/src/notes/NoteMarkdown.tsx`:**
   - Add optional `compact?: boolean` prop (`className={compact ? "note-body note-body-compact" : "note-body"}`).
   - Add a `normalizeTaskLists` rehype plugin (run after `rehypeSanitize`, alongside `liftCellColors` and `inertBarePaths`):
     - Walk every `<li>` element in the HAST tree that has class `"task-list-item"` (or whose leading non-whitespace element, or leading element of its first `<p>`, is `<input type="checkbox">`).
     - Lift the `<input type="checkbox">` out of `<p>` (loose list) or `<li>` (tight list) as the first direct child of `<li>`, reading `checked = Boolean(input.properties?.checked)`.
     - Trim leading whitespace from the text node immediately following the removed `<input>`, and drop any now-empty `<p>` wrapper.
     - Split remaining children of `<li>` into `ownNodes` (all non-`ul`/`ol` nodes) and `nestedLists` (any nested `ul`/`ol` elements).
     - Set `li.properties["data-checked"] = checked ? "true" : "false"`, keep `"task-list-item"` in `className`, and set `li.children` to:
       1. the lifted `<input type="checkbox">`
       2. `<div class="task-list-body">` containing `<div class="task-list-content">...ownNodes...</div>` followed by `...nestedLists`.
     - Recurse into nested lists so nested task items are normalized identically.
     - Keep the existing `components.input` override so checkboxes remain inert (`readOnly`, `tabIndex={-1}`, `aria-label="Checklist item"`, `onClick={(e) => e.preventDefault()}`) in read-only viewers.

2. **`mobile/src/index.css`:**
   - Add `.note-body.note-body-compact { font-size: 14px; line-height: 21px; }` and `.note-body.note-body-compact > * + * { margin-top: 8px; }`.
   - Update checklist CSS:
     - `.note-body li.task-list-item, .note-body li[data-checked] { display: flex; align-items: flex-start; gap: 8px; min-height: 22px; }`
     - `.note-body li.task-list-item input[type="checkbox"], .note-body li[data-checked] input[type="checkbox"]`: `width: 18px; height: 18px; margin-top: 4px;` (and in `.note-body.note-body-compact`, `margin-top: 2px;` so the checkbox vertically centers against `21px` line height), with `::after` checkmark `width: 9px; height: 5px;`.
     - `.note-body li.task-list-item > .task-list-body { flex: 1; min-width: 0; }`
     - `.note-body li.task-list-item > .task-list-body > .task-list-content > p { margin: 0; }`
     - `.note-body li.task-list-item > .task-list-body > .task-list-content > p + p { margin-top: 6px; }`
     - `.note-body li.task-list-item > .task-list-body > ul, .note-body li.task-list-item > .task-list-body > ol { margin-top: 4px; padding-left: 4px; }`
     - `.note-body li.task-list-item[data-checked="true"] > .task-list-body > .task-list-content { color: #97a5ae; text-decoration: line-through; }` (so checked items are muted & struck through WITHOUT striking through nested unchecked sub-lists).
     - Scope TipTap editor checked styling to `.note-body ul[data-type="taskList"] li[data-checked="true"] > div { color: #97a5ae; text-decoration: line-through; }` (so it doesn't bleed into `.task-list-body`).
     - Remove the old broken `.note-body li.task-list-item p { display: inline; }` rule.

### Playwright Tests & Screenshots (`mobile/` only)
- Update existing height assertions that explicitly checked the old bloated sizes:
  - `mobile/tests/mobile-notes.spec.ts:48` (folder row compact `~36px`, search input `~36px`)
  - `mobile/tests/mobile-chat.spec.ts:31-35, 708-711` (context pill/buttons & composer attach/send compact `~36px`, composer textarea resting `<= 38px` while still `fontSize === "16px"`, TopBar `44px` & space switcher `32px`, `agent-activity` toggle `<= 30px`)
  - `mobile/tests/mobile-task-sheet.spec.ts:30, 131` (task-grid cells compact `~36px`, tag remove `×` compact `~28px`)
- Add regression tests:
  - In `mobile/tests/mobile-task-sheet.spec.ts`: test a Task #498-style loose checklist (blank line between checked items + inline colored `<span>` + nested unchecked sub-item + tight item with **bold** and link) verifying every checkbox sits horizontally left of its text (`Math.abs(cb.y - text.y) < 12` and `cb.x + cb.width <= text.x + 2`), checked items have muted strikethrough on `.task-list-content` only (nested unchecked sub-item NOT struck through), AND test an unpaired half-width custom field (like `Job Type` before full-width `Owner`) spans full width.
  - In `mobile/tests/mobile-notes.spec.ts`: verify loose checklists in published notes also render checkbox inline beside text (still inert on click).
- Capture/refresh screenshots covering all 4 screens Jose showed:
  - `r5-01-copilot-compact.png` (Co-Pilot with TopBar space switcher, user bubble, collapsed `AGENT ACTIVITY · 1 STEP`, assistant response, compact composer)
  - `r5-02-notes-compact.png` (Notes tab with compact search bar and dense folder tree)
  - `r5-03-task-detail-compact.png` (Task detail sheet showing compact `36px` fields, tight `+ Tag`, and full-width unpaired `Job Type` / `Owner`)
  - `r5-04-task-checklist-fixed.png` (Task detail description with Task #498-style loose checklist rendering inline checkboxes + strikethrough + trailing colored span)
- Restore any unrelated regenerated screenshots (`git checkout -- mobile/screenshots/<unrelated>.png`).
- Run `npm run typecheck`, `npm run build`, and full `npx playwright test` in `mobile/`.


---

## Feedback Round 6 — Compact References, Inline Task Pills & Drill-Down Notes Breadcrumbs

Per Jose's screenshots on 2026-12-30 (strictly `mobile/` UI-only — zero `backend/` or `desktop/` changes). Jose approved **Option 1** for Item C: drill-down folder navigation with clickable breadcrumbs, `0px` indent, and zero horizontal note dividers.

### Item A — Compact `References` collapsible & no horizontal dividers (`mobile/src/notes/NoteReferences.tsx`, `mobile/src/notes/MobileNoteEditor.tsx`, `mobile/src/notes/NoteScreen.tsx`)
1. **`NoteReferences.tsx`:**
   - Toggle button (`references-toggle`): slim from `min-h-11` (`44px`) to `min-h-8 py-1` (`32px`, `gap-1.5`).
   - Expanded panel (`id={panelId}`): `mt-1 mb-1 overflow-hidden rounded-xl border border-border/80 bg-surface-panel/60 px-2.5 py-2 space-y-2.5`.
   - `SubHeader`: replace `min-h-9 pt-1 px-3` with compact `pb-1 font-mono text-xs tracking-[0.08em] text-text-muted` (keep `text-xs` = `12px` floor).
   - `None`: compact `text-xs text-text-muted` (zero `pb-2.5 px-3` bloat).
   - **Remove `border-t border-border/60 first:border-t-0` horizontal divider lines** from ALL three lists (`TASKS`, `NOTES`, `CONVERSATIONS`).
   - `NOTES` rows (`<ul className="space-y-0.5">`): `flex min-h-8 w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left active:bg-surface-active`, `<Doc size={15} />`.
   - `CONVERSATIONS` rows (`<ul className="space-y-0.5">`): `flex min-h-8 w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left active:bg-surface-active`, `<Chat size={15} />`.
   - Error fallback row: `flex min-h-8 items-center gap-2 text-sm text-text-secondary` with compact `h-8 px-2 font-medium text-accent` Retry button.
2. **`MobileNoteEditor.tsx`:**
   - Tighten `+ Add tag` button (`h-7 px-2 text-xs font-medium text-accent`, down from `h-11`), tags row `mt-1.5 gap-1.5`, `<NoteReferences>` wrapper `mt-2` (down from `mt-3`), `<EditorContent>` wrapper `mt-3` (down from `mt-4`).
   - Keep existing tag chip `Remove tag` `×` button height (`-my-2 h-11 w-9`) untouched so `mobile-notes.spec.ts:639` stays green.
3. **`NoteScreen.tsx` (viewer):**
   - Tighten `<NoteReferences>` wrapper `mt-2.5` (down from `mt-4`) and `<NoteMarkdown>` wrapper `mt-3.5` (down from `mt-5`).

### Item B — Render linked tasks inside `References` inline like a note's task pill (`mobile/src/notes/NoteReferences.tsx`)
- Import `PillIcon` and `StatusTag` from `./RefPill` and `statusColor` from `../lib/types`; remove unused `DueDate` and `StatusChip` imports.
- Use `const { space, spaceId } = useSpace();`.
- Render `TASKS` as `<ul className="flex flex-col items-start gap-1.5">` where each item renders as the exact single-line `.reference-pill.task` button used inside notes (NO second line, NO due/overdue date, NO horizontal divider):
  ```tsx
  <li key={t.id} className="max-w-full">
    <button type="button" onClick={() => onOpenTask(t.id)} className="reference-pill task max-w-full" title={t.title}>
      <PillIcon kind="task" color={statusColor(space?.status_colors, t.status)} />
      <StatusTag status={t.status} />
      <span className="reference-pill-label">{t.title}</span>
    </button>
  </li>
  ```

### Item C — Drill-down Notes folder browser with clickable breadcrumbs, 0px indent & no horizontal note lines (`mobile/src/notes/useNotesData.ts`, `mobile/src/notes/NotesBrowser.tsx`)
1. **`mobile/src/notes/useNotesData.ts`:**
   - Add `useCurrentFolder(spaceId: number)` persisting the active folder path per space in `localStorage` under `copilot.mobile.folder.${spaceId}` (default `""`, reloads on `spaceId` change).
   - Export pure helper `resolveFolder(root: FolderNode, path: string): { current: FolderNode; crumbs: FolderNode[]; project: string | null }` walking `path.split("/")` from `root`, falling back cleanly to the deepest surviving ancestor (or `root`) if a folder was deleted/renamed/moved, and returning `crumbs` (ancestor chain from depth 1 to `current`) plus enclosing `project` name (nearest `is_project` node in `crumbs`, else `null`).
   - Remove unused `useExpanded`.
2. **`mobile/src/notes/NotesBrowser.tsx`:**
   - Replace `useExpanded` with `useCurrentFolder(spaceId)` and `resolveFolder(root, currentPath)` (**do NOT** hook `useLayerHistory` onto `currentPath` so it never collides with `NoteScreen`'s back-stack history layer).
   - When `view === "tree"` and `!searching`:
     - When `crumbs.length > 0`, render a compact breadcrumb bar `<nav aria-label="Folder path" data-testid="folder-breadcrumbs" className="chrome mb-1 flex h-8 items-center gap-1 border-b border-border/60 pb-1">`:
       - Up-one-level button (`aria-label="Up one folder"`, `h-7 w-7 flex-none`, `<ChevronLeft size={16} />`, jumps to parent crumb or `""`).
       - Horizontal scrolling crumb list (`no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap text-xs`, auto-scrolled right on path change):
         - Clickable `All` root button (`aria-label="All folders"`, sets `""`).
         - For each crumb: `<ChevronRight size={12} className="flex-none text-text-muted/60" />`, clickable button for ancestors, and `<span aria-current="location" className="flex flex-none items-center gap-1.5 px-1 font-medium text-text-primary">` (with `<ProjectDot />` if `c.is_project`) for the current folder.
       - Current folder actions button (`aria-label={`Actions for ${current.name}`}`, `h-7 w-7 flex-none`, `<Dots size={16} />`).
     - Render flat `0px`-indented list (`role="tree"`):
       - Empty root: `"No notes yet. Tap + to write the first one."`
       - Empty subfolder (`crumbs.length > 0 && !current.folders.length && !current.notes.length`): quiet `"This folder is empty."` message + compact `+ New note here` button (`onClick={() => setOverlay({ k: "newNote", folder: current.path })}`).
       - Subfolders (`current.folders`): flat `FolderRow` (`h-9`, `0px` indent, **NO left expand/collapse chevron**; flush-left `<ProjectDot />` or `<Folder size={17} />`, folder name, optional `Project` badge, `ml-auto` note count, right `<ChevronRight size={15} />`, `⋮` actions button `h-9 w-8`, tapping drills into `f.path`; keep `role="treeitem"`).
       - Notes (`current.notes`): flat `NoteRow` (`min-h-[46px]`, `0px` indent, **REMOVE `border-b border-border` horizontal lines completely**, subtle `mt-1` top gap when `current.folders.length > 0`, `rounded-lg active:bg-surface-active`, keep `role="treeitem"`).
   - When tapping FAB `+` → `New note`, pass `folder: current?.path || undefined` so creating a note while inside a folder defaults into that folder (and at root `""` keeps `undefined` → `defaultFolder(tree)` = `C7801/Notes-in`).

### Bonus Polish (`mobile/src/notes/NoteMarkdown.tsx`)
- In `normalizeTaskLists`, preserve internal whitespace-only text nodes between inline elements inside `own` (e.g. `- [x] **foo** *bar*`) and only strip leading/trailing blank text nodes from `own` (instead of filtering out every `isBlank` node in the middle).

### Playwright Tests & Screenshots (`mobile/` only)
- Update navigation in tests that assumed `C7801` / `R5301` were pre-expanded at root (click `C7801` before `Design`/`Meetings`, click `R5301` before `Brief`, and click `All` breadcrumb if switching between root folders within the same test):
  - `mobile/tests/mobile-notes.spec.ts` (update `openRudder`, action sheet tests, tree navigation & reload persistence test to verify drill-down into `C7801` → `Design`, breadcrumb jumps back to `C7801` & `All`, reload stays in `C7801/Design`, `0px` indent, `borderBottomWidth === "0px"` on `NoteRow`, and `References` assertions checking inline `.reference-pill.task` with `[IN PROGRESS]` and NO overdue date).
  - `mobile/tests/mobile-references.spec.ts` (update `openRudder` & `Brief` navigation; update `references-toggle` height expectation to compact `30–36px`; assert every `li` inside `References` has `borderTopWidth === "0px"`; assert linked tasks render as single-line `.reference-pill.task` with `[STATUS]` and title, height `<= 34px`, and no `overdue` text).
  - `mobile/tests/mobile-chat.spec.ts` (click `C7801` before `Design`).
  - `mobile/tests/mobile-m2-feedback.spec.ts` (click `C7801` before `Meetings`/`Design`).
  - `mobile/tests/mobile-m2-feedback2.spec.ts` (click `C7801` before `Design`).
  - `mobile/tests/mobile-task-sheet.spec.ts` (click `R5301` before `Brief`).
  - `mobile/tests/mobile-fab-meeting.spec.ts` (verify `Minutes` → `Done`/`Empty`/`Pub` and `Inbox` navigation under drill-down, clicking `All` breadcrumb when moving from `Minutes` to `Inbox` in the same test).
- Add a Playwright assertion covering `- [x] **foo** *bar*` keeping the space between bold and italic in a checklist item.
- Capture 3 focused screenshots:
  - `r6-01-references-compact.png` (expanded `References` with inline `.reference-pill.task` items, notes, and 2 conversations showing compact padding and zero horizontal lines)
  - `r6-02-notes-root.png` (Notes drill-down at root level `C7801`, `Inbox`, `R5301`)
  - `r6-03-notes-drilldown-breadcrumbs.png` (Notes drilled into `C7801 › Design` showing clickable breadcrumb bar, `0px` indent, and zero horizontal dividers between notes)
- Restore any unrelated regenerated screenshots (`git checkout -- mobile/screenshots/<unrelated>.png`), run `npm run typecheck`, `npm run build`, and full `npx playwright test` in `mobile/`.

---

## Feedback Round 7 — Google Keep–Style Snapshot Cards View & Standardized Padding/Density Guard

Per Jose's request on 2026-12-30:
- Add a Google Keep–style **2-column side-by-side Cards view** showing a faithful **in-order snapshot** of each note (no image hoisting/prioritization — if an image appears in the snapshot position, show 1 cropped image in place; otherwise show natural top text/checklists/bullets/widgets), title, and tags.
- Establish a **standardized, automated padding & density check** anchored in `shared/design-tokens.json` (`density.mobile`) covering headers, buttons, inputs, textareas, cards, and pills.
- Strictly `backend/` (Jibby) and `mobile/` (Iris) — zero `desktop/` changes.

### Backend changes — Jibby (`backend/` only)
1. **Typed in-order note snapshot schema (`backend/schemas.py`):**
   - Add `NotePreviewItem(BaseModel)`:
     ```python
     class NotePreviewItem(BaseModel):
         kind: Literal["heading", "text", "check", "bullet", "image", "widget"]
         text: str = ""
         checked: bool = False
         src: str = ""
         alt: str = ""
     ```
   - Extend `NoteRecent(NoteSummary)` with backwards-compatible field `preview: list[NotePreviewItem] = Field(default_factory=list)`.
2. **Faithful in-order snapshot extractor (`backend/spaces.py`):**
   - Add `note_preview(content: str, *, title: str = "", max_items: int = 6, max_chars: int = 300) -> list[NotePreviewItem]`:
     - Walks `content.splitlines()` strictly from top to bottom in **natural document order** (never hoists/prioritizes images from later in the note).
     - Tracks remaining budget (`max_items`, `max_chars`; an image counts as ~100 chars / 2 items of visual height; emit at most 1 image in the snapshot).
     - Skips a leading heading (`# ...`) ONLY if its cleaned text matches `title` (case-insensitive).
     - Fenced blocks (```` ``` ```` / `~~~`):
       - `listen`: parses JSON payload. If the note has NO other non-widget prose/items outside the listen fence, emit `{kind: "text", text: <snippet of dialogue without timestamps/** or full_text>}` (or `{kind: "widget", text: "Meeting recording"}` if idle/empty). If the note DOES have typed notes/content, emit a compact `{kind: "widget", text: "Meeting recording"}` (if within budget) and continue scanning the user's typed notes right below.
       - `whiteboard`, `spreadsheet`, `pdf`, `illustration`: parse optional JSON `title` and emit `{kind: "widget", text: <title or capitalized kind>}` — never raw JSON.
       - Other code fences (e.g., ```` ```python ````): emit up to 1–2 short cleaned `{kind: "text"}` lines, skipping fence markers.
     - Images in natural order: match Markdown `![alt](src)` AND HTML `<img ... src="..." ...>` (single or double quotes). **Strict privacy rule (`CLAUDE.md` §3):** ONLY emit `{kind: "image", src, alt}` when `src.startswith("/api/notes/image/")` (never local Windows paths, `file://`, `smb://`, `/api/local-files/*`, or external URLs). Stop emitting additional images after 1 image.
     - Checklists: `^\s*[-*+]\s+\[([ xX])\]\s+(.+)$` → `{kind: "check", text: _clean_inline(body), checked: mark.lower() == "x"}`.
     - Bullets / numbered lists: `^\s*(?:[-*+]|\d+[.)])\s+(.+)$` → `{kind: "bullet", text: _clean_inline(body)}`.
     - Headings: `^\s*#{1,6}\s+(.+)$` → `{kind: "heading", text: _clean_inline(body)}`.
     - Markdown tables: skip separator lines (`| --- | --- |`); convert header/data rows into compact readable `{kind: "text"}` (`" | ".join(cells)`).
     - Display math `$$` delimiters: skip bare `$$` lines; strip `$` around inline math.
     - Prose paragraphs: clean inline Markdown/HTML (`[label](href "ref:...")` → `label`, `**`/`__`/`*`/`~~`/`` ` `` stripped, `<tag ...>text</tag>` → `text`, collapse whitespace) → `{kind: "text", text}` (merging consecutive lines of the same paragraph up to remaining `max_chars`).
     - Truncates cleanly with `"…"` if a single item overflows remaining `max_chars`.
3. **Optimize `GET /api/notes/recent` (`backend/main.py`):**
   - Call `file_layer.read_note(path, notes_dir=root)` **once** per note (fixing the current double read), deriving `title`, `state`, `tags`, `modified`, and `preview=spaces.note_preview(note["content"], title=title)` directly from the single read.
4. **Backend tests (`backend/tests/test_spaces.py`):**
   - Natural document order: prose before image vs. image at line 1 vs. buried image at line 20 (NOT hoisted).
   - Image security filter: `/api/notes/image/rudder.svg?space_id=1` allowed (Markdown & HTML `<img>`), while `Y:\...`, `file:///...`, `/api/local-files/...`, and `https://...` are NEVER emitted as `image`.
   - Checklists (`- [x]` / `- [ ]`), bullets, headings (duplicate H1 skipped), inline formatting/HTML/task-pill link stripping.
   - Meeting (`listen`) notes: typed notes preserved; transcript-only meeting uses clean dialogue snippet; idle listen emits `"Meeting recording"`.
   - Desktop widgets (`whiteboard`, `spreadsheet`, `pdf`, `illustration`) emit clean `widget` labels, never raw JSON.
   - `GET /api/notes/recent` returns `preview` list sorted newest-first, strictly scoped to `space_id`.
   - Run `cd backend && python -m pytest -q -p no:warnings` and confirm all pass.

### Mobile UI changes — Iris (`mobile/` only)
1. **Types & Icons (`mobile/src/lib/types.ts`, `mobile/src/components/icons.tsx`):**
   - Add `NotePreviewItem` and optional `preview?: NotePreviewItem[]` on `NoteRecent` in `mobile/src/lib/types.ts`.
   - Add a crisp `LayoutGrid` (staggered 2-column Keep-style cards) SVG icon in `mobile/src/components/icons.tsx`.
2. **Standardized compact `Button` & input primitives (`mobile/src/components/ui.tsx`):**
   - Add `size?: "xs" | "sm" | "md"` prop to `Button` (default `"md"` = `h-10 rounded-xl px-3.5 text-sm font-semibold`; `"sm"` = `h-9 rounded-lg px-3 text-sm font-semibold`; `"xs"` = `h-8 rounded-lg px-2.5 text-xs font-semibold`) + `data-ui-button=""` attribute so no button defaults to bloated `h-12` (`48px`).
   - Export `INPUT_CLASS` (`h-9 rounded-lg border border-border-light bg-surface-panel px-2.5 text-[16px] leading-5 text-text-primary placeholder:text-text-muted/70`) for compact single-line inputs.
   - Audit any remaining oversized (`> 40px` height or excessive padding) `<Button>` / `<input>` in `MeetingSetupSheet.tsx`, `NewNoteSheet.tsx`, `ContentSheets.tsx`, etc. so every audited screen passes `mobile-density-audit.spec.ts` cleanly without breaking existing tests.
3. **Google Keep–style 2-column Snapshot Cards view (`mobile/src/notes/NotesBrowser.tsx`):**
   - Add `"cards"` as the middle tab in the compact `Notes view` segmented toggle: **`Tree`** (`TreeIcon`) · **`Cards`** (`LayoutGrid`) · **`Recent`** (`Clock`). Compact sizing: each tab `h-8 w-9` (`32px × 36px`, `tablist` width `~110px`, `h-8`).
   - Persist selected view per space in `localStorage` (`copilot.mobile.notesView.${spaceId}`, defaulting to `"tree"`).
   - Extend search matching (`results`) to also match `n.preview` text so searching finds text visible inside cards.
   - Implement `CardsView` + `KeepCard` (`data-testid="note-card"`, `data-card=""`):
     - **2-column staggered masonry layout** (`-mx-1 flex items-start gap-2 pt-1` with two `min-w-0 flex-1 flex flex-col gap-2` columns — `12px` side margins, `8px` gutter, ~`179px` cards at `390px`).
     - **Chronological balanced placement:** iterate `recent.slice(0, 60)` newest-first and append each card to whichever column has the lower estimated height (ties → left column).
     - **Card anatomy (economic `p-2.5` = `10px` padding, faithful in-order snapshot):**
       - Title: `text-sm font-semibold leading-[18px] text-text-primary line-clamp-2`.
       - Snapshot body (`mt-1.5 relative max-h-[128px] overflow-hidden space-y-1`): renders `note.preview` items strictly in natural document order:
         - `heading`: `text-xs font-semibold leading-[16px] text-text-primary line-clamp-1`
         - `text`: `text-xs leading-[16px] text-text-secondary line-clamp-4 break-words`
         - `check`: compact row with `12px` mini checkbox (`border-border-strong` unchecked / `bg-accent border-accent` checked) + `text-xs leading-[16px]` (`line-through text-text-muted` when checked)
         - `bullet`: compact `•` + `text-xs leading-[16px] text-text-secondary line-clamp-2`
         - `image`: `<img src={apiUrl(item.src)} alt={item.alt} loading="lazy" className="block max-h-[84px] w-full rounded-md bg-surface-panel object-cover" />` right in its natural position (never prioritized/hoisted)
         - `widget`: compact mono chip (`inline-flex items-center rounded border border-border-light bg-surface-panel px-1.5 py-0.5 font-mono text-xs text-text-muted`)
         - Subtle bottom fade (`bg-gradient-to-t from-surface-raised to-transparent h-5`) when content is long enough to clip.
       - Footer (`mt-2 flex flex-wrap items-center gap-1`): project dot (when in a project), up to 3 compact tag chips (`h-5 rounded-full border border-border-light px-1.5 font-mono text-xs text-text-secondary`, `#{t}`), `+N` overflow badge if `> 3` tags, and subtle `draft` mono tag (`text-accent`) when draft.
     - Tap opens note (`draft` → editor, `published` → viewer); long-press (`useLongPress`) opens `ContentSheets` actions; add `data-card=""` to `RecentCard` as well (keeping its compact `p-2.5` padding).
4. **Automated Standardized Padding & Density Audit (`mobile/tests/density.ts`, `mobile/tests/mobile-density-audit.spec.ts`):**
   - `mobile/tests/density.ts`: reads `../../shared/design-tokens.json` (`density.mobile`) and exports `assertCompactDensity(page, screen)` checking every visible `<header>`, `[data-card]`, `[data-ui-button]`, header `<button>`, single-line `<input>`/`<select>`, `<textarea>`, and `12px` font floor, returning detailed diagnostics with element label/testid and actual vs. allowed px values.
   - `mobile/tests/mobile-density-audit.spec.ts`: runs `assertCompactDensity` across Notes **Cards**, Notes Tree, Notes Recent, Note Viewer, Note Draft Editor, Meeting Setup Sheet, New Note Sheet, Tasks List, and Co-Pilot Tab.
5. **Mock fixtures, Cards tests & screenshots (`mobile/tests/fixtures.ts`, `mobile/tests/mobile-notes.spec.ts`):**
   - Add `preview(content, title)` helper matching backend `spaces.note_preview` (used by `Mock.recent()`) plus seed/test notes covering: (a) text-only quick note, (b) checklist + prose note, (c) note starting with an image (`/api/notes/image/rudder.svg?space_id=1`), (d) note with buried image (NOT hoisted), (e) completed meeting note, and (f) whiteboard note.
   - Update toggle width check (`<= 116px`) for 3 compact tabs (`Tree`, `Cards`, `Recent`).
   - Add dedicated `Cards view (Google Keep layout)` tests verifying 2-column side-by-side layout, faithful in-order snapshots (image-first shows `<img>`; buried image is NOT hoisted; checklists render checkboxes; tags and title render; card padding `<= 12px`; zero `/api/local-files/*`), tap-to-open, long-press actions, and view persistence per space across reload.
   - Capture screenshots: `mobile/screenshots/r7-01-notes-cards-view.png` and `mobile/screenshots/r7-02-notes-cards-360.png`.
   - Restore any unrelated regenerated screenshots to `HEAD`, run `npm run typecheck`, `npm run build`, and full `npx playwright test` (including `mobile-density-audit.spec.ts`).
