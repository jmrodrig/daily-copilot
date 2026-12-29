# Implementation Plan — `phase-24-mobile-pwa-chat-share` (Mobile Companion PWA, Milestone 3)

## Goal
Implement **Milestone 3** of the Daily Co-Pilot Mobile Companion PWA in `mobile/` (**strictly `mobile/`-only; zero backend or desktop edits**):
1. **Co-Pilot Streaming Chat** (`Co-Pilot` tab replacing `<Placeholder tab="copilot" />` in `mobile/src/App.tsx`): streaming NDJSON chat, live tool/thought activity, slash prompts, `ask_first` proposed note edit cards with inline diff + approve/reject + `409` conflict handling, chat history sheet synced with Desktop via `GET`/`PUT /api/chat/history`, note-linking, file/photo attachments, and `NoteReferences` wiring (tap conversation → open thread; `+ New` → start linked chat).
2. **PWA Web Share Target Receiver**: `injectManifest` service worker intercepting `POST /m/share` (`multipart/form-data`), saving payload into IndexedDB, redirecting to `/m/?share=<id>`, and presenting `ShareReceiverSheet` to save a link, text, image(s), or PDF as a new note or append to an existing note.

## Mockup References
Located at `C:\Users\designer\.gemini\antigravity\brain\1bbbf3ae-3fb8-4631-94d5-f79602506911\scratch\companion-mockups\unpacked\`:
- `08_6a_Co-Pilot_Chat_edit_approval.html` — Co-Pilot chat thread, context pill, mode/model/effort controls, proposed edit diff card, Approve & Save / Reject.
- `09_6b_Co-Pilot_Slash_menu.html` — Floating `/` slash command menu (`SPACE PROMPTS`) above the composer.
- `10_7a_Share_receiver_Link_new_note.html` — Share receiver sheet, link metadata preview, `Create new note` mode.
- `11_7b_Share_receiver_Images_append.html` — Share receiver sheet, image/file strip, `Add to existing note` mode.

Also follow `docs/COMPANION_APP_DESIGN_BRIEF.md`, `docs/brand/README.md`, and `shared/design-tokens.json` (self-hosted Latin `@fontsource/ibm-plex-sans`, `@fontsource/ibm-plex-mono`, and `katex` — **no external Google Fonts CDN**).

## Hard Constraints & Invariants
1. **Strict scope:** `mobile/`, `mobile/tests/`, and `mobile/screenshots/` only. Zero edits under `backend/`, `desktop/`, or `scripts/`.
2. **No remote server file opening:** zero `/api/local-files/*` calls anywhere in `mobile/`. Server paths (`Y:\…`, `\\server\…`, `file:…`, `smb:…`) render strictly as inert selectable text (via existing `localPaths.ts` / `NoteMarkdown`) and never call `/api/url-metadata`.
3. **No Gantt** views or filters.
4. **Desktop chat compatibility:**
   - Always send `cad_mode: false` on `POST /api/chat/stream`.
   - Omit `reasoning_effort` (or pass `null`) when effort is `"auto"`.
   - Preserve unknown desktop fields on threads and entries (notably `checkins` on assistant entries) verbatim on read-modify-write `PUT /api/chat/history`.
   - Keep `MAX_THREADS = 50` cap strictly on *unlinked* threads; every thread with `linkedNotes.length > 0` is exempt from truncation.
   - Reset any edit (or `checkins` item) left in `status.state === "applying"` back to `{ state: "pending" }` on load.
5. **UI continuity (`CLAUDE.md` §3 #5):** Keep `CopilotTab` mounted (hidden via `hidden` prop when inactive) so active streams survive switching between `Notes`, `Tasks`, and `Co-Pilot`.
6. **Capacitor M4 readiness:** Keep `base: native ? "./" : "/m/"` in `mobile/vite.config.ts`.
7. **Touch targets & viewport:** Minimum `44×44px` tap targets; `16px` minimum input font size (prevent iOS/Android zoom); `visualViewport`-aware composer positioning; `12px` text floor.
8. **Offline honesty:** Disable Send when offline with a clear inline message; never claim edits or uploads succeeded offline.

## Verified Backend API Contracts (Zero Backend Changes)
- `GET /api/models` → `string[]` (default model first).
- `POST /api/models/refresh` → `{ models: string[], ... }`.
- `GET /api/prompts?space_id={id}` → `SavedPrompt[]` (`{ id, command, space_id, description, instruction, whiteboard, created_at }`).
- `POST /api/chat/stream` → `application/x-ndjson`.
  - Body: `{ messages: [{ role, content, attachments }], access_mode, cad_mode: false, space_id, note_path, model?, reasoning_effort }`.
  - NDJSON events: `thought`, `tool_start`, `tool_end`, `text_delta`, `done` (with `response: { reply, proposed_edits, proposed_checkins?, written_paths, tool_calls }`), `error` (`{ detail, status_code }`).
  - Aborting the `fetch` via `AbortController` cancels the server stream.
- `GET /api/chat/history?space_id={id}[&note_path={p}]` → `{ space_id, threads, active_id }`.
- `PUT /api/chat/history` → body `{ space_id, threads, active_id }`.
- `PATCH /api/chat/history/{thread_id}/links` → body `{ space_id, linked_notes }`.
- `POST /api/notes/apply-edit` → body `{ space_id, path, content, frontmatter, base_hash }`; returns `{ path, written }`; returns HTTP `409` if note changed since `base_hash`.
- `POST /api/notes/image` → `multipart/form-data` (`space_id`, `file`); accepts images **and** arbitrary files (PDF, text, etc.) up to server limit; returns `{ url: "/api/notes/image/<name>?space_id=<id>" }`.
- `GET /api/url-metadata?url={u}` → `{ title: string | null }`.
- `POST /api/notes` / `GET /api/notes/file` / `PUT /api/notes/file` — existing note endpoints (reuse `api.ts`, `NewNoteSheet.tsx` helpers `defaultFolder`, `fileStem`).

## Architecture & File Plan

### 1. Data Layer (`mobile/src/lib/chatApi.ts`, `mobile/src/lib/diff.ts`)
- **`mobile/src/lib/diff.ts`**:
  - Pure LCS `diffLines(before: string, after: string): DiffLine[]` (`kind: "same" | "add" | "del"`, matching Desktop `CopilotChat.tsx`), plus folding helper with `CONTEXT_LINES = 3`.
- **`mobile/src/lib/chatApi.ts`**:
  - Export Desktop-compatible types: `AccessMode`, `Effort`, `ChatAttachment`, `ProposedEdit`, `EditStatus`, `Edit`, `ToolCall`, `UsedPrompt`, `ChatEntry`, `ChatThread`, `SavedPrompt`, `ChatHistoryResponse`, `LiveToolCall`, `LiveProgress`, `StreamEvent`.
  - Keep unknown thread/entry fields intact (e.g., `checkins?: unknown[]` and `[key: string]: unknown` pass-through in `sanitizeThread` so mobile never strips Desktop fields on `PUT /api/chat/history`).
  - Match Desktop `localStorage` keys: `copilot.accessMode` (default `"ask_first"`), `copilot_chat_model`, `copilot_reasoning_effort` (default `"auto"`).
  - Match Desktop `COMMAND_RE = /^(\/[a-z0-9][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i` and slash prompt expansion (`rest ? `${instruction}\n\n${rest}` : instruction`) sent to server while rendering the `/command` badge in the user bubble.
  - `MODEL_GROUPS` matching Desktop: **Claude Agent** (`claude-*`, badge `"Local CLI · No API"`), **Gemini Agent** (others, badge `"Gemini API"`).
  - `MAX_THREADS = 50` unlinked cap; linked threads (`(thread.linkedNotes?.length ?? 0) > 0`) exempt.
  - `CHAT_HISTORY_UPDATED = "copilot:chat-history-updated"` event emitter + hook so `NoteReferences` refreshes when mobile chat links/saves/updates a thread.
  - `fetchChatHistory(spaceId, notePath?)`, `saveChatHistory(spaceId, threads, activeId)` (atomic debounced/immediate `PUT`), `updateThreadLinks(spaceId, threadId, linkedNotes)`.
  - `streamChat(payload, onEvent, signal)`: `fetch(apiUrl("/api/chat/stream"), ...)`, UTF-8 `TextDecoder({ stream: true })` line-buffered NDJSON parser (flushing trailing partial line on EOF), throws typed `ApiError` or event error message cleanly.
  - `fetchModels()`, `refreshModels()`, `fetchPrompts(spaceId)`.
  - `applyProposedEdit(spaceId, edit)` → `POST /api/notes/apply-edit` (surfaces `409` conflict distinctly).
  - `uploadChatFile(spaceId, file, opts)`: reuses `downscaleImage` **only** for raster images (`image/jpeg|png|webp|heic|heif`), passes PDFs/other files straight through to `uploadImage` (`POST /api/notes/image` with XHR progress + abort).
  - Note path helpers: `normalizeLinkedPath`, `noteStem`.

### 2. Co-Pilot Tab (`mobile/src/chat/`)
- **`CopilotTab.tsx`** (replaces `<Placeholder tab="copilot" />` in `mobile/src/App.tsx`, always mounted with `hidden={tab !== "copilot"}`):
  - **Top bar inside tab**:
    - Context pill: shows `Context: <note title>` (with clear `×` tap target) or `No note context` → opens `NotePickerSheet` (reusing existing note picker / `matchesKeywords` search). When opening a new unlinked chat right after viewing a note, offer a subtle one-tap suggestion chip for the last opened note (do not silently force-attach unless user tapped `+ New` from `NoteReferences` or chose it).
    - `44×44px` **History** icon button → opens `ChatHistorySheet`.
    - `44×44px` **New chat (`+`)** icon button.
  - **Compact settings row** (clean horizontal strip, horizontally scrollable only if narrow `360px` needs it):
    - **Access Mode** button/sheet: `Read only` | `Ask first` (default) | `Write directly` (subtle danger/amber caution tint when `write_directly` selected).
    - **Model** button/sheet: grouped Claude / Gemini list + `Refresh models` button (`POST /api/models/refresh`).
    - **Effort** button/sheet: `Auto` | `Low` | `Medium` | `High`.
    - All three persisted to `localStorage`.
  - **Message feed**:
    - Dedicated plain-block `scroll-y` container with `overscroll-y-contain` and `[overflow-anchor:none]`, direction-aware `scrollTop` auto-follow (like Desktop `phase-21-fix-chat-scroll` — never `scrollIntoView` inside streaming loop) + floating **Jump to bottom** button when scrolled up.
    - **Empty state**: Ashlar mark, brief copy, and 3–4 tappable slash-prompt starter chips loaded from the space's prompts (gracefully omitted if none).
    - **User bubble**: attachments strip (image thumbnails opening `Lightbox` or file pills), `/command` badge when a saved prompt was used, text.
    - **Assistant bubble**: rendered via existing `NoteMarkdown` (KaTeX math, bounded non-sticky mobile tables, clickable task pills opening `TaskDetailSheet`, clickable note links calling `onOpenNote`, image `Lightbox`, inert dashed server paths); written-notes chips (tappable to open note and refreshing Notes browser); collapsible `AGENT ACTIVITY · N STEPS` summary showing tool calls + thought text; **Proposed Note Edit Cards**.
    - **Live streaming block**: current thought snippet, active tool-call pills (spinner → green check or red X), streaming markdown preview rendered cleanly; Stop button aborts `AbortController` and commits partial text cleanly (never losing what streamed so far).
  - **Proposed Note Edit Cards (`ProposedEditCard.tsx`)**:
    - Eyebrow: `PROPOSED NOTE EDIT` (existing note) or `PROPOSED NEW NOTE` (`previous_content === null`).
    - Diff counts `+N −M` (colored green/red) + mono file path.
    - Scrollable unified diff (`diffLines` with context folding; collapsed to ~14 lines with `Show full diff` / `Collapse` toggle when larger).
    - Actions (`44px` tall): `Approve & Save` (primary brass) + `Reject` (subtle secondary).
    - States:
      - `applying`: inline busy state.
      - `applied`: `Saved · Open note` chip (opens the note; calls `onNoteWritten` to bump Notes browser `version`).
      - `rejected`: muted `Rejected` badge.
      - `error` (distinct `409 Conflict` wording telling user the note changed on disk and to ask Co-Pilot again, with clear status styling).
    - Save updated thread state immediately to `PUT /api/chat/history` when an edit transitions state.
  - **Slash Command Menu (`SlashPromptMenu.tsx`)**:
    - Floating above the composer when input starts with `/` (single token without whitespace, dismissed cleanly when selecting or dismissing): header `SPACE PROMPTS`, `min-h-[56px]` rows with mono `/command` + single-line description.
  - **Composer footer**:
    - Sticks cleanly above the keyboard inside the `visualViewport`-sized app shell.
    - Removable pending attachment chips showing upload progress bar / retry / cancel.
    - `44×44px` **Attach** button opening compact popover: **Take photo** (`capture="environment"`), **Photo library** (`image/*`), **Attach file / PDF** (`application/pdf,text/*,image/*`).
    - Auto-growing `16px` `<textarea>` (capped `max-h-[140px]`).
    - `44×44px` **Send** button (or **Stop** button while streaming); disabled with subtle hint when offline.
- **`ChatHistorySheet.tsx`**:
  - `Sheet` with `All` | `Linked` filter pills, `+ New chat` action, thread list sorted most recent first with linked-note count badge and relative timestamp, per-thread action menu (**Rename**, **Link notes** via multi-note picker sheet, **Delete** with confirm). Updates backend via `PUT /api/chat/history` / `PATCH /api/chat/history/{id}/links` and dispatches `CHAT_HISTORY_UPDATED`.
- **`ChatSettingsSheets.tsx`**:
  - Clean bottom sheets for Access Mode, Model (grouped + Refresh), Effort, and `NotePickerSheet` / multi-note link sheet (reusing `matchesKeywords` search).

### 3. Wire `NoteReferences` & `App.tsx` Navigation
- Add optional/wired callbacks `onOpenChat: (threadId: string) => void` and `onNewChat: (notePath: string) => void` from `App.tsx` → `NoteScreen` → `MobileNoteEditor` → `NoteReferences`.
- In `mobile/src/notes/NoteReferences.tsx`:
  - Replace the M2 placeholder toast (`"Co-Pilot chat on mobile arrives in Milestone 3."`) with `onOpenChat(t.id)`.
  - Add a subtle `+ New` button in the `CONVERSATIONS` subheader calling `onNewChat(notePath)` (starts a fresh thread linked to `notePath` with `context.notePath = notePath` and switches to the `Co-Pilot` tab).
  - Listen for `CHAT_HISTORY_UPDATED` so the note's `CONVERSATIONS` list refreshes automatically after linking/saving in Co-Pilot.
  - Note: in `MobileNoteEditor`, flush pending draft saves before calling `onOpenChat` / `onNewChat` (matching `onOpenNote`).
- In `mobile/src/App.tsx`:
  - Track `lastNotePath` (most recently viewed/edited note in the current space) and `chatCommand` queue/nonce (`{ kind: "open", threadId } | { kind: "new", notePath }`).
  - Pass `hidden={tab !== "copilot"}` to `CopilotTab` (keeping it mounted across tab switches), plus `onOpenNote`, `onOpenTask` (reuse `TaskDetailSheet`), `onNoteWritten` (bumps `version` so `NotesBrowser` refreshes), and `onCloseOverlays` (if opening a chat from a note viewer/editor, close/minimize note stack or switch cleanly to Co-Pilot tab — keeping Back intuitive!).
  - Switching `spaceId` resets chat state cleanly (and clears `lastNotePath`).
  - Handle incoming Web Share payloads (see §4).

### 4. Web Share Target Receiver
- **`mobile/vite.config.ts`**:
  - Switch `VitePWA` to `strategies: "injectManifest"`, `srcDir: "src"`, `filename: "sw.ts"`, `devOptions: { enabled: true, type: "module" }`, keep `base: native ? "./" : "/m/"`, `registerType: "autoUpdate"`, and `injectManifest: { maximumFileSizeToCacheInBytes: 4 * 1024 * 1024, globPatterns: ["**/*.{js,css,html,ico,png,svg,woff,woff2}"] }`.
  - Add `share_target` to `manifest`:
    ```ts
    share_target: {
      action: "/m/share",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [
          { name: "files", accept: ["image/*", "application/pdf", "text/*"] },
        ],
      },
    },
    ```
