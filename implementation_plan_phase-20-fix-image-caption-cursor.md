# Implementation Plan: Fix Image Caption Cursor Jumping to End on Keystroke (`phase-20-fix-image-caption-cursor`)

**Task ID:** `phase-20-fix-image-caption-cursor`  
**Git Branch:** `phase-20-fix-image-caption-cursor`  
**Target Roles:**
- **Architect & QA Reviewer:** Nero (Google Antigravity)
- **UI/UX Expert & Sole UI Developer:** Iris (Google Antigravity / Gemini 4 Neon via `swarm`)

---

## 1. Goal & Root Cause

In Draft mode (`NoteEditor`), clicking at the start or middle of an image caption (`<input data-image-caption>`) and typing inserts the first character at the caret and then immediately jumps the caret to the end of the input (`value.length`), causing all subsequent keystrokes to land at the end (e.g., typing `"Secondary "` before `"Lapping distance?"` produces `"SLapping distance?econdary "`).

**Root cause (`desktop/src/components/NoteEditor.tsx` + `@tiptap/react` `ReactNodeViewRenderer`):**
1. `ImageView` renders a controlled React `<input data-image-caption value={title ?? ""} onChange={(e) => updateAttributes({ title: e.target.value || null })} />`, where `title` comes directly from `node.attrs.title`.
2. When `updateAttributes` dispatches ProseMirror's `setNodeMarkup` transaction, `@tiptap/react`'s `createContentComponent()` (`Portals` external store) queues portal notifications via `queueMicrotask(...)` rather than flushing synchronously inside React's discrete `onChange` commit.
3. At the end of `onChange`, React's `restoreControlledState` sees `props.value` is still the old `title` while `dom.value` has the new character, so React reverts `dom.value` back to the old `title`.
4. One microtask later, TipTap's `Portals` re-renders `ImageView` with the updated `title`. React sets `dom.value = newTitle` outside an input event, which per the HTML `<input>` specification moves `selectionStart` and `selectionEnd` to `value.length` (the end of the caption).

---

## 2. Critical Rules & Invariants

- **Dev Server Safety Rule:** Dev servers (`uvicorn` on port `8000` and `vite` on port `5173`) MUST remain STOPPED during all file edits, `npm run typecheck`, and `npm run build`. Only start a temporary Vite dev server strictly during Playwright E2E / screenshot capture, and shut it down immediately afterward.
- **Preserve Unstaged/Untracked Workspace Files:** Do NOT touch, stage, commit, stash, or revert `CLAUDE.md`, `GEMINI.md`, `docs/AGENT_SETUP.md`, `docs/AGENT-SETUP.md`, `docs/ASSISTANT_ARCHITECTURE.md`, or `desktop/dev-dist/sw.js`. NEVER run `git add -A` or `git commit -a`.
- **Branch Isolation:** Work ONLY on branch `phase-20-fix-image-caption-cursor`. Never commit to or merge into `main`.

---

## 3. Exact Technical Changes

