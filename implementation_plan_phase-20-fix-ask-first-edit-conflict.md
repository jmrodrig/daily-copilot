# Implementation Plan: Fix False-Positive "changed since the edit was proposed" Conflict on `Ask first` Note Edits (`phase-20-fix-ask-first-edit-conflict`)

**Task ID:** `phase-20-fix-ask-first-edit-conflict`  
**Git Branch:** `phase-20-fix-ask-first-edit-conflict`  
**Target Roles:**
- **Architect & QA Reviewer:** Nero (Google Antigravity)
- **UI/UX Expert & Sole UI Developer:** Iris (Google Antigravity / Gemini 4 Neon via `swarm`)

---

## 1. Goal & Root Cause

When a user asks the Co-pilot to update an open **Draft** note in **Ask first** mode and steps away for a few minutes, clicking **Approve** later fails with HTTP `409`:
> `<note path> changed since the edit was proposed; ask the Co-pilot again`

even though neither the user nor the Co-pilot edited the note on disk.

**Confirmed Two-Bug Chain (`desktop/src/components/CopilotChat.tsx` + `desktop/src/components/NoteEditor.tsx`):**
1. **Spurious reload notification in `Ask first` mode (`CopilotChat.tsx` `sendTurn`, lines ~1347–1350):**
   - During `/api/chat/stream`, `CopilotChat` listens for `tool_end` with `name === "write_note"` and `ok === true` and unconditionally calls `notifyNoteUpdated(spaceId, p)`—even when `mode === "ask_first"`, where `write_note` only queues a `ProposedEdit` and writes **nothing** to disk.
   - When the user is away (`dirtyRef.current === false`), `NotePage` receives the event, calls `reload()`, and increments `restores`, remounting `<NoteEditor key={`${editorPath}:${restores}`} />`.
2. **Spurious `onUpdate` on editor mount (`NoteEditor.tsx` `useEditor` & `setEditable` `useEffect`, lines ~225–305 & ~441–443):**
   - On mount, `useEffect(() => { editor?.setEditable(!disabled); }, [editor, disabled])` invokes TipTap's `editor.setEditable(true)` with `emitUpdate` defaulting to `true`.
   - In `@tiptap/core`, `setEditable` emits `"update"` with `transaction.docChanged === false`.
   - `onUpdate` unconditionally calls `onChangeRef.current(editor.getMarkdown())`. If the markdown loaded from disk is not byte-identical to TipTap's serialized output (for example, trailing spaces on a blank line serialized as `"  "` re-normalizing to `&nbsp;`), `body !== note.note.content` immediately flips `dirty` to `true` without any user edit.
   - Exactly `AUTO_SAVE_DELAY` (`2000ms`) later, `NotePage` auto-saves the normalized markdown to disk (`PUT /api/notes/file`, `source: "desktop"`), changing the file's SHA-256 hash so the pending `ProposedEdit.base_hash` becomes stale.

---

## 2. Critical Rules & Invariants

- **Dev Server Safety Rule:** Dev servers (`uvicorn` on port `8000` and `vite` on port `5173`) MUST remain STOPPED during all file edits, `npm run typecheck`, and `npm run build`. Only start a temporary Vite dev server strictly during Playwright E2E / screenshot capture, and shut it down immediately afterward.
- **Preserve Unstaged/Untracked Workspace Files:** Do NOT touch, stage, commit, stash, or revert `CLAUDE.md`, `GEMINI.md`, `docs/AGENT_SETUP.md`, `docs/AGENT-SETUP.md`, `docs/ASSISTANT_ARCHITECTURE.md`, or `desktop/dev-dist/sw.js`. NEVER run `git add -A` or `git commit -a`.
- **Branch Isolation:** Work ONLY on branch `phase-20-fix-ask-first-edit-conflict`. Never commit to or merge into `main`.
- **Backend Untouched:** No changes to `backend/` are needed or permitted for this task.

---

## 3. Exact Technical Changes

### 3.1 `desktop/src/components/CopilotChat.tsx` (`sendTurn`, lines ~1321–1358)
1. Snapshot the turn's access mode before starting the request:
   ```ts
   const turnMode = mode;
   ```
   and pass `access_mode: turnMode` in the `/api/chat/stream` request body.
2. Guard the live `tool_end` notification so `notifyNoteUpdated` only fires when the turn actually writes directly to disk (`turnMode === "write_directly"`):
   ```ts
   } else if (event.type === "tool_end" && event.name === "write_note" && event.ok && turnMode === "write_directly") {
     const args = toolArgs.get(event.id);
     const p = args?.path;
     if (typeof p === "string") notifyNoteUpdated(spaceId, p);
   }
   ```
   *(In `"ask_first"` mode, `write_note` only proposes an edit; `approve()` already calls `notifyNoteUpdated(spaceId, edit.path)` once the user clicks **Approve**.)*