- **`mobile/src/lib/shareInbox.ts`**:
  - Small zero-dependency IndexedDB queue (`DB = "copilot-share-inbox"`, `STORE = "items"`): `putSharedPayload(payload): Promise<string>`, `takeSharedPayload(id): Promise<SharedPayload | null>` (reads and deletes so reload does not replay), plus `SharedPayload = { id, createdAt, title?, text?, url?, files: { name, type, size, blob }[] }`.
  - Also export a pure `parseShareUrlParams(search: string)` helper supporting `?share=<id>` (SW redirect) as well as fallback GET params (`?url=…`, `?share_url=…`, `?title=…`, `?text=…`) so browser/Playwright/manual testing works cleanly even without an OS share sheet.
- **`mobile/src/sw.ts`**:
  - TypeScript service worker using `workbox-precaching` (`precacheAndRoute`, `cleanupOutdatedCaches`, `createHandlerBoundToURL`) and `workbox-routing` (`NavigationRoute`, `registerRoute`).
  - `self.skipWaiting()` + `clientsClaim()` behavior (`self.addEventListener("activate", ...)`).
  - `NavigationRoute` with `denylist: [/^\/api/, /^\/health/, /^\/m\/share(\/|$)/]`.
  - Intercept `POST` to `/m/share` (matching `url.pathname.endsWith("/share")`): parse `request.formData()`, extract `title`, `text`, `url`, and all `files` entries (reading `File` blobs cleanly), persist via `putSharedPayload(...)`, and return `Response.redirect(`/m/?share=${encodeURIComponent(id)}`, 303)`.
  - Ensure `vite-plugin-pwa` types / `lib: ["WebWorker"]` compile cleanly under `tsc -b` (use a dedicated `tsconfig.sw.json` or triple-slash `/// <reference lib="webworker" />` + `declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: ... }` so DOM types in the app stay clean!).
