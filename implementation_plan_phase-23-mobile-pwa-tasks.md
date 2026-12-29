# Implementation Plan: `phase-23-mobile-pwa-tasks` (Mobile Companion PWA — Milestone 2: Tasks, Kanban & Task Detail Sheet)

**Task ID:** `phase-23-mobile-pwa-tasks`  
**Branch:** `phase-23-mobile-pwa-tasks` (branched from `main` at `7c80eea`, post-merge of M1 `phase-22-mobile-pwa-shell-notes`)  
**Architect & Reviewer:** Nero  
**Sole UI Developer:** Iris  

---

## 1. Goals & Verified Backend Contracts

- **Zero backend changes needed:** all required endpoints already exist in `backend/main.py`:
  - `GET/POST /api/views`, `PUT/DELETE /api/views/{id}`
  - `GET/POST /api/tasks`, `GET/PATCH/DELETE /api/tasks/{id}`, `POST /api/tasks/bulk-update`
  - `POST /api/tasks/{id}/comments`, `PATCH/DELETE /api/tasks/{id}/comments/{comment_id}` (all return updated `TaskItem`)
  - `GET /api/tasks/{id}/links`, `POST /api/links`, `DELETE /api/links/{link_id}`
  - `GET /api/people?space_id=`, `GET /api/projects?space_id=`, `GET /api/spaces/{id}/tags`, `GET /api/notes/recent?space_id=`
- **Scope (`mobile/` only):** Do NOT edit `backend/`, `scripts/`, or `desktop/`.
- **Explicit exclusions:**
  - **NO Gantt** charts, banners, timeline UI, `view_type === "gantt"` saved views, or Gantt filters (`is_gantt_task`, `gantt_color_by`).
  - **NO remote server file opening** — reuse `NoteMarkdown` in Task Description and Task Comments so server paths (`Y:\…`, `\\server\…`, `file:…`, `smb:…`) render strictly as inert selectable `<span>` text with zero `/api/local-files/*` requests.
- **Nero backend-verified design resolutions:**
  1. `PUT /api/views/{id}` accepts `{ name?, filters? }` — `sort` is NOT persisted server-side, so **Sort** is client-side state persisted in `localStorage` per `(spaceId, viewId)` and does **NOT** trigger the `Save view` dirty badge. `Save view` performs read-modify-write on `view.filters`, strictly preserving `is_gantt_task` and `gantt_color_by` from the original view so mobile never clobbers desktop Gantt view settings.
  2. Status Change Comment Dialog matches Desktop (`desktop/src/components/StatusChangeDialog.tsx`): offers `Cancel`, `Skip comment`, and `Move & comment` (posting `Status: <From> → <To>\n\n<comment>` via `POST /api/tasks/{id}/comments`, using the active space's `is_me` person's name as `author` when available).
  3. Opening a Linked Note from `TaskDetailSheet` records `returnTo: { tab: "tasks", taskId }` on the `NoteEntry` stack so pressing Back from that note returns to the **Tasks** tab with that `TaskDetailSheet` re-opened.
  4. Bulk `Archive` records each task's prior status so its 6s **Undo** toast genuinely restores previous statuses via grouped `POST /api/tasks/bulk-update` calls.

Reference mockups: `C:\Users\designer\.gemini\antigravity\brain\1bbbf3ae-3fb8-4631-94d5-f79602506911\scratch\companion-mockups\unpacked\` (`05_3_Tasks_List_view.html`, `06_4_Tasks_Kanban_view.html`, `07_5_Task_detail_sheet_full_scroll.html`).  
Iris prior UI review: `C:\Users\designer\.gemini\antigravity\brain\1bbbf3ae-3fb8-4631-94d5-f79602506911\.system_generated\steps\339\output.txt`.

---

## 2. Exact Milestone 2 Specification (`mobile/` only)

### 2.1 Types & API Helpers (`mobile/src/lib/`)
- Extend `types.ts` with backend-matched shapes: `ViewType`, `ViewFilters`, `SavedFilters`, `TaskView`, `Person`, `TaskComment`, `TaskLinkItem`, `TaskDependencies`, `LinkWithDetails`, `TaskCreate`, `TaskPatch`, `CustomFieldDef` (`text | number | date | checkbox | dropdown | person`), `StatusFlow`.
- Add `views.ts`, `tasksApi.ts`, and `people.ts`:
  - `fromSaved`, `sameFilters`, `taskQuery`, `allowedStatuses`, `commentRequested`, `statusChangeComment`, `compareKanbanTasks`, `isOverdue`, `initials`, `taskAssignees`, `assigneesPatch`, `sortTasks`.
  - `usePeople(spaceId)` loading `GET /api/people?space_id=`.
  - Strictly filter out `view_type === "gantt"` at fetch level inside `views.ts`.
  - Lightweight event emitters (`TASK_CHANGED`, `VIEWS_CHANGED`, `LINKS_CHANGED`) so Notes and Tasks stay immediately synchronized.

### 2.2 Tasks Tab Shell, Saved Views & Mode Switching (`mobile/src/tasks/TasksTab.tsx`)
- Mounted persistently in `App.tsx` (like `NotesBrowser`) so scroll position, active column, filters, and selection survive tab switches. On space change, close all task sheets and reset selection, active view, filters, and board column position.
- Under M1's existing 52px `TopBar`:
  - **48px ViewBar:** Saved View selector button (`flex-1`, truncates, 6px brass dirty dot when filters differ from active saved view) + `List | Board` segmented control + `⋮` overflow button (hidden in ad-hoc mode; opens action sheet: **Rename**, **Duplicate** appending `" (copy)"`, **Delete** in danger red with confirm sheet).
  - **44px horizontally scrollable Chip strip (`touch-action: pan-x`):** `Project ▾`, `Assignee ▾`, `+ Filters` (with active count badge), `Sort: … ▾`, `Save view` (brass-outlined, shown ONLY when filters differ from active saved view — search and sort NEVER mark dirty), and a 44px Search icon button at the right end that expands into a full-width 16px search input replacing the chip strip until cleared (filters client-side across title, project, status, assignee, `#tag`, and custom fields).
- **Saved Views Dropdown Sheet (`role="dialog"`, `aria-modal`):** lists only views matching active mode (`list` + `backlog` in List mode; `kanban` in Board mode; **NEVER `gantt`**), 52px rows with `LIST`/`BACKLOG`/`BOARD` mono badge + ✓ on active + ad-hoc `"All tasks"` option, plus pinned bottom **`+ View`** / **`+ Board`** row creating a new saved view (`POST /api/views`) from current filters after prompting for a name.
- **Save View Sheet:** offers **Update "<View name>"** (`PUT /api/views/{id}` preserving original `is_gantt_task` and `gantt_color_by` untouched) AND **Save as new…** (`POST /api/views`).
- Persist last-used view per `(spaceId, mode)` and client-side sort preference in `localStorage`. Refetch views/tasks on tab/window visibility regain.