### 3.2 `desktop/src/components/NoteEditor.tsx` (`useEditor` lines ~225–305 & `useEffect` lines ~441–443)
1. Pass `editable: !disabled,` in `useEditor({ ... })` options alongside `content: value, contentType: "markdown"`.
2. Guard `onUpdate` so synthetic TipTap `"update"` emissions without ProseMirror document mutations never invoke `onChangeRef.current`:
   ```ts
   onUpdate: ({ editor, transaction, appendedTransactions }) => {
     if (!transaction.docChanged && !appendedTransactions.some((tr) => tr.docChanged)) return;
     onChangeRef.current(editor.getMarkdown());
   },
   ```
3. Pass `emitUpdate = false` to `editor.setEditable` in the `disabled` sync `useEffect` and skip redundant calls:
   ```ts
   useEffect(() => {
     if (editor && editor.isEditable !== !disabled) {
       editor.setEditable(!disabled, false);
     }
   }, [editor, disabled]);
   ```

### 3.3 `desktop/tests/note-auto-refresh-and-payout.spec.ts` & Screenshot
Keep the 3 existing tests in `desktop/tests/note-auto-refresh-and-payout.spec.ts` intact and passing, and add 4 new Playwright E2E regression tests:
1. **Test 4 (No spurious auto-save on non-canonical disk markdown):** Open a Draft note whose markdown on disk has non-canonical whitespace (`"confirm the housing is in position and allined on centerline\n\n  \n\n\n\n&nbsp;"`) and wait `2600ms` (> `AUTO_SAVE_DELAY = 2000ms`); assert **zero** `PUT /api/notes/file` requests are sent.
2. **Test 5 (Full end-to-end Ask first repro + screenshot):** Open `PROCEDURES/JP3 bearing install.md` (`state: "draft"`) with `"confirm the housing is in position and allined on centerline\n\n  \n\n\n\n&nbsp;"` and `currentHash = "hash-initial"`. Track any `PUT /api/notes/file` by mutating `currentHash = "hash-autosaved"`. Mock `POST /api/notes/apply-edit` to return HTTP `409` (`detail: "PROCEDURES/JP3 bearing install.md changed since the edit was proposed; ask the Co-pilot again"`) if `req.base_hash !== currentHash`, or HTTP `200` (`{ path: req.path, written: true }`, updating `noteContent = req.content`) when `req.base_hash === currentHash`. In **Ask first** mode, send a chat prompt whose `/api/chat/stream` emits `tool_start` (`write_note`), `tool_end` (`write_note`, `ok: true`), and `done` (`proposed_edits` with `base_hash: "hash-initial"`). Wait `2600ms` (> `AUTO_SAVE_DELAY`), assert `0` `PUT /api/notes/file` requests fired, click **Approve**, assert HTTP `200` (no `"Could not save"` / `409` error), verify the edit card shows applied/saved state and `.ProseMirror` reloads with the approved content, and capture `desktop/screenshots/ask-first-approve-no-conflict.png`.
3. **Test 6 (No false conflict banner when user has unsaved edits in Ask first mode):** In **Ask first** mode, type unsaved edits in `.ProseMirror`, have the assistant finish proposing an edit (`tool_end` for `write_note`, `ok: true`), and assert `"Co-pilot updated this note on disk."` banner does **not** appear.
4. **Test 7 (Write directly still live-reloads clean draft note):** In **Write directly** mode, `tool_end` (`write_note`, `ok: true`) + `written_paths` still live-reloads a clean open Draft note automatically.

---

## 4. Verification & User-Driven Manual Testing Plan

### Automated QA Gate (Run before handing back to User)
1. Confirm ports `8000` and `5173` are not listening before running typecheck/build.
2. Run `npm run typecheck` and `npm run build` in `desktop/`.
3. Start a temporary Vite dev server (`npx.cmd vite --port 5173 --strictPort`), run `npx playwright test tests/note-auto-refresh-and-payout.spec.ts tests/image-caption.spec.ts tests/attachment-pill.spec.ts`, and immediately shut down the temporary Vite process afterward.
4. Confirm ports `8000` and `5173` are closed.
5. Inspect `desktop/screenshots/ask-first-approve-no-conflict.png` visually and review the diff.

### User-Driven Manual Testing Plan
1. Start the dev servers from the Daily Co-Pilot tray icon (**Start Servers**) and open `http://localhost:5173`.
2. Open a **Draft** note (such as `PROCEDURES/JP3 bearing install.md`) and leave it unmodified (or wait a few seconds so any auto-save finishes).
3. In the Co-pilot chat panel, ensure **Ask first** mode is selected and ask the Co-pilot to update that open note (e.g., `"Update this note with the recommended check steps"`).
4. Once the Co-pilot finishes and shows the **NOTE EDIT** proposal card, wait at least 3–5 seconds (or a few minutes) without touching the note, and verify no `Saving…` / `Saved` flicker occurs on the note page.
5. Click **Approve** on the proposal card: verify it saves cleanly without `"changed since the edit was proposed; ask the Co-pilot again"` and the note updates immediately with the approved content.
6. Also test typing unsaved text in a **Draft** note and asking the Co-pilot for a proposed edit in **Ask first** mode: verify no `"Co-pilot updated this note on disk."` banner appears until you actually click **Approve**.