- **`mobile/src/App.tsx`**:
  - On mount (and `popstate`), check `window.location.search` for `?share=<id>` (calls `takeSharedPayload(id)`) or fallback GET share params (`url` / `share_url` / `title` / `text`). Immediately strip share query params via `window.history.replaceState` so refreshing does not re-open the sheet.
  - Also listen for `window` `copilot:share-payload` CustomEvent (for future Capacitor M4 native Share Intent plugin).
  - Render `<ShareReceiverSheet payload={sharePayload} onClose={...} onSaved={(path) => { setSharePayload(null); setVersion(v => v + 1); openNote(path, false); }} />`.
- **`mobile/src/share/ShareReceiverSheet.tsx`**:
  - Tall `Sheet` with Ashlar mark + **"Share to Daily Co-Pilot"** + `Cancel` button.
  - **Preview card**:
    - Link/text preview: extract first `https?://...` URL from `url` or `text` (never server paths!). Call `GET /api/url-metadata?url=...` and show `✓ title fetched` badge when title arrives (pre-filling Note Title if empty). If `isServerPath(...)`, show plain selectable text and never call `/api/url-metadata`.
    - Files/images preview: horizontal scrollable strip of thumbnails (object URLs created in `useEffect` and strictly **revoked on unmount**!) with filename, human size, and `×` remove button, plus subtle `"Uploaded to content/.assets/"` caption.
  - **Mode toggle**: `Create new note` | `Add to existing note`.
  - **Create new note mode**:
    - Space selector (switches target space cleanly and loads that space's tree/tags).
    - Folder picker (defaults via `defaultFolder(tree)` from `NewNoteSheet.tsx`).
    - Title input (editable, pre-filled from fetched page title / shared title / first filename).
    - Tags editor with autocomplete from space's existing tags.
    - Optional comment textarea (`16px`).
    - Sticky bottom `Create Note & Save` button: uploads any remaining files via `uploadChatFile`, builds markdown (shared link pill / text + embedded images `![name](url)` or file links `[name](url)` + comment), calls `POST /api/notes` then `PUT /api/notes/file` (saving body + tags + `state: "draft"`), handles `409` title collisions gracefully, opens the saved note.
  - **Add to existing note mode**:
    - Space selector.
    - Search input (any-order `matchesKeywords`) + selectable note rows (folder breadcrumb, title, draft pill).
    - Optional comment textarea (`16px`).
    - Sticky bottom `Append to Note` button: uploads files via `uploadChatFile`, fetches target note via `GET /api/notes/file`, appends timestamped/clean section with link/text/files/comment, saves via `PUT /api/notes/file` (preserving existing frontmatter & state), opens the note.

### 5. Tests & Visual Verification
- **`mobile/tests/chatRoutes.ts`** — mock API routes for `/api/models`, `/api/models/refresh`, `/api/prompts`, `/api/chat/history` (GET/PUT/PATCH), `/api/chat/stream` (NDJSON chunks with realistic `thought`, `tool_start`, `tool_end`, `text_delta`, `done`, error, and abort testing), `/api/notes/apply-edit` (`200` and `409`).
- **`mobile/tests/mobile-chat.spec.ts`**:
  - Empty state with starter slash prompt chips.
  - Context pill open/pick/clear + last-opened-note suggestion.
  - Settings sheets: Access mode (`write_directly` caution), grouped Model picker + Refresh, Effort; `localStorage` persistence.
  - Streaming turn: thought + live tool call pills → green check + streamed markdown (`NoteMarkdown` math/tables/inert server path) + collapsible `AGENT ACTIVITY`.
  - Stop button aborts active stream cleanly and keeps streamed text.
  - Slash prompt menu (`/`) filtering, selection, expansion sent to `/api/chat/stream` while displaying `/command` badge.
  - `ask_first` Proposed Edit card: diff render (`+N −M`, expand/collapse >14 lines), `Approve & Save` → `Saved · Open note` + Notes refresh, `Reject`, and `409 Conflict` message.
  - `cad_mode: false` asserted on request payload; `reasoning_effort` omitted/`null` when `"auto"`.
  - Chat History sheet: `All` / `Linked` filter, Rename, Link notes, Delete, unknown desktop fields (`checkins`) preserved across save!
  - Attachments: image + PDF upload progress & chip removal; zero `/api/local-files/*` calls asserted; offline disables Send.
  - Tab-switch continuity: start a slow stream, switch to `Tasks`, switch back to `Co-Pilot` — stream completes without resetting.
- **`mobile/tests/mobile-share.spec.ts`**:
  - Link share via `?url=...` (fallback GET) + `url-metadata` `✓ title fetched` badge + `Create new note` save flow (opens saved note).
  - Server-path share text stays inert and **never** calls `/api/url-metadata`.
  - Multi-image/PDF share via IndexedDB `copilot-share-inbox` (`?share=<id>`) + preview strip + remove item + `Add to existing note` append flow.
  - URL query cleanup after consuming `?share=` / `?url=` (reload does not reopen sheet).
- **Update `mobile/tests/mobile-references.spec.ts`**:
  - Verify tapping a linked conversation opens it in the `Co-Pilot` tab (replacing the M2 toast test).
  - Verify `+ New` in `CONVERSATIONS` starts a fresh linked thread with the note set as context.
- **Screenshots (`mobile/screenshots/`):**
  - `m3-01-chat-empty.png`
  - `m3-02-chat-streaming-activity.png`
  - `m3-03-chat-edit-approval.png`
  - `m3-04-chat-slash-menu.png`
  - `m3-05-chat-history-sheet.png`
  - `m3-06-chat-settings-sheets.png` (or model/mode sheet)
  - `m3-07-share-link-new-note.png`
  - `m3-08-share-images-append.png`
- **Build checks:**
  - `npm run typecheck`
  - `npm run build`
  - Confirm `mobile/dist/manifest.webmanifest` contains `"share_target"` and `mobile/dist/sw.js` exists and includes `/share` handling.
  - `npx playwright test` (full suite green).

## Manual Verification Steps (for Jose, post-implementation)
1. **Desktop & Tailscale access:** Open `https://designer.tailf76a98.ts.net/m/` on your Android phone (and `http://localhost:5173/m/` locally).
2. **Co-Pilot streaming chat:** Tap the `Co-Pilot` tab, pick a Space, check Access mode (`Ask first`), Model, and Effort, type `/` to open the slash menu, send a real question against live Claude/Gemini, verify streaming thoughts/tool calls/markdown render smoothly, and test `Stop` mid-stream.
3. **Proposed edit approval (`Ask first`):** Ask Co-Pilot to append a test line to a test draft note; inspect the `+N −M` diff card, tap **Approve & Save**, confirm **Saved · Open note** opens the updated note (and desktop reflects it too).
4. **History sync & Note References:** Open a note that has a linked conversation, expand `References` → `CONVERSATIONS`, tap the conversation (opens in Co-Pilot), and tap `+ New` (starts a new linked thread with that note as context). Check the thread appears on Desktop too.
5. **Web Share Target:** Uninstall & reinstall (or wait for PWA manifest update + re-add) the installed Co-Pilot PWA on Android so Chrome registers `share_target`. Share a URL from Chrome and two photos from Gallery to **Daily Co-Pilot**; verify `Create new note` fetches the link title and `Add to existing note` uploads images to `content/.assets/` and appends them. (Also testable without reinstall via `https://designer.tailf76a98.ts.net/m/?url=https://example.com`.)
6. **Honest verification note:** Playwright tests mock backend APIs and IndexedDB/GET share entrypoints; real LLM streaming, Android OS share sheet registration, and virtual keyboard overlap still require Jose's live device check.

---

## Feedback Round 1 — Items A–D (`mobile/`-only; zero backend/desktop edits)

### A) Compact bottom chat settings + context pill dropdown arrow padding (`mobile/src/chat/CopilotTab.tsx`)
- Move `role="group" aria-label="Chat settings"` (`mode-button`, `model-button`, `effort-button`) from the top bar down into `[data-testid="composer"]` directly below the `[Attach] [textarea] [Send]` input row (`px-3 pb-2 pt-0`). The top bar holds only the Context pill + History (`Clock`) + New chat (`Plus`).
- Make the three settings buttons compact: `h-8` (`32px`), tighter horizontal padding (`px-2`), `gap-1`, `rounded-lg`, `text-xs` (`12px` floor), `12px` icons (`Warning`, `ChevronDown`). Ensure all three fit cleanly on one row at `360px` without horizontal overflow or clipping.
- Fix the context pill (`data-testid="context-pill"`): render `<span className="flex-none font-mono text-xs text-text-muted">Context:</span>` ONLY when `contextNote` is truthy (removing the dead left gap when empty), and give the button balanced horizontal padding (`pl-3 pr-3` when `!contextNote`, `pl-3 pr-1` when `contextNote` is set) so `<ChevronDown>` is cleanly inset from the right border instead of flush against it.

### B) Note header button to open Co-Pilot with note as context & auto-pin (`mobile/src/notes/NoteScreen.tsx`)
- Confirmed by Jose: show in **both** viewer mode (left of `Edit`) AND draft editor mode (left of `Publish`).
- Add a `44×44px` `<Chat size={20} />` icon button (`aria-label="Ask Co-Pilot about this note"`, `data-testid="note-open-copilot"`) in `NoteScreen.tsx`'s `<header>` immediately to the left of `Edit` (viewer mode) and left of `Publish` (draft edit mode).
- In edit mode, flush unsaved edits first: `void editor.current?.flush().then(() => onNewChat(editor.current?.snapshot().path ?? entry.path))`.
- Calling `onNewChat(path)` opens `Co-Pilot` with `contextNote = normalizeLinkedPath(path)` AND `pendingLinked = [normalizeLinkedPath(path)]`, so sending a turn automatically links/pins the conversation (`linkedNotes: [path]`) to the note (visible in `References → CONVERSATIONS` and `ChatHistorySheet` `Linked` filter).

### C) Open-context-note button inside Context pill (`mobile/src/components/icons.tsx`, `mobile/src/chat/CopilotTab.tsx`)
- Add `ExternalLink` icon (box with top-right arrow) to `mobile/src/components/icons.tsx`.
- Inside the context pill container in `CopilotTab.tsx`, when `contextNote` is set, render an icon button immediately to the left of the `×` clear button: `aria-label={`Open ${noteStem(contextNote)}`}`, `data-testid="open-context-note"`, `flex h-11 w-9 flex-none items-center justify-center text-text-muted active:text-text-primary`, with `<ExternalLink size={16} />` (keep `×` button `h-11 w-9` or `w-10` so title truncation stays generous at `360px`–`390px`).
- Clicking it calls `onOpenNote(contextNote)` (already wired in `App.tsx` with `returnTo: { tab: "copilot" }`, so Back returns directly to Co-Pilot).

### D) Persist note context across page refresh after assistant answers (`mobile/src/lib/chatApi.ts`, `mobile/src/chat/CopilotTab.tsx`)
- Add optional `contextNote?: string | null` to `ChatThread` in `mobile/src/lib/chatApi.ts` (Desktop `CopilotChat.tsx` spreads `...rest` so unknown thread fields are preserved verbatim).
- Export `contextOfThread(thread: ChatThread | null | undefined): string | null`: if `thread.contextNote !== undefined`, return normalized string or `null`; else if `thread.linkedNotes?.length`, return `thread.linkedNotes[0]`; else scan `thread.entries` backwards for the latest user entry whose `context` matches `/^the note (.+)$/` and normalize it.
- In `CopilotTab.tsx`:
  - Track `contextTouchedRef` so incoming `command` (`openChat`/`newChat`) or user selection before initial `pull()` finishes is never clobbered.
  - On initial `pull()` (`first === true`), if an active thread is restored and `!contextTouchedRef.current`, initialize `setContextNote(contextOfThread(restored))`.
  - In `startThread`: save `...(contextNote ? { contextNote: normalizeLinkedPath(contextNote) } : {})` on the created thread.
  - In `sendTurn` (existing thread): persist `contextNote: contextNote ? normalizeLinkedPath(contextNote) : null` on the thread when saving user/assistant updates.
  - Whenever the user changes or clears the context pill (`NotePickerSheet`, suggestion chip, or `×`), update `contextNote` state, mark `contextTouchedRef.current = true`, and if an active thread is open, update `thread.contextNote` on that thread immediately (`mutate(..., true)`).
  - In `openThread(id)`: restore context via `thread.contextNote !== undefined ? (thread.contextNote ? normalizeLinkedPath(thread.contextNote) : null) : (lastNotePath && links.includes(lastNotePath) ? lastNotePath : contextOfThread(thread))`.

### Tests & Screenshots (`mobile/tests/`, `mobile/screenshots/`)
- Update `mobile/tests/mobile-chat.spec.ts`:
  - Update settings button geometry checks for the new compact bottom row (`>= 30px` and `<= 36px` height, positioned inside `composer` below `chat-feed`, zero overflow at `360px`).
  - Assert context pill chevron has symmetrical right inset padding (`>= 10px` from right edge of pill) when empty.
  - Assert `open-context-note` sits inside the context pill to the left of `Clear note context` (`×`), opens the note on click, and Back returns to Co-Pilot.
  - Add reload persistence test: pick a context note manually, send a question, wait for assistant answer, `await page.reload()`, reopen Co-Pilot, and assert `context-pill` STILL shows `Context: <note>`; also test clearing with `×` and reloading keeps `No note context`.
- Add test in `mobile/tests/mobile-references.spec.ts` (or `mobile-chat.spec.ts`) for Item B: tap `note-open-copilot` left of `Edit` (viewer) and left of `Publish` (draft editor), confirm Co-Pilot opens with that note as context, send a turn, assert saved thread has `linkedNotes` containing that note path (auto-pinned), and verify `References → CONVERSATIONS` on the note displays it.
- Capture & inspect updated screenshots: `m3-01-chat-empty.png`, `m3-02-chat-streaming-activity.png`, `m3-03-chat-edit-approval.png`, `m3-10-chat-360.png`, `m3-12-chat-opened-from-note.png`, `m3-13-chat-new-linked.png`, plus new `m3-14-note-header-copilot-btn.png` (viewer header left of `Edit`), `m3-14b-note-editor-copilot-btn.png` (draft editor header left of `Publish`), and `m3-15-chat-context-open-btn.png`.
