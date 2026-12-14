# Implementation Plan: Fix Draft-Mode PDF Attachment Pill Click & Bubble Menu (`phase-20-fix-pdf-pill-bubble-menu`)

**Task ID:** `phase-20-fix-pdf-pill-bubble-menu`  
**Git Branch:** `phase-20-fix-pdf-pill-bubble-menu`  
**Target Roles:**
- **Architect & QA Reviewer:** Nero (Google Antigravity)
- **UI/UX Expert & Sole UI Developer:** Iris (Google Antigravity / Gemini 4 Neon via `swarm`)

---

## 1. Goal & Root Cause

In Draft mode (`NoteEditor`), clicking an uploaded PDF attachment pill (`<a href="/api/notes/image/...pdf">`) currently opens `MediaLightbox` immediately over the editor instead of showing the link bubble menu so the user can choose **Open**, **Embed**, or **Remove**:

1. **Immediate modal hijack in `BubbleMenuWrapper` (`desktop/src/components/NoteEditor.tsx`, lines 842–861):** A native `click` listener on `editor.view.dom` intercepts every unmodified click on `a[href]` matching `isAttachmentHref(href)` and calls `setPdf({ href, name })` (or `setSheet({ href, name })`) immediately—even when `editor.isEditable` is `true`. That mounts `<MediaLightbox>` (`fixed inset-0 z-50`) on top of the editor and blocks interaction with `<BubbleMenu>`.
2. **Leading `::before` icon / left-padding boundary dead zone:** `.note-body a[href*="/api/notes/image/"]` (`desktop/src/index.css`, lines 445–473) renders a `12px` `::before` paperclip icon plus left padding and gap on the left of the pill. Clicking that leading region places ProseMirror's collapsed `TextSelection` at `range.from` (the start boundary of the `link` mark), where `$from.marks()` only inspects `nodeBefore`. At `range.from`, `editor.isActive("link")` evaluates to `false` and `editor.getAttributes("link")` returns `{}`, so `<BubbleMenu>` fails to show.
3. **Re-clicking an already-active pill & focus retention on `Open`:**
   - If the caret is already inside the link (e.g., right after closing `MediaLightbox`) and the user clicks the same character position on the pill, `oldState.selection.eq(view.state.selection)` is `true`, so TipTap's `BubbleMenuView` ignores the update unless explicitly told via transaction meta (`tr.setMeta("linkMenu", "show")`).
   - Unlike `Embed` and `Remove`, the `Open` `<a>` element in `BubbleMenuWrapper` lacks `onMouseDown={(event) => event.preventDefault()}`, risking editor blur before `onClick` reads `state.selection`.

Published / read-only notes (`desktop/src/components/NoteMarkdown.tsx`, `<PdfLink>`) already handle direct click-to-open separately and must remain unchanged.

---

## 2. Critical Rules & Invariants

- **Dev Server Safety Rule:** Dev servers (`uvicorn` on port `8000` and `vite` on port `5173`) MUST remain STOPPED during all file edits, `npm run typecheck`, and `npm run build`. Only start a temporary Vite server strictly during Playwright E2E / screenshot capture, and shut it down immediately afterward.
- **Preserve Unstaged/Untracked Workspace Files:** Do NOT touch, stage, commit, stash, or revert `CLAUDE.md`, `GEMINI.md`, `docs/AGENT_SETUP.md`, `docs/AGENT-SETUP.md`, `docs/ASSISTANT_ARCHITECTURE.md`, or `desktop/dev-dist/sw.js`. NEVER run `git add -A` or `git commit -a`.
- **Branch Isolation:** Work ONLY on branch `phase-20-fix-pdf-pill-bubble-menu`. Never commit to or merge into `main`.

---

## 3. Exact Technical Changes

### 3.1 `desktop/src/components/NoteEditor.tsx` (`BubbleMenuWrapper`, lines 823–977)
- Update the JSDoc above `BubbleMenuWrapper` to reflect that in an editable (draft) note, clicking any link or uploaded attachment pill (PDF, spreadsheet, or other file) selects it so the user can choose **Open**, **Embed** (for PDFs), or **Remove** from its bubble menu.
- Give `<BubbleMenu>` in `BubbleMenuWrapper` an explicit `pluginKey="linkMenu"` and add `z-30` to its `className` (`"z-30 flex items-center overflow-hidden rounded-lg border border-border-default bg-surface-raised shadow-xl"`) so it sits cleanly above the sticky formatting toolbar (`z-10`) and strictly below fullscreen modals (`z-50`).
- Replace the `useEffect` `click` listener on `editor.view.dom` (lines 842–861) with:
  ```tsx
  useEffect(() => {
    const dom = editor.view.dom;
    // In an editable draft note, clicking an attachment pill or link selects it and shows its bubble menu (Open,
    // Embed, Remove) rather than immediately opening a viewer. Clicking the pill's leading ::before icon or left
    // padding lands at the link mark's start boundary where ProseMirror doesn't report the mark as active, so nudge
    // the caret one position inside the link and ensure the bubble menu shows.
    const click = (event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      const href = anchor?.getAttribute("href") ?? undefined;
      if (!anchor || !href) return;
      event.preventDefault();
      if (editor.isEditable) {
        const { state } = editor;
        let tr = state.tr.setMeta("addToHistory", false);
        if (!editor.isActive("link")) {
          try {
            const pos = editor.view.posAtDOM(anchor, 0);
            const range = getMarkRange(state.doc.resolve(pos), state.schema.marks.link);
            if (range && range.to > range.from) {
              tr = tr.setSelection(TextSelection.create(state.doc, Math.min(range.from + 1, range.to)));
            }
          } catch {
            // Ignore detached DOM nodes.
          }
        }
        editor.view.dispatch(tr.setMeta("linkMenu", "show"));
        editor.view.focus();
        return;
      }
      if (!isAttachmentHref(href)) return;
      if (isPdfUrl(href)) {
        setPdf({ href, name: anchor.textContent ?? "" });
      } else if (isSpreadsheetFile(href)) {
        setSheet({ href, name: anchor.textContent ?? "" });
      }
    };
    dom.addEventListener("click", click);
    return () => dom.removeEventListener("click", click);
  }, [editor]);
  ```