### 2.3 Filters & Sort Sheets (`mobile/src/tasks/TaskFilterSheets.tsx`)
- `Project` & `Assignee` multi-select bottom sheets (with search, checkbox rows, `"Unassigned"` option, and `Apply`).
- Full-height `+ Filters` sheet with sticky `Reset` and `Apply (N results)` buttons: Priority pills, Status pills, Tag input with autocomplete (`/api/spaces/{id}/tags`), Dates (`has_deadline`, `has_start_date` tri-state + `due_after/before`, `start_after/before`), Flags (`is_milestone`, `has_note` tri-state), dynamic Space Custom Fields (`dropdown` pills with option color swatches, `checkbox` tri-state, `person` picker, text/number/date), and `Show archived` switch. **ZERO Gantt filter controls (`is_gantt_task`, `gantt_color_by`).**
- `Sort` sheet: `Due date` (nulls last), `Priority`, `Status`, `Title` + `Asc / Desc` toggle.

### 2.4 Task List View & Bulk Operations (`mobile/src/tasks/TaskListView.tsx`)
- Checkable rows (44×44 checkbox hit target; long-press enters selection mode; tap outside checkbox opens `TaskDetailSheet`): title + linked-note glyph, project dot + code + `StatusChip` + `DueDate` (with `"overdue"` text) + multi-assignee avatar cluster (24px avatars overlapped, `+N` chip, accessible full names), optional clipped single-line 3rd row for `#tags` and custom-field pills.
- Loading skeletons, empty state, and error state with Retry.
- **Selection Mode:** replaces 48px ViewBar with selection bar (`✕ Clear · N selected · Select all`), hides the inline adder and shows pinned bottom bulk bar (`Bulk edit…`, `Archive`) above bottom nav; Android Back exits selection first (`useLayerHistory`).
- **Bulk Edit Sheet:** Status (respecting `status_flow` across selected tasks, noting if mixed statuses restrict a target, prompting once if comment requested), Priority, Project, Assignees — each starts as `"No change"`, sends only changed fields via `POST /api/tasks/bulk-update` with error rollback.
- **Bulk Archive:** confirmation sheet stating count, sets `status: "archived"`, shows 6s **Undo** toast restoring each task's prior status via grouped `POST /api/tasks/bulk-update` calls.
- **Pinned Inline Task Adder (52px, hidden while selecting):** `+ Add task to this list…`; expands into 16px title input + `Add` (stays focused for rapid entry) + tappable defaults caption (`C7801 · Jose · TODO`) derived from active filters; if newly created task is hidden by active filters, shows toast `"Added — hidden by current filters"` with `Clear filters`.

### 2.5 Kanban Board View (`mobile/src/tasks/TaskKanbanView.tsx`)
- **Horizontally scrollable snap column tab strip** derived dynamically from `BOARD_COLUMNS` (`To do`, `Blocked`, `In progress`, `In review`, `Done`) plus leading `Backlog` if backlog tasks exist in the dataset and trailing `Other` if any tasks fall outside standard columns (e.g. `archived` when `Show archived` is on) — so **zero tasks are ever hidden**. Each tab shows label + mono count; active tab auto-scrolls into view with brass indicator.
- **CSS `scroll-snap-x` horizontal pager** (`100%` width columns, `overscroll-behavior: contain` per column, ~16px left-edge safe zone for Android back gesture, mount active column ±1 neighbours). Sync active tab on scroll settle; tab tap smooth-scrolls (jumps under `prefers-reduced-motion`).
- **Rich Kanban Card** (≤160px dense layout, tap opens `TaskDetailSheet`): Row 1 title (3-line clamp) + `Move ▾` (`≥44px` hit target, `stopPropagation`); Row 2 project dot+code + `◆ milestone` pill + `BLOCKED` badge; Row 3 up to 2 custom-field pills (with 3px option colour left bar) + `+N`; Row 4 up to 2 `#tags` + `+N`; Footer linked-note filename pill + `DueDate` + multi-assignee `AvatarCluster`.
- **`Move ▾` Bottom Sheet:** lists `allowedStatuses(space.status_flow, task.status)`, disabled `"current"` row, `"comment"` badge where `commentRequested` is true. Comment-requested transitions open **Status Change Comment Dialog** (`Cancel`, `Skip comment`, `Move & comment` posting via `POST /api/tasks/{id}/comments`). Optimistic move with rollback + error toast on failure; success toast `"Moved to <Column> · View"` without jumping the user's column unless they tap `View`.
- **Pinned Inline Column Card Adder:** `+ Add card to <Column>…` pre-setting `status` and project filter defaults, showing `show_inline` custom fields + `"More"` disclosure; hidden with one-line reason if `status_flow` disallows creating in that column (or column is `Other`/`archived`).

### 2.6 Auto-Saving Task Detail Sheet (`mobile/src/tasks/TaskDetailSheet.tsx`)
- Replaces M1's read-only `TaskPreviewSheet` everywhere (`TasksTab`, `LinkedTasks`, `NoteMarkdown` `ref:task` pills).
- Tall sheet (~92% height) with handle, `TASK #<id> · <Space>`, `StatusChip`, polite live-region auto-save status (`saving…` / `saved HH:MM` / tappable `couldn't save · Retry`), `⋮` menu (`Delete task` in danger red → confirm sheet stating soft-delete recovery via Desktop Version History → `DELETE /api/tasks/{id}`), and `✕` Close (flushes pending saves before closing; keeps sheet open with error if flush fails).
- Internal stack (`taskIdStack`) so tapping a dependency row opens that task inside the same sheet with a Back arrow to return.
- Disables editable inputs cleanly when connection is `offline`.
- **Fields:**
  - Multiline auto-growing Title (800ms debounce / blur PATCH).
  - Editable `#tags` chips (44px `×` hit areas) + `+ Tag` autocomplete input (`/api/spaces/{id}/tags`).
  - 2-column Core Grid (Assignees & Project span full width at ≤360px): Status (`allowedStatuses` + Status Change Comment Dialog, reverts on Cancel), Priority (`low|normal|high|urgent`), Start date & Due date (amber when overdue; inline validation if `start_date > deadline`), Multi-Assignee picker sheet (`/api/people?space_id=` + free-text entry), Project picker sheet (`/api/projects?space_id=`).
  - Dynamic **Space Custom Fields** (`Space.custom_fields_schema`): `dropdown` (left color bar + option picker sheet), `number` (`inputMode="decimal"`), `checkbox` (44px switch), `date` (native date input), `text`, `person` (single-select People picker), unknown types read-only fallback.
  - **Linked Note:** full-width pill (tap closes sheet, switches to Notes tab, opens note with `returnTo: { tab: "tasks", taskId }` so Back returns to Tasks with this sheet re-opened) + 44px `Unlink` button; when unlinked, `+ Link note` opens searchable note picker (`/api/notes/recent?space_id=`).
  - **Dependencies (collapsible, collapsed by default, summary `N blocked by · M blocks`):** fetched via `GET /api/tasks/{id}/links`; shows `BLOCKED BY` and `BLOCKS` rows with `[STATUS]`, title, due date, 44px `×` unlink (`DELETE /api/links/{link_id}`), amber `⚠` date-conflict warning line (`conflict_reason`), and `+ Add` task picker (`POST /api/links`, surfacing server errors for cycles/self-links).
  - **Description:** rendered via `NoteMarkdown` (inert server paths), `Edit Description` toggles textarea + `Save`/`Cancel` with dirty-close guard.
  - **Discussion Comments:** chronological list (avatar, author, mono timestamp, `NoteMarkdown` body with inert paths; `⋯` menu on comments for Edit `PATCH` & Delete `DELETE` with confirm), plus pinned bottom comment composer (`visualViewport`-aware, `Post` disabled when empty/busy, keeps text on failure).

