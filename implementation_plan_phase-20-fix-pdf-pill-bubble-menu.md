# Implementation Plan: Fix Draft-Mode PDF Attachment Pill Click & Bubble Menu (`phase-20-fix-pdf-pill-bubble-menu`)

**Task ID:** `phase-20-fix-pdf-pill-bubble-menu`  
**Git Branch:** `phase-20-fix-pdf-pill-bubble-menu`  
**Target Roles:**
- **Architect & QA Reviewer:** Nero (Google Antigravity)
- **UI/UX Expert & Sole UI Developer:** Iris (Google Antigravity / Gemini 4 Neon via `swarm`)

---

## 1. Goal & Root Cause

In Draft mode (`NoteEditor`), clicking an uploaded PDF attachment pill (`<a href="/api/notes/image/...pdf">`) must show the link bubble menu (**Open**, **Embed**, **Remove**) rather than opening `MediaLightbox` immediately or doing nothing on the initial click after page load/reload:

1. **Immediate modal hijack in `BubbleMenuWrapper` (`desktop/src/components/NoteEditor.tsx`):** Previously, a native `click` listener on `editor.view.dom` intercepted every unmodified click on `a[href]` matching `isAttachmentHref(href)` and called `setPdf({ href, name })` (or `setSheet({ href, name })`) immediately—even when `editor.isEditable` was `true`.
2. **Leading `::before` icon / left-padding boundary dead zone:** Clicking the pill's leading paperclip icon/left padding lands at `range.from` (the start boundary of the `link` mark), where `$from.marks()` only inspects `nodeBefore`, so `editor.isActive("link")` is `false` unless selection is nudged inside the mark.
3. **Initial unfocused click after page load/reload (`@tiptap/react` `<StrictMode>` `requestAnimationFrame` detachment bug):**
   - When a draft note's first paragraph starts with a link or PDF attachment pill, ProseMirror initializes at `{ from: 1, to: 1 }` (`parentOffset === 0`), where `$from.marks()` includes the first child's `link` mark so `editor.isActive("link")` is `true` even though `editor.view.hasFocus()` is `false`.
   - Without a focus check in `shouldShow`, `BubbleMenuView`'s constructor called `this.show()` during React 18 `<StrictMode>`'s first mount, `<StrictMode>`'s cleanup scheduled `window.requestAnimationFrame(() => bubbleMenuElement.parentNode?.removeChild(bubbleMenuElement))`, and `<StrictMode>`'s immediate remount set `this.isVisible = true` on the same element right before the scheduled `requestAnimationFrame` removed it from the DOM.
   - Every subsequent click on a pill hit `if (this.isVisible) return;` in `BubbleMenuView.show()` until clicking non-link text ran `hide()` (`this.isVisible = false`).
   - Additionally, at `{ from: 1, to: 1 }` (`range.from`), `isActive("link")` and `getAttributes("link").href` matched the first pill before the click's DOM selection flushed, so the click handler skipped nudging selection inside the mark and ProseMirror's 20ms `handlers.focus` `selectionToDOM` timer snapped the caret back to `pos = 1`. Focusing `editor.view.focus()` before dispatching `tr`, moving selection inside `[range.from + 1, range.to]` whenever `state.selection.from <= range.from || state.selection.to > range.to`, and checking focus in `shouldShow` resolves both issues cleanly.

Published / read-only notes (`desktop/src/components/NoteMarkdown.tsx`, `<PdfLink>`) already handle direct click-to-open separately and must remain unchanged.

---

## 2. Critical Rules & Invariants

- **Dev Server Safety Rule:** Dev servers (`uvicorn` on port `8000` and `vite` on port `5173`) MUST remain STOPPED during all file edits, `npm run typecheck`, and `npm run build`. Only start temporary Vite servers strictly during Playwright E2E / screenshot capture, and shut them down immediately afterward.
- **Preserve Unstaged/Untracked Workspace Files:** Do NOT touch, stage, commit, stash, or revert `CLAUDE.md`, `GEMINI.md`, `docs/AGENT_SETUP.md`, `docs/AGENT-SETUP.md`, `docs/ASSISTANT_ARCHITECTURE.md`, or `desktop/dev-dist/sw.js`. NEVER run `git add -A` or `git commit -a`.
- **Branch Isolation:** Work ONLY on branch `phase-20-fix-pdf-pill-bubble-menu`. Never commit to or merge into `main`.

---

## 3. Exact Technical Changes