### 3.1 `desktop/src/components/NoteEditor.tsx` (`ImageView`)
1. Add local synchronous state `caption` for the controlled `<input data-image-caption>`, plus `syncedTitle` to sync when `node.attrs.title` changes externally (such as Undo/Redo):
   ```tsx
   const [caption, setCaption] = useState(title ?? "");
   const [syncedTitle, setSyncedTitle] = useState(title);
   if (title !== syncedTitle) {
     setSyncedTitle(title);
     if ((title ?? "") !== caption) setCaption(title ?? "");
   }
   ```
   *(Important: Do NOT call `setSyncedTitle` inside `onChange`; `syncedTitle` must track the last `title` prop received from `node.attrs.title` so that during the synchronous `onChange` render—before TipTap's `queueMicrotask` updates `title`—`title !== syncedTitle` remains `false` and `caption` is not reverted.)*
2. Update the editable caption visibility condition to:
   ```tsx
   {editable && (selected || captioning || caption || title) ? (
   ```
3. Bind `<input data-image-caption>` to `caption`:
   ```tsx
   <input
     data-image-caption
     value={caption}
     onChange={(e) => {
       const next = e.target.value;
       setCaption(next);
       updateAttributes({ title: next || null });
     }}
     onFocus={() => setCaptioning(true)}
     onBlur={() => setCaptioning(false)}
     placeholder="Add a caption"
     aria-label="Image caption"
     className="mt-1.5 block w-full bg-transparent text-center text-[14px] italic text-text-secondary placeholder:text-text-muted focus:outline-none"
   />
   ```

### 3.2 `desktop/tests/image-caption.spec.ts`
Add a dedicated Playwright E2E regression suite (mocking `/api/spaces*`, `/api/tree*`, `/api/tasks*`, `/api/projects*`, `/api/views*`, `/api/notes/recent*`, `/api/chat/history*`, `/health`, `/api/notes/file*`, and a valid PNG `/api/notes/image/1/drawing.png` plus `.markup.json` / `/markup` routes returning `{ strokes: [], comments: [] }`):
1. **Prepending at index `0` of an existing caption (exact user video repro):**
   - Open a draft note containing `![Chainlocker bulkhead](/api/notes/image/1/drawing.png "Lapping distance?")`.
   - Click `page.getByRole("textbox", { name: "Image caption" })`, move the caret to index `0` (`Home`, asserting `selectionStart === 0`), and type `"Secondary "` via `pressSequentially("Secondary ")`.
   - Assert input value is `"Secondary Lapping distance?"`, `selectionStart === 10` and `selectionEnd === 10`, and saving (`Ctrl+S` / Save) sends `PUT /api/notes/file` containing `![Chainlocker bulkhead](/api/notes/image/1/drawing.png "Secondary Lapping distance?")`.
   - Capture screenshot `desktop/screenshots/image-caption-prepend-edit.png`.
2. **Editing and deleting in the middle of a caption + Undo sync:**
   - Move caret into the middle of `"Secondary Lapping distance?"` (before `"distance"`), type `"lap "` with `pressSequentially("lap ")` and delete with `Backspace`, verifying every keystroke stays at the caret and `selectionStart` updates accurately.
   - Blur the caption, focus `.note-body`, trigger ProseMirror undo (`Ctrl+Z`), and verify the caption input reflects the undone `title` attribute.
3. **Adding a caption from empty and clearing it:**
   - Open an untitled image `![Chainlocker bulkhead](/api/notes/image/1/drawing.png)`, click the image so `"Add a caption"` appears, type a caption, move to index `0` and prepend characters, then select-all + `Backspace` to clear and verify saved markdown omits the empty title (`![Chainlocker bulkhead](/api/notes/image/1/drawing.png)`).

---

## 4. Verification & User-Driven Manual Testing Plan

### Automated QA Gate (Run before handing back to User)
1. Confirm ports `8000` and `5173` are not listening before running typecheck/build.
2. Run `npm run typecheck` and `npm run build` in `desktop/`.
3. Start a temporary Vite dev server (`npx.cmd vite --port 5173 --strictPort`), run `npx playwright test tests/image-caption.spec.ts tests/attach-after-image.spec.ts`, and immediately shut down the temporary Vite process afterward.
4. Confirm ports `8000` and `5173` are closed.

### User-Driven Manual Testing Plan
1. Start the dev servers from the Daily Co-Pilot tray icon (**Start Servers**) and open `http://localhost:5173`.
2. Open a note in **Draft** mode that contains an image with a caption (such as `"Lapping distance?"`).
3. Click right before the first letter of the caption (`L`) and type `"Secondary "`: verify the caret stays at the insertion point on every keystroke, producing `"Secondary Lapping distance?"` without jumping to the end.
4. Click in the middle of the caption, insert and delete several characters with `Backspace` / `Delete` and arrow keys: verify the cursor stays in place smoothly.
5. Save the note (`Ctrl+S` or **Save**), reload the page, and switch to **Published** mode (and back to **Draft**): verify the updated caption persists and renders centered and italicized beneath the image.