### 2.7 Notes ↔ Tasks Integration (`mobile/src/notes/Tasks.tsx`, `NoteScreen.tsx`, `EditorToolbar.tsx`, `App.tsx`)
- Replace `TaskPreviewSheet` with `TaskDetailSheet`.
- Render `LinkedTasks` card even when empty so users can tap **`+ Link task`** (44px row opening a picker to link an existing task via `PATCH /api/tasks/{id} { note_path }` OR create a new linked task via `POST /api/tasks`).
- Enable **`Reference task`** in `EditorToolbar.tsx` Attach menu (opens task picker, inserts `[title](/tasks/backlog?taskId=<id> "ref:task")` matching Desktop's `referencePill.tsx`).
- Wire `returnTo` in `App.tsx` so opening a Linked Note from `TaskDetailSheet` and pressing Back returns cleanly to Tasks with that task sheet re-opened.

---

## 3. Automated Test & Screenshot Matrix (`mobile/tests/mobile-tasks.spec.ts`)
- Keep all 33 existing M1 tests passing (`mobile-notes.spec.ts`).
- Add `mobile-tasks.spec.ts` covering all behaviours and capturing the 19 screenshot groups at `390×844` (plus board & detail sheet at `360×740`):
  1. List view default with 5+ rows (overdue, multi-tag, linked-note glyph).
  2. Saved View dropdown sheet (`LIST`/`BACKLOG` tags, dirty dot, `+ View`).
  3. List with `Save view` dirty chip + active `Project` chip.
  4. Filter sheet top/bottom (custom fields + `Show archived`, zero Gantt controls).
  5. Selection mode (2 selected, bulk bar visible, adder hidden).
  6. Bulk edit sheet.
  7. Inline adder expanded with keyboard up.
  8. Empty state, error state with retry, and loading skeleton.
  9. Board view first column with tab counts.
  10. Board scrolled to `In review` (5th column) + `Other` tab.
  11. Rich card stress case (milestone, blocked, 2 custom fields + `+N`, linked note, overdue, avatar cluster `+N`).
  12. `Move ▾` sheet with "comment" hint + Status Change Comment Dialog with keyboard up.
  13. Board column adder expanded.
  14. Task detail sheet top, middle (space fields, linked note, dependencies with amber conflict), bottom (description with inert `Y:\…`, comments, pinned composer).
  15. Detail sheet saving / saved / failed-save states.
  16. Assignee picker, project picker, status picker, note picker.
  17. Notes screen `LinkedTasks` `+ Link task` + task picker + editor Attach `Reference task`.
  18. Alternate space with different `status_flow` and custom fields.
  19. Offline state on Tasks tab (disabled inputs + banner).
- Explicit assertions:
  - `gantt` view never appears in any selector.
  - Saved view with `is_gantt_task` / `gantt_color_by` round-trips unchanged on `PUT /api/views/{id}`.
  - `Save view` dirty chip appears on filter change, NOT on search or sort change.
  - Status moves respect `status_flow` and comment prompt (`Cancel`, `Skip comment`, `Move & comment`).
  - Tasks in `in_review` and `backlog` are reachable on Kanban.
  - Auto-save debounce + flush on close (and keeps sheet open if flush fails).
  - Inert server path in description & comments has no `<a>` and triggers zero `/api/local-files/*` requests.
  - Linked note tap → Back returns to Tasks tab with `TaskDetailSheet` re-opened.
  - Space switch clears selection, filters, active view, and board position.
- Run `npm run typecheck`, `npm run build`, and `npx playwright test` in `mobile/`.

---

## 4. Manual Verification Steps for Jose (After Delivery)
1. Reload [https://designer.tailf76a98.ts.net/m/](https://designer.tailf76a98.ts.net/m/) on Android Chrome (or reopen the installed PWA) and tap the **Tasks** tab.
2. Confirm desktop-synced **List** and **Kanban** saved views appear in the dropdown (with **no Gantt** views), and switch between **List** and **Board** modes.
3. Test filtering (`Project`, `Assignee`, `+ Filters` including Space custom fields and `Show archived`), verify `Save view` appears only on filter changes (not search or sort), and test multi-select **Bulk edit** / **Archive + Undo**.
4. In **Kanban**, swipe horizontally through columns (`Backlog` if present, `To do`, `Blocked`, `In progress`, `In review`, `Done`), tap **`Move ▾`** on a card (confirm transitions respect your space's status flow and comment prompt), and add a card inline.
5. Open a task to test the auto-saving **Task Detail Sheet** (title, tags, status/priority/dates, multi-assignees, project, custom fields, dependencies with date-conflict warning, description edit with inert `Y:\…` path, comments Post/Edit/Delete).
6. Tap the **Linked Note** pill inside a task, confirm it opens the note, then press Android Back to verify it returns straight to **Tasks** with that task sheet open.
7. Open a note and verify **`+ Link task`** in `LinkedTasks` and **Attach → Reference task** in Draft Editor both work and stay synced with Desktop.

---

## 5. Jose M2 Phone-Testing Feedback (Items A–F)

Branch: `phase-23-mobile-pwa-tasks` (`mobile/`-only UI work, delegated to Iris). Do **NOT** merge to `main` and do **NOT** push. Keep zero `/api/local-files/*` calls, zero Gantt UI/filters, and inert selectable `<span>` rendering for all server paths (`Y:\…`, `\\server\…`, `file:…`, `smb:…`).

### A) Rich text editing for task descriptions and comments
- Create a shared **`mobile/src/notes/CompactRichEditor.tsx`** built on the existing TipTap v3 + `@tiptap/markdown` + `mobileNoteFormatting.ts` stack (matching `MobileNoteEditor`):
  - Extensions: `StarterKit.configure({ link: false, paragraph: false, heading: false })`, `NoteLink` (preserving server paths without opening), `AlignedParagraph`, `AlignedHeading`, `AlignedBlocks`, `ColoredTextStyle`, `Color`, `TaskList`, `TaskItem.configure({ nested: true })`, `TableKit` + `ColoredTable`/`ColoredTableCell`/`ColoredTableHeader` (for lossless round-trip of desktop tables in task descriptions), `SizedImage.configure({ inline: true, allowBase64: false })`, `InlineMath`, `BlockMath`, `Markdown`, `ReferencePill` (with the new Item F ReactNodeView), and `UploadChip` (supporting camera & gallery image uploads via `downscaleImage` + `uploadImage(spaceId, ...)`).
  - Extract the paste-web-URL → `referencePill` + `fetchUrlMetadata` handler from `MobileNoteEditor.tsx` into a shared helper so pasting an `http(s)://` URL in descriptions or comments also auto-creates a link pill (never for server paths).
  - Extend **`mobile/src/notes/EditorToolbar.tsx`** with an `embedded?: boolean` prop (omits `paddingBottom: var(--sab)`, fits cleanly inside a rounded editor card, makes `notePath?: string` optional defaulting to `""`).
  - **Critical CSS & DOM pitfalls to enforce:**
    1. In `mobile/src/index.css`, `.ProseMirror { min-height: 40vh; }` is currently global — scope `min-height: 40vh` so `CompactRichEditor` uses compact heights (e.g. `min-height: 44px` for the new-comment composer, `min-height: 96px` for edit-comment, `min-height: 140px` for description, each scrolling cleanly inside a bounded `max-height`) while keeping `font-size: 16px` inside `.ProseMirror` (prevents iOS focus zoom) and `user-select: text` inside `.chrome` sheets.
    2. **Never wrap `CompactRichEditor` in a `<form>`** (HTML forbids nested `<form>`, and `EditorToolbar`'s `WebLinkForm` is a `<form>`). Use a plain `<div>` and explicit `onClick` handlers for Post / Save / Move & comment!
    3. Ensure `CompactRichEditor`'s outer wrapper does NOT have `overflow-hidden` so `EditorToolbar` popovers (`bottom-full`) are never clipped; also ensure `embedded` popovers inside a scrolling sheet (`scroll-y`) position cleanly above/within the viewport without clipping.
  - Wire `CompactRichEditor` into **`mobile/src/tasks/TaskDetailSheet.tsx`**:
    1. **Task description editing** (`descEdit` — replacing the `<textarea>`, keeping Cancel / Save buttons and dirty-check discard confirmation).
    2. **New comment composer** (in the `Sheet` footer — replace `<form>` + `<textarea>` with plain `<div>` + `CompactRichEditor`; keep compact 1-line look when empty & unfocused, revealing the compact formatting toolbar when focused or non-empty, with a clear `Post` button; clear editor cleanly after posting; respect `offline` read-only state).
    3. **Edit existing comment** (`editingComment` — replacing the `<textarea>`, keeping Cancel / Save).
    4. Also wire `onOpenImage` on `NoteMarkdown` in `TaskDetailSheet.tsx` to open `Lightbox` when tapping an image in a description or comment.
  - Wire `CompactRichEditor` into **`mobile/src/tasks/Pickers.tsx` `StatusMoveSheet`** (status-change comment dialog — replace `<form>` + `<textarea>` with plain `<div>` + `CompactRichEditor` so status-change comments also support rich text).

### B) Fix padding & alignment on the `Move ▾` drop-down
- **`mobile/src/tasks/TaskKanbanView.tsx` (`Card`):**
  - Root cause confirmed in `m2-11-rich-card.png`: the `Move ▾` button was `absolute right-0 top-0 h-11 w-11` (`44px` wide), causing the `~62px` pill inside to protrude ~9px past the right border of every Kanban card, and `pr-11` on the title left insufficient clearance.
  - Fix: change the button to `absolute right-1 top-1 flex h-11 items-center justify-end px-2` (≥44px hit target, flush inside card border), give the inner pill balanced padding `flex h-7 items-center gap-1 rounded-lg border border-border-light bg-surface-panel px-2.5 font-mono text-xs text-text-secondary`, and change the card title right padding from `pr-11` to `pr-[84px]` so titles never collide with `Move ▾`.
- **`mobile/src/tasks/Pickers.tsx` (`StatusMoveSheet`):**
  - Add vertical breathing room (`py-1.5` / `pb-2`) to the listbox wrapper so the bottom status option isn't jammed against the bottom edge (as seen in `m2-12a-move-sheet.png`), keep `min-h-[52px] px-4 py-2.5` on rows, and give the `comment` badge balanced padding `px-2.5 py-0.5`.
- Add a Playwright geometry assertion checking that `Move` button's bounding box `x + width <= card.x + card.width` (strictly inside the card border).

### C) Richer task creation with Space fields, Assignee, Owner, collapsible filterable fields & view-filter pre-fill
- Add `is_milestone?: boolean` to `TaskPatch` in `mobile/src/lib/types.ts` (already supported by `POST /api/tasks` in `backend/schemas.py`).
- Add a pure exported helper **`prefillTaskFromFilters(filters: ViewFilters, opts: { space?: Space | null; me?: Person | null; lockedStatus?: TaskStatus | null })`** in `mobile/src/lib/views.ts` (or `tasksApi.ts`):
  - `project_id`: `filters.project_id.length === 1 ? filters.project_id[0] : null`
  - `assignees`: if `filters.assignee.filter(Boolean).length > 0` → those named assignees; else if `filters.assignee.includes("")` (Unassigned-only filter) → `[]`; else `me?.name ? [me.name] : []`
  - `status`: if `lockedStatus` (Board column) → `lockedStatus`; else if `filters.status.length === 1 && filters.status[0] !== "archived"` → `filters.status[0]`; else first allowed status in `status_flow` (default `"todo"`)
  - `priority`: `filters.priority.length === 1 ? filters.priority[0] : "normal"`
  - `tags`: `filters.tag ? [filters.tag] : []`
  - `is_milestone`: `filters.is_milestone === true`
  - `custom_fields`: map every `[fieldId, raw]` in `filters.custom_fields` using `space?.custom_fields_schema` (`checkbox` → `raw === "true"` when true; `number` → `Number(raw)` if finite; `dropdown` / `person` / `date` / `text` → `raw`) — so e.g. Spirit Yachts' `Job type` and `Owner` filters pre-fill directly.
  - `deadline` / `start_date`: pre-fill cleanly when constrained by `due_after`/`due_before`/`has_deadline === true` or `start_after`/`start_before`/`has_start_date === true` (if both bounds exist pick the matching date, clamping so `start_date <= deadline` is always valid).
  - Never set or expose `is_gantt_task` or `gantt_color_by`.
- Create a shared **`mobile/src/tasks/CreateTaskSheet.tsx`** (`<Sheet tall ...>`) used by **both** List mode (`+ Add task to this list…`) and Board mode (`+ Add card to <Column>…`):
  - **Top always-visible fields:**
    1. **Title** (`data-autofocus autoFocus`, required, enter-to-submit or sticky `Add task` button in footer)
    2. **Assignees** (multi-select People button with `AvatarCluster` + names → opens searchable multi-select `OptionSheet` with `allowCustom`)
    3. **Space fields** (all fields in `space.custom_fields_schema`, e.g., `Job type` dropdown with colour bar + `Owner` person picker via searchable `OptionSheet` + `checkbox` switch + `date`/`number`/`text` — properly supporting EVERY custom field type, never falling back to raw text input for `person` or `checkbox`)
  - **Collapsible section: `More fields`** (collapsed by default, with a count/summary badge showing pre-filled/non-default values like `Project: C7801 · Priority: High · #survey` so the user can see at a glance what was pre-filled from the view filters, and tap to expand/edit):
    - **Project** (searchable `OptionSheet` single-select with swatch + clear)
    - **Status** (respecting `canCreateIn(space?.status_flow, s)` — pre-filled with the active Board column in Board mode, or active List filter status in List mode)
    - **Priority** (`TogglePill`s: Low / Normal / High / Urgent)
    - **Start date** & **Due date** (`<input type="date">` with start-after-due inline warning)
    - **Tags** (same chip + autocomplete `#tag` input as `TaskDetailSheet`)
    - **Milestone** (`SwitchRow` toggle)
    - **Linked note** (button opening `NotePickerSheet`, with Unlink button when set)
  - Sticky footer: `Cancel` + primary `Add task` button (disabled while title blank or busy; shows inline error and preserves all input on failure).
  - Remove the old limited `defaults` sheet in `TasksTab.tsx` and the inline `ColumnAdder` form in `TaskKanbanView.tsx`, wiring both bottom `+ Add task to this list…` and `+ Add card to <Column>…` buttons to open `CreateTaskSheet` pre-filled from the active view's `filters` (and in Board mode, the active column's `status`). Keep the `"Added — hidden by current filters"` toast if the newly created task doesn't match the current query.
  - Update existing Playwright tests in `mobile/tests/mobile-tasks.spec.ts` that previously targeted the old inline `list-adder-open` / `New task defaults` sheet to work with `CreateTaskSheet`, and add thorough tests for pre-filling from active view filters (including Space fields like `Owner`/`Job type`, Assignees, Project, Tag, Priority, Milestone, Status) in both List and Board modes.

### D) Add Assignee(s) field to `+ Filters` (`FiltersSheet`)
- In **`mobile/src/tasks/TaskFilterSheets.tsx` (`FiltersSheet`)**:
  - Add an **`Assignees`** section (near the top, right after Status or first section) allowing multi-select toggling of `Unassigned` (`""`), every person in `people` (showing `"you"` hint on `is_me`), plus any custom assignee value already in `draft.assignee` not in `people`.
  - If `people.length > 8`, include a compact inline filter input inside the Assignees section so long rosters stay easy to navigate; use the same `TogglePill` multi-select style as Priority & Status so toggling immediately updates `draft.assignee` and the live `Apply (N results)` button count.
  - Verify `Reset` clears `draft.assignee`, and `Apply` updates `filters.assignee` in `TasksTab` (keeping the top `Assignee` chip in sync; keep `moreFilterCount` in `mobile/src/lib/views.ts` unchanged so `assignee` isn't double-counted on both the `Assignee` chip and the `+ Filters` badge).

### E) Any-order multi-keyword search when adding a task reference (and pickers/search)
- Add a shared helper **`matchesKeywords(haystack: string, query: string): boolean`** (in `mobile/src/lib/tasksApi.ts`): splits `query.trim().toLowerCase()` on whitespace `\s+` into tokens and returns `tokens.every((tok) => text.includes(tok))`.
- Use `matchesKeywords` in:
  1. **`TaskRefPicker`** in `mobile/src/notes/EditorToolbar.tsx` — search across `${t.title} #${t.id} ${t.id} ${t.project_code ?? ""} ${STATUS_LABELS[t.status]} ${t.tags.join(" ")} ${t.assignees.join(" ")}` so typing e.g. `"C7801 steel"` or `"steel C7801"` or `"keel plate rules"` matches in any order.
  2. **`NotePicker`** in `mobile/src/notes/EditorToolbar.tsx` — search across `${n.title} ${n.path} ${(n.tags ?? []).join(" ")}` in any order.
  3. **`OptionSheet`** in `mobile/src/tasks/Pickers.tsx` — add optional `keywords?: string` on `Opt` and filter with `matchesKeywords(`${o.label} ${o.sub ?? ""} ${o.badge ?? ""} ${o.keywords ?? ""}`, q)`; pass `tags` & `assignees` in `keywords` from `TaskPickerSheet` (`mobile/src/tasks/TaskPicker.tsx`).
  4. **`matchesSearch`** in `mobile/src/lib/tasksApi.ts` — match every whitespace-separated token (stripping leading `#` per token) in any order.

### F) Desktop-style task reference pills (icon + live status badge)
- Create **`mobile/src/notes/RefPill.tsx`**:
  - **`PillIcon({ kind, size = 13 })`**: Desktop's crisp SVGs — checkbox-with-check for `task`, document page for `note`, globe for `url`.
  - **`useTaskPillInfo(taskId: number | null)`**: shared module-level cache + in-flight dedupe map fetching `GET /api/tasks/${taskId}` (using plain `fetch(apiUrl(...))` directly OR catching errors silently without triggering `reportFetch(false)` on 404/mocked M1 tests so unmocked M1 tests never trip offline state), subscribed to `TASK_CHANGED` window events so status/title updates live.
  - **`TaskPillContent`**: renders `<PillIcon kind="task" />` (tinted with `statusColor` when loaded, else accent `#f2b544`), optional compact coloured status tag `[STATUS]` (using `STATUS_LABELS[status].toUpperCase()` in `font-mono text-[11px] font-semibold` with `statusColor(space?.status_colors, status)` when loaded — skip assignee tag on mobile so pills never crowd on 390px screens), and `<span className="reference-pill-label">{label}</span>`.
  - Also render `<PillIcon kind="note" />` (in `#6cb6ea`) on note pills and `<PillIcon kind="url" />` (in `#97a5ae`) on web URL pills for complete Desktop visual distinction.
- Wire into BOTH:
  1. **`mobile/src/notes/NoteMarkdown.tsx`**: render task, note, and url pills with `PillIcon` (and live status tag for `task` pills), preserving `InertPath` for all server paths.
  2. **`mobile/src/notes/mobileNoteFormatting.ts`** (`ReferencePill` extension): add `addNodeView() { return ReactNodeViewRenderer(MobilePillNodeView, { as: "span" }); }` so task, note, and url pills in TipTap editors (Notes draft editor, Task description editor, Task comment editors) show the exact same icons + live status tag while preserving Jose's M1 fixed `12px` border-radius wrapping padding and `inert-path` rendering for server paths.
- Update `mobile/src/index.css` `.reference-pill` rules as needed so the icon (`flex-none`), compact `[STATUS]` tag (`flex-none`), and wrapping label align cleanly in both single-line viewer pills and multi-line wrapped editor pills without overflowing borders.

### Verification (Iris)
- Add/update Playwright tests in `mobile/tests/` covering A–F (including `Move` bounding box inside card border, `CreateTaskSheet` pre-fill + space fields + collapsible `More fields`, `Assignees` inside `FiltersSheet`, any-order keyword search in `TaskRefPicker` & `TaskPickerSheet`, Desktop-style `ref:task` pills with icon + `[STATUS]` in viewer and draft editor, and `CompactRichEditor` in description, new comment, edit comment, and status-change comment).
- Capture updated screenshots in `mobile/screenshots/` and visually inspect them.
- Verify `npm run typecheck`, `npm run build`, and `npx playwright test` in `mobile/`.

---

## 6. Jose M2 Phone-Testing Feedback — Round 2 (Items A–D)

Branch: `phase-23-mobile-pwa-tasks` (`mobile/`-only UI work, delegated to Iris). Do **NOT** merge to `main` and do **NOT** push. Keep zero `/api/local-files/*` calls, zero Gantt UI/filters, zero `<form>` wrapping `CompactRichEditor`, and inert selectable `<span>` rendering for all server paths (`Y:\…`, `\\server\…`, `file:…`, `smb:…`).

### A) Create task from a note — Desktop-style `/` slash menu AND explicit Create task buttons
- **Extend `mobile/src/tasks/CreateTaskSheet.tsx`:**
  - Support optional `initialTitle?: string`, `initialNotePath?: string | null`, and make `onCreate` return `Promise<unknown>` (or keep `onCreate: (body: Omit<TaskCreate, "space_id">) => Promise<void>` where the caller creates via `createTask` and handles the returned `TaskItem`). Pre-fill `title` from `initialTitle` and `notePath` from `initialNotePath` (and include `Note linked` in `summary`).
- **Add mobile `/` slash command in `mobile/src/notes/mobileSlashCommand.tsx` (zero new npm packages — use TipTap `Extension` / ProseMirror state inspection, IME/virtual-keyboard friendly):**
  - Triggers in `MobileNoteEditor` when the caret is in a non-code textblock (and not inside an inline code mark) and the text before the caret ends with `(?:^|\s)\/([a-z0-9-]*)$` (so `https://example.com/a` and `R5301/file` NEVER trigger it).
  - Offers mobile-relevant items only (NO desktop-only whiteboard/spreadsheet/pdf/listen):
    1. **Task** (`keywords: ["task", "todo", "action", "create", "new"]`) — *"Create a new task and insert it here"*
    2. **Link task** (`keywords: ["reference", "ref", "link", "task"]`) — *"Reference an existing task"*
    3. **Link note** (`keywords: ["note", "page", "link", "reference"]`) — *"Reference another note"*
    4. **Web link** (`keywords: ["url", "web", "link", "http"]`) — *"Insert a web link pill"*
  - Render via `createPortal` anchored near the caret / above the editor toolbar, clamped cleanly inside `window.visualViewport` so Android's keyboard never hides it. Each row is `min-h-11` (`44px`), tappable without losing editor focus (`onPointerDown={(e) => e.preventDefault()}`), and supports `ArrowUp`/`ArrowDown`/`Enter`/`Tab`/`Escape` as well.
  - Picking **Task** deletes the `/query` range and opens `CreateTaskSheet` pre-linked to `notePath` (and pre-filling the matching project if `projects.find(p => p.folder_path && notePath.startsWith(p.folder_path + "/"))`). On submit, creates the task via `createTask(...)`, inserts `[created.title](/tasks/backlog?taskId=${created.id} "ref:task")` + trailing space at the saved caret range, and refreshes `LinkedTasks`.
  - Picking **Link task** / **Link note** / **Web link** deletes the `/query` range and opens the corresponding `EditorToolbar` picker (`task`, `note`, `link`) cleanly (e.g. via an imperative handle `openPopover(kind)` on `EditorToolbar`).
- **Explicit Create task buttons in Notes:**
  1. **`mobile/src/notes/EditorToolbar.tsx`:** Add optional `onCreateTask?: () => void` prop. When provided (in `MobileNoteEditor`), add **`Create task`** right above **`Reference task`** in the `Attach` menu. If the user has text selected in the editor when tapping **Attach → Create task**, pass that selected text as `initialTitle` to `CreateTaskSheet` and replace the selection with the newly created task pill on submit.
  2. **`mobile/src/notes/Tasks.tsx` (`LinkedTasks`):** Keep the existing `+ Link task` button and add a **`+ New task`** button alongside it (e.g. side-by-side footer actions in the `LinkedTasks` card) that opens `CreateTaskSheet` pre-linked to `notePath` (and the note's folder project if matched), so tasks can also be created cleanly from published notes.

### B) Long press to open a task in place from a note
- **Add `RefPillActionsContext` in `mobile/src/notes/RefPill.tsx`:**
  - Provides `{ onOpenTask?: (id: number) => void }` (optional; default `{}`).
  - Wrap `MobileNoteEditor` (wiring `onOpenTask` from `NoteScreen.tsx`) and `TaskDetailSheet`'s `CompactRichEditor` (wiring `openTaskHere`) with `<RefPillActionsContext.Provider>`.
- **Long-press handler in `MobilePillNodeView` (`mobile/src/notes/RefPill.tsx`) when `kind === "task"` and `taskId !== null` and `onOpenTask` exists:**
  - `onPointerDown`: record start `(clientX, clientY)` and start a `450ms` timer; set subtle pressing state (`data-pressing="true"`, e.g. slight brass highlight/scale via CSS) so the hold feels tactile.
  - `onPointerMove`: cancel timer if pointer moves `> 10px`.
  - `onPointerUp` / `onPointerCancel`: cancel timer & pressing state.
  - When timer fires: set `fired` ref, clear pressing state, trigger `navigator.vibrate?.(15)`, and call `onOpenTask(taskId)` to open `TaskDetailSheet` **in place** over the draft note (without leaving or unmounting the editor).
  - Suppress Android's native context menu (`onContextMenu={(e) => e.preventDefault()}`) and text-selection callout (`user-select: none; -webkit-touch-callout: none;`) on interactive task pills (NEVER on `.inert-path` server paths, which stay selectable text with zero open handler).
  - Swallow the trailing click after a long-press so it doesn't interfere; keep short tap selecting the pill atom in ProseMirror (to delete/edit around it), and also support `onDoubleClick={() => onOpenTask(taskId)}` on desktop browsers.
  - Also subscribe to `TASK_CHANGED` inside `MobilePillNodeView` to keep `label` synced via `updateAttributes({ label: change.task.title })` when the task's title is edited in `TaskDetailSheet` (matching Desktop's `referencePill.tsx`).
- **Published Viewer (`mobile/src/notes/NoteMarkdown.tsx`):**
  - Keep existing single-tap `onClick` opening `TaskDetailSheet` in place, AND add the same `450ms` long-press + `onContextMenu={(e) => e.preventDefault()}` + `select-none` behavior (suppressing the trailing `onClick` when long-press already fired) so both tap and long-press open task pills cleanly in place in published notes too.

### C) Integrate Post icon into the comment formatting bar, unpin Attach into the Headings slot
- **Add crisp `Send` icon** (paper-plane / send arrow SVG) to `mobile/src/components/icons.tsx`.
- **Extend `mobile/src/notes/EditorToolbar.tsx` and `mobile/src/notes/CompactRichEditor.tsx`:**
  - Add props:
    - `hideHeading?: boolean` (omit the `H` / Text style button — not needed for comments; when `true` and `submitAction` is provided, **unpin** `Attach (📎)` and place it directly inside the scrollable formatting strip in the exact slot where `H` used to sit, right after `Undo | Redo |`, with `anchors.current.attach` wired so its popover still positions accurately via `fixedBox()`).
    - `submitAction?: { label: string; disabled: boolean; busy: boolean; onSubmit: () => void }` — when provided, render a **pinned right** Send icon button in the `border-l border-border` right slot of the formatting bar (`aria-label={submitAction.label}`, e.g. `"Post comment"`, showing `Spinner` when `busy`, brass/accent styling when enabled and muted when disabled, keeping `onPointerDown={(e) => e.preventDefault()}` so tapping Post doesn't cause an `onBlur` race before `onClick` fires).
- **Wire into `mobile/src/tasks/TaskDetailSheet.tsx` new-comment footer:**
  - Remove the separate `<Button>Post</Button>` beside `<CompactRichEditor>` so the comment composer spans **100% of the footer width**.
  - Pass `hideHeading` and `submitAction={{ label: "Post comment", disabled: !comment.trim() || offline, busy: commentBusy, onSubmit: () => void post() }}` to the footer `<CompactRichEditor>`.
  - When the new comment composer is empty & unfocused (1-line resting state), show a clean full-width 1-line box with a subtle disabled Send icon tucked on the right edge; when focused or non-empty, expand seamlessly with the integrated formatting bar (no `H`, unpinned `Attach` in the `H` slot, pinned Send icon at bottom-right).
  - Also pass `hideHeading` to the **Edit comment** (`TaskDetailSheet.tsx`) and **Status-change comment** (`Pickers.tsx`) `<CompactRichEditor>` instances since headings aren't needed in comments (keeping their Attach button accessible).

### D) Subtle, compact Save & Cancel buttons for comment editing and task description
- In **`mobile/src/tasks/TaskDetailSheet.tsx`** (both Task Description edit AND Edit Comment):
  - Replace the two giant full-width `flex-1` `<Button>` elements with a calm, compact, **right-aligned** inline action row directly below `<CompactRichEditor>` (`mt-1.5 flex items-center justify-end gap-2`):
    - **`Cancel`**: understated ghost/text button (`-my-1 flex h-11 items-center rounded-lg px-3 text-sm font-medium text-text-secondary active:bg-surface-active`) — visually compact & calm while keeping a 44px vertical tap target.
    - **`Save`**: compact subtle brass-tinted pill button inside a 44px tap target (`-my-1 flex h-11 items-center` wrapping a `flex h-8 items-center rounded-lg border border-accent/50 bg-accent/15 px-3.5 text-sm font-medium text-accent` pill, disabled at `opacity-40`, active press feedback) — matching the calm dark UI instead of giant bright yellow blocks.
  - Preserve existing dirty-discard confirmation on Description Cancel and disabled state when edited comment is empty.

### Verification (Iris)
- Add/update Playwright tests in `mobile/tests/` covering Round-2 Items A–D (including `/` slash menu + `CreateTaskSheet` pre-linked + pill insertion, `https://` & folder paths NOT triggering slash menu, Attach → `Create task` with selected text, `LinkedTasks` `+ New task`, long-press on task pill in draft note opening `TaskDetailSheet` in place without losing editor state, live title sync via `TASK_CHANGED`, full-width composer with Send icon pinned right / `Attach` unpinned in `H`'s slot / no `H` button, and subtle right-aligned `Cancel`/`Save` buttons).
- Capture updated screenshots in `mobile/screenshots/` with prefix `m2f2-` and visually inspect them.
- Verify `npm run typecheck`, `npm run build`, and `npx playwright test` in `mobile/`.

---

## 7. Subtle Collapsible `References` Container (Backend + Desktop + Mobile)

Branch: `phase-23-mobile-pwa-tasks`. Do **NOT** merge to `main` and do **NOT** push. Replace the bulky `Linked tasks` / `Linked conversations` banners on **both Mobile and Desktop** with a subtle, collapsed-by-default **`References`** collapsible container holding **Tasks**, **Linked notes** (incoming backlinks + outgoing note links), and **Conversations**.

### 7.1 Backend (`backend/` only — Jibby)
- **`backend/schemas.py`:**
  - Add `NoteReference(NoteSummary)` with `direction: Literal["incoming", "outgoing", "both"]`.
  - Add `NoteReferencesResponse(BaseModel)` with `path: str` and `linked_notes: list[NoteReference] = Field(default_factory=list)`.
- **`backend/main.py`:**
  - Add `GET /api/notes/references` taking `path: str` and `space_id: int = spaces.DEFAULT_SPACE_ID` (resolving space content root via `_space_id_or_404` / `spaces.content_dir`; validate `path` via `file_layer.resolve_note_path(path, root)` returning `400` on traversal/invalid path and `404` if the note file does not exist).
  - Scan all non-hidden `.md` files in `root` (`file_layer.list_notes("**/*.md", notes_dir=root)` skipping `_hidden(p)`):
    - Parse markdown link targets (skipping fenced code blocks and inline code spans) matching:
      1. `/note?…` URLs whose `space` param matches `space_id` (or is omitted), `root` is not `"templates"`, and URL-decoded `path` matches an existing non-hidden `.md` note in `root`.
      2. Direct `.md` markdown links (not `http://`, `https://`, `mailto:`, `file:`, `smb:`, drive-letter `^[A-Za-z]:`, UNC `\\`, `/api/`, or `/tasks/`), URL-decoded and checked both space-relative (`target.lstrip("/")`) and relative to the linking note's parent directory (`PurePosixPath(source).parent / target`).
    - Exclude self-links (`target == normalized_path`).
    - Compute `outgoing` (links inside `path`) and `incoming` (other notes linking to `path`).
    - Return `linked_notes` with `direction` (`"both"`, `"incoming"`, or `"outgoing"`) using `spaces.note_summary(p, root)`, sorted deterministically (`both`, `incoming`, `outgoing`, then title case-insensitive).
- **`backend/tests/test_note_references.py`:**
  - Test outgoing `/note?space=1&path=... "ref:note"`, URL-encoded spaces (`C7801/Rig%20loads.md`), relative sibling link (`./other.md`), incoming backlinks, mutual (`direction="both"`), ignoring code blocks / self-links / external URLs / task links / server paths / hidden `.attachments` / other-space `/note?space=2&path=...` links, `404` on missing note, and `400` on path traversal.
  - Run `pytest` in `backend/` and verify all tests pass (`0` failed).

### 7.2 Desktop & Mobile UI (`desktop/` & `mobile/` — Iris)
- **Remove the bulky banners** on both platforms:
  - **Mobile:** replace the always-open `LINKED TASKS · N / + Link task | + New task` banner card in `NoteScreen.tsx` (published viewer) and `MobileNoteEditor.tsx` (draft editor).
  - **Desktop:** replace the separate always-expanded `Linked tasks` card AND `Linked conversations` card / `"No linked conversations. + Link chat"` line in `desktop/src/pages/NotePage.tsx` (for both regular notes and whiteboard notes).
- **Subtle collapsible `References` container (collapsed by default; resets to collapsed when switching to another note):**
  - **Collapsed header:** a single calm, understated inline disclosure row directly below tags/properties — NO heavy raised box, NO bulky border or tall padding:
    - Small rotating chevron (`▸` → `▾`) + `References` + quiet inline summary of non-zero counts (e.g. `References · 2 tasks · 1 note · 1 chat`; when all counts are 0, just `References` in quiet muted text).
    - Desktop: compact ~`28–32px` inline trigger (`text-xs text-text-muted hover:text-text-primary`, `print:hidden`).
    - Mobile: compact visual height (`~32–36px`) with a `44px` tap target via negative vertical margin (`-my-1 flex min-h-11 items-center gap-2`).
  - **Expanded panel:** calm recessed subtle container (`rounded-lg border border-border-default/70 bg-surface-panel/60` on Desktop; `rounded-xl border border-border/80 bg-surface-panel/60` on Mobile) holding three compact sections:
    1. **Tasks** (`GET /api/tasks?space_id=&note_path=`):
       - Lists linked tasks (Desktop: opens `TaskPanel` on click, keeps project/status/assignee/due metadata + subtle `Backlog` link in section header; Mobile: opens `TaskDetailSheet` on tap, shows title + `StatusChip` + `DueDate`, with subtle compact right-aligned `+ Link` and `+ New` actions in the `TASKS` sub-header keeping 44px touch targets).
       - Quiet `"None"` muted text when 0 tasks are linked.
    2. **Notes** (`GET /api/notes/references?space_id=&path=`):
       - Lists linked notes (each row clickable — Desktop `<Link to={notePath(spaceId, n.path)}>`, Mobile `onOpenNote(n.path)` — showing doc icon, title, subtle folder path, and subtle direction tag `mentions this` / `linked` / `mutual`).
       - Quiet `"None"` muted text when 0 notes are linked.
       - Refreshes automatically when the note changes or is saved.
    3. **Conversations** (`GET /api/chat/history?space_id=&note_path=`):
       - **Desktop:** preserves 100% of existing `LinkedChats` functionality (list of linked threads sorted by `updatedAt`, click opens via `openChatThread`, `×` unlinks via `setChatThreadLink`, plus subtle `New chat` and `+ Link` popover in the `CONVERSATIONS` sub-header; stays synced via `CHAT_HISTORY_UPDATED`).
       - **Mobile:** fetches `GET /api/chat/history?space_id=&note_path=` silently (plain `fetch` catching errors without tripping offline state, same pattern as `GET /api/notes/references` & `RefPill.tsx`), lists linked threads (chat icon, title, message count & relative time; tapping shows a calm toast noting mobile Co-Pilot chat arrives in Milestone 3), or quiet `"None"` when 0.
- **Mobile implementation files:**
  - Create `mobile/src/notes/NoteReferences.tsx` (replacing `LinkedTasks` usage in `NoteScreen.tsx` and `MobileNoteEditor.tsx`; pass `onOpenTask`, `onOpenNote`, `refreshKey`, `onChanged`). Pass `onOpenNote` into `MobileNoteEditor` from `NoteScreen.tsx` so clicking a linked note inside `References` while editing flushes the draft and opens that note cleanly.
  - Keep zero `/api/local-files/*` calls and keep inert server paths strictly untouched.
- **Desktop implementation files:**
  - Refactor `LinkedTasks` + `LinkedChats` in `desktop/src/pages/NotePage.tsx` (or extract `desktop/src/components/NoteReferences.tsx`) into the unified subtle collapsible `References` container, keeping `print:hidden`, `useTaskChanges`, `onTaskCreated`, `CHAT_HISTORY_UPDATED`, and refreshing `GET /api/notes/references` on note load and after save.
- **Tests & Screenshots (Iris):**
  - **Mobile (`mobile/tests/`):** mock `GET /api/notes/references` & `GET /api/chat/history`; update existing tests looking for `Linked tasks` / `+ Link task` / `+ New task` to expand `References` first; add tests verifying collapsed-by-default subtle height (`< 48px`), summary counts, expanding to reveal Tasks (`+ Link`, `+ New`, open task), Linked notes (tap navigates), and Conversations, plus re-collapsing; capture `m2f3-references-collapsed.png`, `m2f3-references-expanded.png`, `m2f3-references-empty.png` in `mobile/screenshots/`; run `npm run typecheck`, `npm run build`, and `npx playwright test` in `mobile/`.
  - **Desktop (`desktop/tests/`):** add `desktop/tests/note-references.spec.ts` verifying collapsed-by-default `References` trigger on both published & draft notes, summary counts, expanding to show Tasks (opens `TaskPanel`), Linked notes (navigates), and Conversations (opens chat, `+ Link` popover, `New chat`, unlink `×`), capturing `desktop/screenshots/note-references-collapsed.png` and `desktop/screenshots/note-references-expanded.png`; run `npm run typecheck`, `npm run build`, and `npx playwright test tests/note-references.spec.ts tests/reference-pills.spec.ts tests/note-tags.spec.ts tests/chat-history-sync.spec.ts` in `desktop/`.

---

## 8. Compact Notes Tree/Recent Toggle (`mobile/` only — Iris)

Branch: `phase-23-mobile-pwa-tasks` (`mobile/`-only UI work, delegated to Iris). Do **NOT** merge to `main` and do **NOT** push.

- **`mobile/src/components/icons.tsx`:**
  - Add crisp `TreeView` icon (vertical stem + three branching horizontal rungs, matching Jose's sketched tree icon) and `Clock` icon (for Recent).
- **`mobile/src/notes/NotesBrowser.tsx`:**
  - Remove the full-width `Tree | Recent` segmented bar below the search box, reclaiming vertical space above the notes list.
  - Update the `KNOWLEDGE BASE / Notes` header row to a flex row (`flex items-end justify-between gap-3 px-4 pt-4`) with the title block on the left and, when `!searching`, a compact 2-icon segmented toggle on the right:
    - Container: `role="tablist" aria-label="Notes view"` with `flex h-9 flex-none overflow-hidden rounded-lg border border-border-light bg-surface-panel` (matching `TasksTab`'s `List | Board` segmented control).
    - Left tab: `role="tab" aria-label="Tree" title="Tree" aria-selected={view === "tree"}` — `flex h-9 w-11 items-center justify-center` with `bg-accent/15 text-accent` when active, `text-text-secondary` otherwise, rendering the `TreeView` icon (`size={18}`).
    - Right tab: `role="tab" aria-label="Recent" title="Recent" aria-selected={view === "recent"}` — `flex h-9 w-11 items-center justify-center border-l border-border-light` with `bg-accent/15 text-accent` when active, `text-text-secondary` otherwise, rendering the `Clock` icon (`size={18}`).
    - Preserve `role="tablist"`, `role="tab"`, `aria-label="Tree"`, `aria-label="Recent"`, and `!searching` visibility so all existing `mobile-notes.spec.ts` assertions continue to work cleanly.
- **Playwright verification (`mobile/tests/mobile-notes.spec.ts`):**
  - Add assertions verifying the `Notes view` `tablist` sits in the header row (above the search input, right-aligned beside `Notes`, width `<= 100px`), toggles between Tree and Recent, and hides during search.
  - Regenerate and visually inspect `mobile/screenshots/01a-tree-collapsed.png` and `mobile/screenshots/04b-recent.png`.
  - Run `npm run typecheck`, `npm run build`, and `npx playwright test` in `mobile/`.