### 3.1 `desktop/src/components/NoteEditor.tsx`
1. **In `BubbleMenuWrapper`:**
   - Add `const menuRef = useRef<HTMLDivElement>(null);` and pass `ref={menuRef}` to `<BubbleMenu ref={menuRef} ...>`.
   - Update `shouldShow` so the link bubble menu only shows when the editor (or a control inside the menu) has focus:
     ```tsx
     const shouldShow = useCallback(
       ({ editor: e, element }: { editor: Editor; element: HTMLElement }) =>
         (e.view.hasFocus() || element.contains(document.activeElement)) && e.isActive("link"),
       [],
     );
     ```
   - In the `editor.view.dom` `click` listener (`if (editor.isEditable)` branch):
     - Focus the editor **before** dispatching transactions (`if (!editor.view.hasFocus()) editor.view.focus();`) so `editor.view.hasFocus()` is already `true` when `BubbleMenuView` evaluates `shouldShow`.
     - Guard against detached menu element state (`if (menuRef.current && !menuRef.current.isConnected)` → dispatch `editor.state.tr.setMeta("addToHistory", false).setMeta("linkMenu", "hide")` first so `BubbleMenuView.isVisible` resets before `"show"`).
     - Always resolve the clicked anchor's mark range (`pos = editor.view.posAtDOM(anchor, 0)`, `range = getMarkRange(state.doc.resolve(pos), state.schema.marks.link)`) and move selection to `TextSelection.create(state.doc, Math.min(range.from + 1, range.to))` whenever `range && range.to > range.from` and `(state.selection.from <= range.from || state.selection.to > range.to || !editor.isActive("link") || editor.getAttributes("link").href !== href)`.
     - Dispatch `tr.setMeta("linkMenu", "show")` followed by `editor.state.tr.setMeta("addToHistory", false).setMeta("linkMenu", "updatePosition")`.
   - Keep `pluginKey="linkMenu"`, `role="toolbar"`, `aria-label="Link actions"`, `z-30`, `getReferencedVirtualElement`, `onMouseDown={(event) => event.preventDefault()}` on `Open`, and `linkMenu` `hide` when opening `MediaLightbox`/`SpreadsheetModal`.
2. **In `PillMenuWrapper`:**
   - Require focus in `shouldShow` as well so a draft note starting with a `referencePill` cannot hit the same unfocused popup or `<StrictMode>` detachment:
     ```tsx
     const shouldShow = useCallback(
       ({ editor: e, element }: { editor: Editor; element: HTMLElement }) =>
         (e.view.hasFocus() || element.contains(document.activeElement)) &&
         e.isEditable &&
         e.isActive("referencePill") &&
         e.getAttributes("referencePill").kind === "url",
       [],
     );
     ```

### 3.2 `desktop/src/index.css`
- Keep attachment pill CSS scoped with `:not([download])` and `.note-body .pdf-frame a[download]` styling so `PdfWidget`'s toolbar download button renders cleanly.

### 3.3 `desktop/tests/attachment-pill.spec.ts`
Keep existing draft upload/Open/Embed/Show-as-link/Remove and published direct-open tests, and add:
- **`initial click on a PDF pill right after load and reload opens the bubble menu immediately without focusing text first`:**
  - Serve a draft note whose content starts directly with two PDF pills separated by text (`[SPIRIT.PDF](/api/notes/image/1/report.pdf)\n\nasdfa\n\n[JP3.pdf](/api/notes/image/1/jp3.pdf)\n\nasdadfasf`).
  - Navigate to `/note?space=1&path=C7801/test.md` and **do NOT click `.note-body` first**.
  - Assert `page.getByRole('toolbar', { name: 'Link actions' })` has count `0` before any click.
  - Click the first pill (`SPIRIT.PDF`) directly: assert `Link actions` bubble menu (`Open`, `Embed PDF`, `Remove attachment`) is immediately visible on that very first click, and `MediaLightbox` dialog count is `0`.
  - Click the second pill (`JP3.pdf`) directly: assert `Link actions` bubble menu remains visible and moves beneath the second pill (`menuBox.y >= pill2Box.y + pill2Box.height`).
  - Call `await page.reload()`, wait for the first pill to be visible (again without clicking any text first), click the first pill (`SPIRIT.PDF`), and assert `Link actions` bubble menu is immediately visible on the first click after reload.

---

## 4. Verification & User-Driven Manual Testing Plan

### Automated QA Gate (Run before handing back to User)
1. Confirm ports `8000` and `5173` are not listening before running typecheck/build.
2. Run `npm run typecheck` and `npm run build` in `desktop/`.
3. Start a temporary **Vite DEV server** (`npx.cmd vite --port 5173 --strictPort`, so React 18 `<StrictMode>` double-effect mount is active!), run:
   `npx playwright test tests/attachment-pill.spec.ts tests/bubble-formatting-toolbar.spec.ts`
   (as well as verifying against `vite preview`), and immediately shut down temporary servers afterward.
4. Confirm ports `8000` and `5173` are closed.

### User-Driven Manual Testing Plan
1. Start the dev servers via the Daily Co-Pilot tray controller (`start_tray.cmd` → Start Servers) and open the app at `http://localhost:5173`.
2. Open a note in **Draft** mode whose first line is a PDF pill (such as `R70 - Spirit of Aura`) and reload (`F5` / `Ctrl+R`). Click directly on the PDF pill as your very first action after reload (without clicking any text first): verify the `OPEN | EMBED | REMOVE` bubble menu opens immediately on the first click.
3. Click the PDF pill on both the filename text and the left paperclip icon: verify the PDF does **not** immediately open, and that the bubble menu appears directly beneath the pill showing **OPEN**, **EMBED**, and **REMOVE**.
4. Click **OPEN** in the bubble menu: verify the PDF opens in the fullscreen lightbox (`MediaLightbox`); close the lightbox (`✕` or `Esc`), click the pill again, and verify the bubble menu re-appears cleanly.
5. Click **EMBED** in the bubble menu: verify the pill converts into an inline embedded PDF viewer block; click **Show as link** in the embedded PDF header to collapse it back into a pill.
6. Click the PDF pill and click **REMOVE** in the bubble menu: verify the attachment pill is deleted from the note.
7. Re-attach a PDF, **Publish** the note (read-only mode), and click the PDF pill: verify that in Published mode clicking the pill still directly opens the PDF lightbox.
