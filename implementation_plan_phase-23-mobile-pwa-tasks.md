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
