# Implementation Plan: Phase 19 — Tracker Features #10, #34, #30, #24

**Task ID:** `phase-19-tracker-items`  
**Git Branch:** `phase-19-tracker-items`  
**Target Roles:**
- **Architect & Reviewer:** Nero (Google Antigravity / Gemini)
- **Implementer:** Jibby (Claude via Claude Code)

---

## 1. Overview & Scope

This implementation plan delivers four user-requested tracker features from `tracker.md`:

1. **Feature #10 — Compact Markdown Editor for Task Comments:**
   Update task comments in `TaskPanel` (both creating new comments and editing existing ones) to use the same compact TipTap markdown editor (`NoteEditor` with `compact`) supporting links, attachments, and images, and render saved comments with full markdown/media/pill support via an extracted, reusable `NoteMarkdown` component.

2. **Feature #34 — Exclude Currently Open Note from Assistant Context:**
   Add a toggle option directly in `CopilotChat` so the user can disregard/exclude the currently open note from assistant context (`note_path` sent to `/api/chat` and `/api/chat/stream`, as well as the `[The user is looking at ...]` prompt hint) while keeping any open task panel context intact.

3. **Feature #30 — Embedded PDFs Directly Within Notes:**
   Allow displaying embedded PDFs inline directly within notes (draft editor, published view, and note history preview) as ```pdf fenced blocks rendered with `pdfjs-dist`, supporting scrolling, page navigation, zoom (`−`, `+`, `100%` Fit, and `Ctrl/Cmd+wheel`), markup stroke/comment overlays, expand-to-lightbox (`MediaLightbox`), open in native viewer, download, height resizing, wide/column width toggle, and converting between a PDF link pill and an embedded PDF block.

4. **Feature #24 — Link Assistant/Copilot Conversations to Notes:**
   Allow linking assistant/copilot conversations (`ChatThread`) to one or more notes (and viewing/managing linked conversations directly from both `CopilotChat` and `NotePage`), with bidirectional navigation, history filtering (`All` vs `This note`), backend query/link endpoints, preservation of linked threads across the rolling 50-thread cap, and automatic path relocation/cleanup when notes or folders are renamed, moved, or deleted.

---

## 2. Critical Rules & Invariants

- **Dev Server Safety Rule:** Dev servers (`uvicorn` on port `8000` and `vite` on port `5173`) MUST remain STOPPED during all file edits, unit tests, and verification builds. Never start or leave dev servers running.
- **Synchronized Docs Rule:** Do NOT edit `GEMINI.md`, `CLAUDE.md`, `docs/AGENT_SETUP.md`, or `docs/AGENT-SETUP.md`.
- **Untracked / Generated Files Rule:** Do NOT touch, delete, or commit `docs/ASSISTANT_ARCHITECTURE.md` or `desktop/dev-dist/sw.js`. Never use `git add -A`.
- **Branch Invariant:** Work ONLY on branch `phase-19-tracker-items`. Never commit to or merge into `main`.
- **Backward Compatibility:**
  - Existing plain-text task comments must render cleanly through `NoteMarkdown`.
  - Existing `chat_history.json` files without `linkedNotes` must load seamlessly without migration errors; `GET /api/chat/history` without `note_path` keeps returning all threads.
  - Existing inline PDF attachment links in notes continue to open in `MediaLightbox` on click; embedding is additive (via toolbar button, `/pdf` slash command, or `"Embed"` action in the PDF link bubble menu).

---

## 3. Detailed Technical Design

### Feature #10: Compact Markdown Editor for Task Comments

#### 3.1 Extract Reusable `desktop/src/components/NoteMarkdown.tsx`
Move the read-only markdown rendering pipeline out of `desktop/src/pages/NotePage.tsx` into a dedicated component module `desktop/src/components/NoteMarkdown.tsx`:
- Move `NoteMarkdown`, `NoteImage`, `noteUrlTransform`, `notePre`, `NOTE_COMPONENTS`, `PREVIEW_COMPONENTS`, `LocalFileLink`, `PdfLink`, `SpreadsheetLink`, and `TaskPillLink` into `NoteMarkdown.tsx`.
- Export:
  ```typescript
  export default function NoteMarkdown({
    content,
    preview = false,
    compact = false,
    spaceId,
  }: {
    content: string;
    preview?: boolean;
    compact?: boolean;
    spaceId?: number;
  })
  ```
- Provide `spaceId` via a lightweight React context (`MarkdownSpaceContext`) so `TaskPillLink` and `a` (`kind === "note"`) resolve against the passed `spaceId` when rendered outside `/note` (e.g., inside `TaskPanel` on `/tasks/*` or `/triage`), falling back to `?space=` URL param and `activeSpaceId`.
- When `compact` is `true`, render `<div className="note-body note-body-compact markdown text-[14px] leading-relaxed text-text-secondary" onCopy={copyCleanSelection}>` (instead of `<article className="note-body markdown text-[16px] ...">`).
- In `notePre`: wire `fence("pdf")` to `<PdfBlockView value={text()} editable={false} compact={compact} />` (Feature #30 integration; pass `compact` cleanly through a component factory or context).
- Update `desktop/src/pages/NotePage.tsx` to import `NoteMarkdown` from `../components/NoteMarkdown` and remove the moved helper definitions/unused imports (`Markdown`, `rehypeKatex`, `rehypeRaw`, `rehypeSanitize`, `remarkGfm`, `remarkMath`, etc. that are no longer needed directly in `NotePage.tsx`).

#### 3.2 Enhance `desktop/src/components/NoteEditor.tsx`
Add optional props for compact embedded editors (like task comments):
- `onSubmit?: () => void`: handled in `editorProps.handleKeyDown` on `(event.ctrlKey || event.metaKey) && event.key === "Enter"` (when `!slashMenuRef.current`), calling `event.preventDefault()` and `onSubmitRef.current?.()` and returning `true`.
- `onCancel?: () => void`: handled in `editorProps.handleKeyDown` on `event.key === "Escape"` (when `!panelRef.current && !slashMenuRef.current`), calling `onCancelRef.current?.()` so callers can cancel comment edits while still letting Escape close the slash menu or link/task popover first.
- `onUploadingChange?: (uploading: boolean) => void`: notified via `useEffect(() => { onUploadingChangeRef.current?.(uploads > 0); }, [uploads])`.
- `placeholder?: string`: implement a lightweight `PlaceholderExtension` ProseMirror `Plugin` using `Decoration.node(0, firstChild.nodeSize, { class: "is-editor-empty", "data-placeholder": placeholder })` when the document consists of a single empty paragraph and `placeholder` is non-empty.
- `minHeightClass?: string`: defaults to `"min-h-24"` when `compact` is `true` (allows `"min-h-16"` for comments).
- `autoFocus?: boolean`: in `onCreate`, if `autoFocus` is `true`, focus the editor at `"end"`.
- `ariaLabel?: string`: applied to `editorProps.attributes["aria-label"]` when provided.
- Keep `slashMenuRef` and `panelRef` synchronized to `slashMenu` and `panel` state so `handleKeyDown` reads up-to-date values.
- In `compact` mode:
  - Include `note-body-compact` alongside `note-body markdown` in `editorProps.attributes.class` (using `text-[14px]`).
  - Omit `sticky top-0 z-10` on `Toolbar` when `compact` is `true` (keeping `sticky top-0 z-10` when `!compact`) so multiple comment/description editors inside `TaskPanel`'s scrollable container do not overlap each other's sticky toolbars.

#### 3.3 Compact Styling & Placeholder in `desktop/src/index.css`
Add styles for compact markdown containers and editor placeholders:
- `.note-body-compact > * { @apply mx-0 max-w-none; }`
- `.note-body-compact p { @apply my-1.5; }`
- `.note-body-compact > :first-child { @apply mt-0; }`
- `.note-body-compact > :last-child { @apply mb-0; }`
- Compact headings: `h1` (`mt-3 text-lg`), `h2` (`mt-2.5 text-base`), `h3` (`mt-2 text-sm`), `h4, h5, h6` (`mt-1.5 text-sm`).
- `.note-body-compact img { @apply my-1.5; }`
- Placeholder CSS:
  ```css
  .ProseMirror p.is-editor-empty:first-child::before {
    content: attr(data-placeholder);
    @apply pointer-events-none float-left h-0 text-text-muted;
  }
  ```

#### 3.4 Update `desktop/src/components/TaskPanel.tsx`
- Add helper `hasMarkdownContent(md: string): boolean` returning `md.replace(/&nbsp;/g, "").trim().length > 0`.
- In `Comments`:
  - Track `const [composerKey, setComposerKey] = useState(0)` and `const [uploading, setUploading] = useState(false)`.
  - Replace the `<textarea>` composer with:
    ```tsx
    <NoteEditor
      key={`new-${task.id}-${composerKey}`}
      spaceId={task.space_id}
      value={text}
      onChange={setText}
      onSave={() => void post()}
      onSubmit={() => void post()}
      onUploadingChange={setUploading}
      disabled={posting}
      compact
      minHeightClass="min-h-16"
      placeholder="Write a comment… (Ctrl+Enter to post)"
      ariaLabel="New comment"
    />
    ```
  - Note: TipTap parses `value` once on mount, so on a successful `post()`, reset `setText("")` AND `setComposerKey((k) => k + 1)` to clear the editor cleanly.
  - Disable the `"Comment"` submit button when `posting || uploading || !hasMarkdownContent(text)`.
- In `CommentItem`:
  - Accept `spaceId: number` prop from `Comments`.
  - View mode: render `<div className="mt-1.5"><NoteMarkdown content={comment.text} spaceId={spaceId} compact /></div>`.
  - Edit mode: track `saving` and `uploading` states and `editKey`; replace the `<textarea>` with `<NoteEditor key={\`edit-${comment.id}-${editKey}\`} spaceId={spaceId} value={draft} onChange={setDraft} onSave={() => void commit()} onSubmit={() => void commit()} onCancel={() => setEditing(false)} onUploadingChange={setUploading} disabled={saving} compact autoFocus minHeightClass="min-h-16" ariaLabel="Edit comment" />`.
  - Disable Save when `saving || uploading || !hasMarkdownContent(draft)`.
- Remove obsolete `CommentText`, `pasteLink`, and unused imports in `TaskPanel.tsx`.

#### 3.5 Backend Schema & Tests (`backend/schemas.py`, `backend/tests/test_task_mgmt.py`)
- In `backend/schemas.py`, increase `TaskCommentIn.text` `max_length` from `10_000` to `50_000` to support rich markdown comments containing tables, image embeds, and attachment pills.
- In `backend/tests/test_task_mgmt.py`, add a test verifying markdown comments containing images (`/api/notes/image/...`), attachment links, and reference pills (`ref:note`, `ref:url`) persist and edit cleanly via `POST /api/tasks/{id}/comments` and `PATCH /api/tasks/{id}/comments/{comment_id}`.

---

### Feature #34: Exclude Currently Open Note from Assistant Context

#### 3.6 Update `desktop/src/components/CopilotChat.tsx`
- Extend `pageContext(location, spaceId)` return type to:
  `{ label: string; hint: string | null; notePath: string | null; isNote: boolean; noteName: string | null }`
  where on `/note` with a non-empty `path`:
  - `isNote` is `true` (and `noteName` is the filename stem or `"Note"` / `"<name> template"`).
  - For templates (`root=templates`), `notePath` remains `null` (templates already aren't sent as `note_path`), while `hint` still describes the template if not excluded.
- Extract `openTaskId(location)` cleanly so task panel context (`?taskId=`) and open note context are independent:
  - `const taskId = openTaskId(location);`
  - `const rawContext = pageContext(location, spaceId);`
- Add state:
  ```typescript
  const [excludeOpenNote, setExcludeOpenNote] = useState(false);
  ```
  (Default `false` so existing behavior is preserved unless the user toggles exclusion; persists across navigation while chat stays mounted so users can exclude open notes during a general chat.)
- Derive `effectiveContext`:
  - When `rawContext.isNote && excludeOpenNote`:
    - `notePath: null` (ensures `POST /api/chat/stream` sends `note_path: null`, so `backend/agent.py` `space_context` does NOT inject the open note's project tasks or note-linked tasks).
    - `hint: taskId !== null ? \`task #${taskId} (open in the task panel)\` : null` (ensures `historyContent` omits `[The user is looking at the note ...]`).
    - `label: taskId !== null ? \`Task #${taskId}\` : "General"`.
  - Otherwise: combines `rawContext` and `taskId` identically to current `withTask` behavior.
- Update the context chip row in the composer (lines ~1542–1546):
  - Keep `<span className="chip !px-2 !py-0.5 !text-[10px]">Space: {space?.name ?? "…"}</span>`.
  - When `rawContext.isNote`:
    - If `!excludeOpenNote`: render an interactive chip showing `Note: {rawContext.noteName}` with an inline `×` toggle button (`data-testid="exclude-note-context"`, `aria-label={\`Exclude ${rawContext.noteName} from chat context\`}`, `title="Exclude currently open note from assistant context"`) that sets `setExcludeOpenNote(true)`.
    - If `excludeOpenNote`: render a dashed, muted toggle button chip (`data-testid="include-note-context"`, `aria-pressed={true}`, `aria-label={\`Include ${rawContext.noteName} in chat context\`}`, `title="Currently open note is excluded from assistant context — click to include it again"`) displaying `<span className="line-through opacity-75">{rawContext.noteName}</span>` + `<span className="text-accent">excluded · +</span>` that sets `setExcludeOpenNote(false)`.
    - If `taskId !== null`, also render `<span className="chip !px-2 !py-0.5 !text-[10px]">Context: Task #{taskId}</span>` beside it.
  - When `!rawContext.isNote`: keep `<span className="chip !px-2 !py-0.5 !text-[10px]">Context: {effectiveContext.label}</span>`.
  - Keep `<span className="chip !px-2 !py-0.5 !text-[10px]">{MODE_CHIP[mode]}</span>`.
- Ensure `send()` uses `effectiveContext.hint` on the created `Entry` and `effectiveContext.notePath` in the `POST /api/chat/stream` request body.

#### 3.7 Backend Context Test (`backend/tests/test_agent.py`)
- Add a test in `backend/tests/test_agent.py` verifying that `agent.space_context(space_id, note_path=None)` omits the open note's project tasks block and linked tasks block that `agent.space_context(space_id, note_path=...)` includes.

---

### Feature #30: Embedded PDFs Directly Within Notes

#### 3.8 Markdown Block Node (`desktop/src/components/noteFormatting.ts`)
- Export `EMPTY_PDF_JSON = "{}"` and `PDF_FENCE = /^ {0,3}```pdf[ \t]*\n([\s\S]*?)\n? {0,3}```[ \t]*(?:\n+|$)/`.
- Export `PdfBlock = Node.create({ ... })` mirroring `SpreadsheetBlock`:
  - `name: "pdf"`, `group: "block"`, `atom: true`, `selectable: true`, `draggable: false`.
  - `data` attribute (`default: EMPTY_PDF_JSON`, `data-pdf` HTML attr).
  - Custom block `markdownTokenizer` (`name: "pdf"`, `level: "block"`, `start: (src) => src.indexOf("\`\`\`pdf")`).
  - `parseMarkdown` creates node `"pdf"` with `{ data: (token.text as string | undefined) || EMPTY_PDF_JSON }`.
  - `renderMarkdown` serializes `data` on a single line replacing `\r?\n` with `" "` and backticks `` ` `` with `\\u0060`, wrapped in ```` ```pdf\n...\n``` ````.
- Update module docstring in `noteFormatting.ts` concisely if helpful.

#### 3.9 New Component `desktop/src/components/PdfWidget.tsx`
Create `desktop/src/components/PdfWidget.tsx` reusing helpers from `markupCore.ts`, `MediaLightbox.tsx`, `markupUi.tsx`, `WhiteboardWidget.tsx`, and `noteFormatting.ts`:
- Export `PdfIcon({ size = 16 }: { size?: number })` (clean 16×16 PDF document SVG icon).
- Export `PdfEmbedData = { src: string; title?: string; height?: number; width?: number }`.
- Constants: `DEFAULT_PDF_HEIGHT = 560`, `COMPACT_PDF_HEIGHT = 340`, `MIN_PDF_HEIGHT = 260`, `MAX_PDF_HEIGHT = 1200`, `PDF_MIN_ZOOM = 0.5`, `PDF_MAX_ZOOM = 3`, `PDF_ZOOM_STEP = 1.2`.
- Safe URL helper `isSafePdfSrc(src: string): boolean` allowing relative `/...` paths and `http:` / `https:` URLs (rejecting `javascript:`, `data:`, etc.).
- Export `parsePdfBlock(json: string): { kind: "pdf"; data: PdfEmbedData } | { kind: "empty" }`:
  - Parses JSON safely; validates `src` with `isSafePdfSrc`.
  - Validates optional `height` clamped to `[MIN_PDF_HEIGHT, MAX_PDF_HEIGHT]` and optional `width` via `mediaWidth(obj.width)`.
- `PdfPicker` (when `kind === "empty"` and `editable`):
  - Lists PDFs already attached in the current note (`notePdfs(doc)`), plus an `"Upload PDF"` button (`accept=".pdf,application/pdf"`, uploading via `uploadFile(spaceId, file)`) and `"Remove"`.
- `PdfInlineViewer` (when `kind === "pdf"`):
  - **PDF Loading & Lifecycle:** Uses `loadPdf(data.src)` from `markupCore.ts`; destroys `PDFDocumentLoadingTask` in cleanup on unmount or `src` change. Measures all pages via `pdfPage.getViewport({ scale: PDF_SCALE })` into `PageMetrics[]` (`{ width, height }`).
  - **Markup Sidecar Overlay:** When `markupUrlOf(data.src)` is non-null, fetches `<MediaMarkup>` via `getJson` (re-fetching whenever `markupVersion` bumps after closing `MediaLightbox`). Renders read-only stroke canvases (`drawStrokes`) and expandable `<CommentPin>`s on each page.
  - **Responsive Sizing & Zoom:** Observes the scroll viewport's width via `ResizeObserver`; fits pages cleanly inside the container width (`baseScale = Math.min(1.5, Math.max(0.25, (stageWidth - 24) / page.width))`) multiplied by `zoom` (`0.5` to `3.0`, default `1.0`).
  - **Scrolling & Virtualized Rendering:**
    - Normal mouse wheel scrolls vertically through pages inside the bounded container (`height: data.height ?? defaultHeight`, `overflow-auto`).
    - `Ctrl/Cmd + wheel` over the container prevents page zoom (`passive: false`) and adjusts `zoom`.
    - Tracks `scrollTop` and `clientHeight` to compute `currentPage` (1-based) and only renders `InlinePdfPage` canvases for pages within a generous buffer around the visible viewport (`isNearViewport`), showing lightweight blank page placeholders for far-away pages.
    - `InlinePdfPage` renders via an offscreen canvas (`MAX_CANVAS_SIDE` / `MAX_CANVAS_AREA` clamped) then copies to the displayed canvas, cancelling any active `RenderTask` on unmount/rescale.
  - **Header Toolbar (`print:hidden`):**
    - Left: `<PdfIcon />` + display title (`data.title` or decoded filename from `src`).
    - Center: Page controls (`‹`, `{currentPage} / {numPages}`, `›` calling smooth `scrollTo` to the page wrapper) when `numPages > 1`; Zoom controls (`−`, `{Math.round(zoom * 100)}%` clickable to reset to `100%`, `+`).
    - Right:
      - When `editable && !compact && onChange`: Wide/Normal width toggle button (toggles `width: 140` vs `undefined`; applies `note-media` styling `--media-scale: width / 100` when set, breaking out of the text column like resized tables/images).
      - Expand / Markup button (`EXPAND_ICON`): opens `<MediaLightbox src={data.src} title={displayTitle} editable={editable} onClose={() => { setLightbox(false); setMarkupVersion((v) => v + 1); }} />`.
      - When `isAttachmentHref(data.src)`: Open in default app button (`OPEN_ICON`, posting to `${path}/open${query}` just like `workbookStore.openInNativeApp`).
      - Download link (`<a href={data.src} download={displayTitle || true}>`).
      - When `editable && onCollapseToLink`: `"Show as link"` button to turn the block back into a PDF link pill.
      - When `editable && onRemove`: Remove button (`TRASH_ICON`).
  - **Height Resize Handle (when `editable`, `print:hidden`):**
    - Pointer-drag handle along the bottom edge (`cursor-ns-resize`) dragging height live between `MIN_PDF_HEIGHT` and `MAX_PDF_HEIGHT` and saving `height` into node `data` on `pointerup`.
  - **Loading / Error States:** Clean `"Loading PDF…"` indicator and error fallback with a direct download link.
- Export `PdfBlockView` and `PdfNode`:
  - `PdfNode = PdfBlock.extend<PdfNodeOptions>({ addOptions() { return { spaceId: undefined, compact: false }; }, addNodeView() { return ReactNodeViewRenderer(PdfNodeView, { stopEvent: () => true }); } })`.
  - In `PdfNodeView`, pass `attachments = notePdfs(doc)` when empty, and `onCollapseToLink` which replaces the `pdf` node at `getPos()` with a paragraph containing the link `[title](src)` in a transaction marked with `.setMeta(WIDGET_REMOVAL_CONFIRMED, true)` so `WidgetRemovalGuard` does not prompt when switching back to a link.

#### 3.10 Wire Embedded PDFs into Editor, Slash Commands, Removal Guard, Read-Only View
- `desktop/src/components/NoteEditor.tsx`:
  - Register `PdfNode.configure({ spaceId, compact })` in `useEditor` extensions.
  - Add `"Embed PDF"` `ToolButton` (`<PdfIcon />`) in `Toolbar` right after the spreadsheet button.
  - Handle `item.id === "pdf"` in `slashPickRef.current`: delete the slash range and insert `{ type: "pdf", attrs: { data: EMPTY_PDF_JSON } }`.
  - In `BubbleMenuWrapper`: when `link.editable && isAttachmentHref(link.href) && isPdfUrl(link.href)`, add an `"Embed"` button next to `"Open"` and `"Remove"` that replaces the link (replacing the whole paragraph if the link is the paragraph's sole non-whitespace content, or removing the link text and inserting the `pdf` node immediately after the enclosing block) with `{ type: "pdf", attrs: { data: JSON.stringify({ src: link.href, title: name }) } }`.
- `desktop/src/components/slashCommand.tsx`:
  - Add `"pdf"` to `SlashItem["id"]`, `SlashItem["icon"]`, `SLASH_ITEMS` (`{ id: "pdf", title: "PDF", description: "Embed a PDF directly in the note", icon: "pdf", keywords: ["pdf", "document", "embed", "viewer"] }`), and `SlashMenu` icon rendering (`<PdfIcon size={15} />`).
- `desktop/src/extensions/WidgetRemovalGuard.ts` & `desktop/src/components/WidgetRemovalDialog.tsx`:
  - Add `{ type: "pdf"; id: string }` to `WidgetRemoval`.
  - Track `pdfs: number[]` in `widgets(doc)` and `widgetRemoval(...)` alongside `whiteboards` and `spreadsheets`.
  - Add `"pdf"` wording in `WidgetRemovalDialog.tsx`:
    - `title`: `"Remove embedded PDF?"`
    - `text`: `"This embedded PDF will be removed from the note (the PDF file stays attached to the space). Do you want to proceed?"`
    - `remove`: `"Remove"`
- `desktop/src/components/NoteMarkdown.tsx`:
  - Render `if (fence("pdf")) return <PdfBlockView value={text()} editable={false} compact={compact} />;` in `notePre`.

---

### Feature #24: Link Assistant/Copilot Conversations to Notes

#### 3.11 Backend API & Note Lifecycle Hooks (`backend/schemas.py`, `backend/main.py`, `backend/spaces.py`)
- **`backend/schemas.py`:**
  - Add `ChatThreadLinksUpdate(BaseModel)`:
    ```python
    class ChatThreadLinksUpdate(BaseModel):
        """`PATCH /api/chat/history/{thread_id}/links`: replace a conversation's linked notes."""

        space_id: int
        linked_notes: list[str] = Field(default_factory=list)
    ```
- **`backend/main.py`:**
  - Update `GET /api/chat/history`:
    - Add optional query parameter `note_path: str | None = None`.
    - Helper `_norm_note_path(path: str) -> str`: `path.strip().lstrip("/").replace("\\", "/")`.
    - When `note_path` is provided (and non-blank), filter returned `threads` to those where `isinstance(t, dict)` and `isinstance(t.get("linkedNotes"), list)` and `_norm_note_path(note_path)` is present among normalized strings in `t["linkedNotes"]`.
  - Add `PATCH /api/chat/history/{thread_id}/links`:
    - Validates `_space_id_or_404(db, payload.space_id)`.
    - Validates/normalizes every non-blank path in `payload.linked_notes` through `_link_path(root, p)` (raises 400 if a note does not exist or escapes `content/`), deduplicating while preserving order.
    - Reads `<space_dir>/chat_history.json` (returns 404 if missing or if `thread_id` is not found among `threads`).
    - Updates `thread["linkedNotes"] = cleaned` and `thread["updatedAt"] = max(int(time.time() * 1000), int(thread.get("updatedAt") or 0) + 1)`.
    - Writes `chat_history.json` atomically via temp file + `os.replace` and returns the updated thread dict.
- **`backend/spaces.py`:**
  - Add `_update_chat_history_paths(space_id: int, transform: Callable[[str], str | None]) -> None`:
    - Checks `history_file = space_dir(space_id) / "chat_history.json"`. If absent or invalid JSON, returns silently.
    - Iterates `data["threads"]`; for each thread dict with a `linkedNotes` list, maps each string path through `transform` (skipping `None`/blanks, deduplicating while preserving order).
    - If `linkedNotes` changed for a thread, updates `thread["linkedNotes"] = updated` and sets `thread["updatedAt"] = max(int(time.time() * 1000), int(thread.get("updatedAt") or 0) + 1)` so client `mergeThreads` always adopts the server's relocated/unlinked path.
    - If any thread changed, writes atomically via sibling temp file + `os.replace`.
  - Call `_update_chat_history_paths` inside:
    - `spaces.relocate(db, space_id, old, new)` (replacing `p` where `_under(p, old)` with `new + p[len(old):]`).
    - `spaces.forget(db, space_id, path)` (removing `p` where `_under(p, path)`).
- **Backend Tests (`backend/tests/test_chat_history.py`):**
  - Test saving and reading `linkedNotes` on threads via `PUT`/`GET /api/chat/history`.
  - Test `GET /api/chat/history?space_id=1&note_path=...` filtering.
  - Test `PATCH /api/chat/history/{thread_id}/links` (linking, deduplication, unlinking, 400 for missing note, 404 for unknown thread).
  - Test note rename (`POST /api/content/rename` and `PUT /api/notes/file` title change), folder move (`POST /api/content/move`), and note/folder deletion (`DELETE /api/content`) automatically update/remove `linkedNotes` in `chat_history.json` and bump `updatedAt`.

#### 3.12 Shared Frontend Chat Events (`desktop/src/lib/chat.ts`, new)
Create `desktop/src/lib/chat.ts` mirroring `desktop/src/lib/notes.ts` (using `window.dispatchEvent` + `BroadcastChannel("copilot:chat")` so main and popout windows stay synchronized):
- `CHAT_HISTORY_UPDATED` & `notifyChatHistoryUpdated(spaceId: number)`
- `CHAT_OPEN_THREAD` & `openChatThread(spaceId: number, threadId: string)`
- `CHAT_START_LINKED` & `startLinkedChat(spaceId: number, notePath: string)`
- `CHAT_SET_THREAD_LINK` & `setChatThreadLink(spaceId: number, threadId: string, notePath: string, action: "link" | "unlink")`
- `CHAT_NOTE_RELOCATED` & `notifyChatNoteRelocated(spaceId: number, oldPath: string, newPath: string | null)`

#### 3.13 Update `desktop/src/components/Layout.tsx`
- Subscribe to `CHAT_OPEN_THREAD` and `CHAT_START_LINKED` alongside `CHAT_PROMPT` to expand the Co-Pilot drawer (`setChatOpen(true)`) whenever a user clicks a linked conversation or `"New chat"` on a note.

#### 3.14 Update `desktop/src/components/CopilotChat.tsx`
- Extend `ChatThread`:
  ```typescript
  type ChatThread = {
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    entries: Entry[];
    linkedNotes?: string[];
  };
  ```
- Update `sanitizeThread`: normalize and deduplicate `linkedNotes` if present (`Array.isArray(thread.linkedNotes)`).
- Update `sortThreads(threads: ChatThread[])`:
  - Keep ALL threads that have `linkedNotes && linkedNotes.length > 0` sorted by `updatedAt` descending (never drop linked conversations when pruning unlinked history to `MAX_THREADS = 50`).
- Add `pendingLinkedNotes` state (`string[]`) for linking notes before the first message of a blank new chat is sent:
  - `startThread(first, linkedNotes)` sets `linkedNotes` when non-empty.
  - `startNewChat()` and space changes reset `pendingLinkedNotes` to `[]`.
- Add `setThreadNoteLink(threadId: string, path: string, action: "link" | "unlink")` and `toggleActiveNoteLink(path: string)`:
  - Updates `history` (or `pendingLinkedNotes` if no active thread yet), bumps `updatedAt = Date.now()`, saves immediately to `localStorage`, cancels any pending debounce timer and pushes immediately via `pushRemoteHistory(nextHistory)` (or waits cleanly), and calls `notifyChatHistoryUpdated(spaceId)` so `NotePage` refreshes immediately without racing against the 1s debounce.
  - Also call `notifyChatHistoryUpdated(spaceId)` when `startThread`, `updateThread`, or `deleteThread` modifies a thread with `linkedNotes`.
- **UI in `CopilotChat.tsx`:**
  1. **Link Note Button & Popover (in chat header next to History):**
     - `HeaderButton` (`LinkNoteIcon`, `aria-label="Link to note"`) with a subtle accent dot badge when `activeLinkedNotes.length > 0`.
     - Clicking opens a `<Popover>` (`w-72`):
       - If viewing a non-template note in this space (`rawContext.notePath`) not yet linked: a prominent 1-click button `"Link current note: <noteName>"`.
       - Search input filtering `/api/notes?space_id=${spaceId}` (fetched when opened), showing notes in the space with checkmarks indicating linked status; clicking toggles link/unlink.
  2. **Linked Notes Bar (directly below the chat header when `activeLinkedNotes.length > 0`):**
     - Compact flex-wrap strip displaying `"Linked:"` and clickable chips (`<Link to={notePath(spaceId, p)}>`) with note icon + display stem (`title={p}`) + `×` unlink button.
  3. **Chat History Popover Enhancements:**
     - When viewing a note (`rawContext.notePath`), show a compact segmented filter (`All (N)` | `This note (M)`) at the top of the History popover.
     - In `ThreadItem`, if `thread.linkedNotes?.length`, display a subtle note badge (`<noteName>` or `<noteName> +K`).
- **Event Subscriptions in `CopilotChat.tsx`:**
  - `CHAT_OPEN_THREAD`: if `spaceId` matches, switch `activeId` to `threadId` (or pull remote history first if the thread isn't in local memory yet, e.g., created in another window).
  - `CHAT_START_LINKED`: if `spaceId` matches and not `sending`, start a new blank chat with `pendingLinkedNotes = [notePath]` and focus the input.
  - `CHAT_SET_THREAD_LINK`: if `spaceId` matches, apply `setThreadNoteLink(threadId, notePath, action)` cleanly inside `CopilotChat` so React state + `localStorage` + remote sync stay authoritative.
  - `CHAT_NOTE_RELOCATED`: update matching paths in `history.threads` and `pendingLinkedNotes` (replacing `oldPath` / `oldPath/...` with `newPath`, or removing if `newPath === null`) so local memory never reverts a backend rename/delete.

#### 3.15 Update `desktop/src/pages/NotePage.tsx` & `desktop/src/components/Sidebar.tsx`
- **`desktop/src/pages/NotePage.tsx`:**
  - Add `<LinkedChats spaceId={spaceId} notePath={path} />` inside `details` (rendered when `!isTemplate` and inside a `print:hidden` wrapper so notes print cleanly without app chrome):
    - Fetches linked threads via `GET /api/chat/history?space_id=${spaceId}&note_path=${encodeURIComponent(path)}` and reloads whenever `path`, `spaceId`, or `CHAT_HISTORY_UPDATED` fires.
    - When `linkedThreads.length > 0`: renders a section matching `LinkedTasks` (`LINKED CONVERSATIONS (N)` header with `New chat` and `+ Link` actions; each row shows thread title button calling `openChatThread(spaceId, t.id)`, message count + relative time, and `×` unlink button calling `setChatThreadLink(spaceId, t.id, path, "unlink")` + fallback `PATCH /api/chat/history/${t.id}/links` if needed).
    - When `linkedThreads.length === 0`: renders a clean inline bar with `+ Link chat` (opens popover listing existing unlinked threads in the space to link, plus `"Start new linked chat"` calling `startLinkedChat(spaceId, path)`).
  - In `save()`, when `saved.path !== path`, call `notifyChatNoteRelocated(spaceId, path, saved.path)` and `notifyChatHistoryUpdated(spaceId)`.
- **`desktop/src/components/Sidebar.tsx`:**
  - In `followMove(from, to)`: call `notifyChatNoteRelocated(spaceId, from, to)` and `notifyChatHistoryUpdated(spaceId)`.
  - In `deleteItem`: after deletion succeeds, call `notifyChatNoteRelocated(spaceId, path, null)` and `notifyChatHistoryUpdated(spaceId)`.

---

## 4. File Summary

### Modified / New Backend Files
1. `backend/schemas.py` — raise `TaskCommentIn.text` `max_length` to `50_000`; add `ChatThreadLinksUpdate`.
2. `backend/main.py` — add `note_path` filter to `GET /api/chat/history`; add `PATCH /api/chat/history/{thread_id}/links`.
3. `backend/spaces.py` — add `_update_chat_history_paths`; call in `relocate` and `forget`.
4. `backend/tests/test_task_mgmt.py` — test markdown task comments with images, attachment links, and reference pills.
5. `backend/tests/test_agent.py` — test `space_context` with `note_path=None` excludes open note/project context.
6. `backend/tests/test_chat_history.py` — test `linkedNotes` persistence, filtering, link PATCH validation, and relocation/unlinking on rename/move/delete.

### Modified / New Frontend Files
7. `desktop/src/components/NoteMarkdown.tsx` *(new)* — extracted reusable markdown renderer with `compact`, `preview`, `spaceId`, and inline `PdfBlockView`.
8. `desktop/src/components/PdfWidget.tsx` *(new)* — inline PDF block viewer/picker/node view with `pdfjs-dist`, scrolling, page nav, zoom, markup overlay, lightbox, native open, download, width toggle, height drag-resize, and collapse-to-link.
9. `desktop/src/lib/chat.ts` *(new)* — typed custom events & `BroadcastChannel` sync for linked chats.
10. `desktop/src/components/noteFormatting.ts` — add `EMPTY_PDF_JSON`, `PDF_FENCE`, `PdfBlock`.
11. `desktop/src/components/NoteEditor.tsx` — add `onSubmit`, `onCancel`, `onUploadingChange`, `placeholder`, `minHeightClass`, `autoFocus`, `ariaLabel`, non-sticky compact toolbar, `PdfNode`, toolbar PDF embed button, and PDF link bubble `"Embed"` button.
12. `desktop/src/components/slashCommand.tsx` — add `/pdf` slash command.
13. `desktop/src/extensions/WidgetRemovalGuard.ts` — guard embedded `pdf` block removals.
14. `desktop/src/components/WidgetRemovalDialog.tsx` — add confirmation prompt for embedded `pdf` removal.
15. `desktop/src/index.css` — add `.note-body-compact` and TipTap empty placeholder styles.
16. `desktop/src/components/TaskPanel.tsx` — use compact `NoteEditor` for creating/editing comments and `NoteMarkdown` for displaying comments.
17. `desktop/src/components/CopilotChat.tsx` — exclude-open-note context chip (#34); link-to-note button/popover, linked-notes bar, history filter/badges, and `lib/chat` listeners (#24).
18. `desktop/src/components/Layout.tsx` — auto-open chat drawer on `CHAT_OPEN_THREAD` and `CHAT_START_LINKED`.
19. `desktop/src/pages/NotePage.tsx` — use `NoteMarkdown`; add `LinkedChats` section/link picker; notify chat relocation on title rename.
20. `desktop/src/components/Sidebar.tsx` — notify chat relocation/deletion on tree rename, move, and delete.
21. `PROJECT_PLAN.md` — add concise Phase 19 entry in the Deviations Log.

---

## 5. Verification Plan

### Automated Verification
1. Run full backend pytest suite:
   ```powershell
   pytest backend/tests
   ```
   Ensure all existing and new tests pass with 0 failures.
2. Run frontend TypeScript check and Vite production build:
   ```powershell
   npm --prefix desktop run build
   ```
   Ensure 0 compile/type errors.

### Manual User-Driven Verification Steps
*(Note: Only start dev servers for this verification step via `start_tray.cmd` / Daily Co-Pilot tray icon -> **Start Servers**, then open `http://localhost:5173`.)*

1. **Verify Feature #10 (Compact Markdown Editor for Task Comments):**
   - Open any task in **Tasks > Board** or **Tasks > List** so the right-hand `TaskPanel` opens.
   - In **Comments**, verify the composer renders the compact rich-text toolbar (Bold, Italic, Lists, Attach, etc.).
   - Type markdown formatting (bold, bullet list), paste a URL (verify it turns into a link pill), and drag/attach an image into the comment box. Press `Ctrl+Enter` or click **Comment**.
   - Verify the posted comment renders formatted markdown, clickable pills, and inline image/markup preview cleanly, and that the composer clears itself.
   - Click **Edit** on that comment, make an edit, test `Escape` (cancels edit) vs `Ctrl+Enter` / **Save** (saves edit), and verify persistence across reload.

2. **Verify Feature #34 (Exclude Currently Open Note from Assistant Context):**
   - Open any note inside a project folder (e.g., `C7801/...`) and expand the **Co-pilot** chat drawer.
   - In the composer status chips, verify a `Note: <noteName>` chip appears with an `×` button.
   - Click `×` on the `Note:` chip and verify it switches to an `excluded · +` state with the note name struck through.
   - Ask a question that normally depends on the open note (e.g., `"Which note am I looking at right now?"` or `"Summarize the open note"` without naming it), and confirm the assistant confirms it has no open-note context (verify the `POST /api/chat/stream` payload sends `note_path: null`).
   - Click the chip again to re-include the note, repeat, and verify the assistant sees the open note again.

3. **Verify Feature #30 (Embedded PDFs Directly Within Notes):**
   - Open a note in **Draft** mode.
   - Method A: Type `/pdf` (or click the **Embed PDF** toolbar button), choose **Upload PDF** (or pick an already-attached PDF), and verify the PDF renders inline inside the note with page scrolling, page count (`1 / N`), zoom controls, and `Ctrl+wheel` zooming.
   - Method B: Attach a PDF as a link pill, click the link pill in draft mode, and click **Embed** in the bubble menu; verify it transforms into an embedded PDF block.
   - Drag the bottom resize handle to adjust height, toggle wide width (`↔`), click **Expand** to open `MediaLightbox` and add a markup stroke or comment pin, close the lightbox, and verify the markup appears on the inline PDF page.
   - Click **Publish** and verify the embedded PDF renders cleanly in read-only mode (and in **History** preview).
   - Return to Draft, test **Show as link** (collapses back to a link without triggering the removal warning) and deleting the block (triggers the **Remove embedded PDF?** confirmation dialog).

4. **Verify Feature #24 (Link Assistant/Copilot Conversations to Notes):**
   - With a note open and an active Co-pilot conversation, click the **Link to note** button in the chat header and click **Link current note** (or pick any note from the search list).
   - Verify the linked note chip appears under the chat header, and on the note page, **Linked conversations** displays that conversation.
   - Open **Chat history** in the chat header and switch between **All** and **This note** filters; verify filtering works and threads show linked note badges.
   - Switch to a different conversation or start a new blank chat, then click the conversation row in the note's **Linked conversations** section; verify the chat drawer expands/switches directly to that thread.
   - Click **New chat** inside **Linked conversations** on the note, verify a fresh chat starts pre-linked to that note, send a message, and confirm it persists linked to the note after a page refresh.
   - Rename the linked note (either by editing its title in Draft or via the sidebar tree `...` -> Rename) and verify the linked note path updates automatically on the conversation in both the UI and `chat_history.json`.
   - Unlink via `×` on either the chat chip or the note's **Linked conversations** row, and confirm the link is removed cleanly.