- On the `Open` `<a>` element inside `BubbleMenuWrapper`, add `onMouseDown={(event) => event.preventDefault()}` so `mousedown` preserves the editor's link selection until `onClick` runs (matching the `Embed` and `Remove` buttons).

### 3.2 `desktop/tests/attachment-pill.spec.ts`
Expand Playwright E2E coverage in `desktop/tests/attachment-pill.spec.ts` (mocking `GET **/api/notes/image/1/report.pdf` with a valid minimal 1-page `%PDF-1.4` buffer and `GET **/api/notes/image/1/report.pdf.markup.json` with `{ strokes: [], comments: [] }` or `404` so `MediaLightbox` and `PdfWidget` load cleanly without errors):
1. **Draft mode pill click & bubble menu actions (Open, Embed, Remove):**
   - Upload `report.pdf`, assert upload progress pill transitions to `a[href="/api/notes/image/1/report.pdf"]` with `cursor: pointer` on both element and `::before`.
   - Click the left edge / paperclip icon area of the pill (`await pill.click({ position: { x: 6, y: 8 } })`): assert `page.getByRole('dialog', { name: 'report.pdf' })` has count `0` (PDF does **not** immediately open!), and assert all three bubble menu controls are visible: `Open` (`getByRole('link', { name: 'Open' })`), `Embed PDF` (`getByRole('button', { name: 'Embed PDF' })`), and `Remove attachment` (`getByRole('button', { name: 'Remove attachment' })`).
   - Click `Open` in the bubble menu: assert `page.getByRole('dialog', { name: 'report.pdf' })` becomes visible; close it via `getByRole('button', { name: 'Close' })`; click the pill again (`await pill.click()`) and assert the dialog stays closed while `Open`, `Embed PDF`, and `Remove attachment` are visible again.
   - Click `Embed PDF` in the bubble menu: assert `.pdf-node` becomes visible and the link pill `a[href="/api/notes/image/1/report.pdf"]` has count `0`; click `getByRole('button', { name: 'Show as link' })` on the embedded PDF viewer to return it to a pill.
   - Click the restored pill, verify the bubble menu appears without opening the dialog, click `Remove attachment`, and assert the pill is removed.
2. **Published mode direct-open regression check:**
   - Load a published note (`frontmatter: { state: 'published' }`, `content: '[report.pdf](/api/notes/image/1/report.pdf)'`), click the pill, and assert `page.getByRole('dialog', { name: 'report.pdf' })` opens directly on single-click.

### 3.3 Mandatory Visual Sign-Off Screenshots (`desktop/screenshots/`)
Capture updated screenshots in `desktop/screenshots/`:
- `pdf-pill-bubble-menu-draft.png`: Draft note with PDF attachment pill clicked and the `OPEN | EMBED | REMOVE` bubble menu clearly visible below it (no lightbox covering it).
- `pdf-pill-embedded-from-menu.png`: Draft note after clicking `EMBED` in the bubble menu showing the inline embedded PDF viewer.

---

## 4. Verification & User-Driven Manual Testing Plan

### Automated QA Gate (Run before handing back to User)
1. Confirm ports `8000` and `5173` are not listening before running typecheck/build.
2. Run `npm run typecheck` and `npm run build` in `desktop/`.
3. Start a temporary Vite server on port `5173`, run:
   `npx playwright test tests/attachment-pill.spec.ts tests/local-file-pills.spec.ts tests/bubble-formatting-toolbar.spec.ts`
   and immediately shut down the temporary Vite server afterward.
4. Visually inspect `desktop/screenshots/pdf-pill-bubble-menu-draft.png` and `desktop/screenshots/pdf-pill-embedded-from-menu.png`.

### User-Driven Manual Testing Plan
1. Start the dev servers via the Daily Co-Pilot tray controller (`start_tray.cmd` → Start Servers) and open the app at `http://localhost:5173`.
2. Open any note in **Draft** mode (or create a new note) and attach a PDF file via drag-and-drop or the toolbar's **Attach file** paperclip button.
3. Click the PDF attachment pill (both on the filename text and on the left paperclip icon): verify the PDF does **not** immediately open, and that the bubble menu appears directly beneath the pill showing **OPEN**, **EMBED**, and **REMOVE**.
4. Click **OPEN** in the bubble menu: verify the PDF opens in the fullscreen lightbox (`MediaLightbox`); close the lightbox (`✕` or `Esc`), click the pill again, and verify the bubble menu re-appears cleanly.
5. Click **EMBED** in the bubble menu: verify the pill converts into an inline embedded PDF viewer block; click **Show as link** in the embedded PDF header to collapse it back into a pill.
6. Click the PDF pill and click **REMOVE** in the bubble menu: verify the attachment pill is deleted from the note.
7. Re-attach a PDF, **Publish** the note (read-only mode), and click the PDF pill: verify that in Published mode clicking the pill still directly opens the PDF lightbox.
