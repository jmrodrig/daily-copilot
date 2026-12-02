# Daily Co-Pilot System — Project Plan

## 1. Functional Requirements
A personal AI co-pilot designed to manage daily workflows against real project Gantt charts (C7801, R5301, P5002) rather than ad hoc urgency.
- **Capture App (Android):** Fast logging of ad hoc inputs, tagged by source/project/priority.
- **Email Intake:** Automated saving of relevant emails to a markdown drop folder, tagged by priority and project.
- **Daily Triage Engine:** Ranks tasks and subtasks daily based on Gantt data, float, and recent completion history.
- **Evening Check-in:** Closes the loop, updates tomorrow's ranking, and logs time.
- **Meeting Prep Briefs:** Consolidates prior notes, plan checks, and open items for recurring meetings.
- **Weekly Rollup:** Pre-fills timesheets and separates project work from ad hoc noise.
- **Knowledge Base:** Markdown-backed wiki with templates, notes graph, and forwarded email archive.
- **Co-Pilot Chat:** Conversational agent reading/writing the knowledge base with per-user access modes (Read only, Ask first, Write directly).
- **Version History:** Unified SQLite audit trail capturing full JSON snapshots and the "source" (actor/model) for every change to DB rows and notes, using soft deletes.

## 2. Phase Status
- **Phase 0 — Foundations:** **Complete**
- **Phase 1 — Gantt Ingestion:** **Complete**
- **Phase 1.5 — Version History:** **Complete**
- **Phase 2 — Capture App:** **Complete**
- **Phase 3 — Email Intake:** **Blocked (Waiting on IT)**
- **Phase 4 — Desktop App Core:** **Complete**
- **Phase 5 — Triage Engine:** **Complete**
- **Phase 6 — Evening Check-in:** **Complete**
- **Phase 7 — Co-pilot Chat and Agent:** **Complete**
- **Phase 8 — UI Realignment & Slash Commands:** **In Progress**
- **Phase 9 — Confluence/Jira Hybrid Architecture:** **In Progress** (Spaces, flexible Content folders, DB-backed Task Engine and Templates implemented on branch `phase-9`)
- **Phase 10 — Tags UI & Bulk Ingestion:** Pending (Custom frontend tag filtering and bulk data pipeline)
- **Phase 11 — Android App Expansions:** Pending (Morning brief, Triage, and Evening check-in on the mobile app)
- **Phase 12 — Annotations Engine:** Pending (Inline PDF/image viewing, vector drawing tools, sidecar storage, and spatial comments)
  - *Constraint:* Must incorporate and build on top of the existing image markup feature in the app. Do not build from scratch. Do not make architectural assumptions; explicitly ask the user for design decisions.

## 3. Pending Decisions
- None currently.

## 4. Open Risks
- **Behavioral Reversion:** Reliance on Jose manually capturing/forwarding tasks. Need to monitor if this reverts to the old notebook habit.
- **Ranking Drift:** Risk of the engine learning to bury tasks that are habitually deferred. Completion history must remain a *light tiebreaker* only.
- **Bulk Ingestion Pipeline:** Technical design for ingesting PDFs/Excel/Word reference materials is still high-level and needs refinement in Phase 10.
- **Meeting Notes:** Future evolution from manual entry to automated listening mode remains to be investigated.

## 5. Deviations Log
- **2026-11-27:** *Technical SVG Illustrations (Phase 20).* Added procedural 4-layer engineering SVG illustrations across Co-Pilot chat, notes, and whiteboards (`backend/illustrations.py`, multimodal image attachments in `backend/agent.py`, and `desktop/src/illustrations/` powered by `d3-scale`, `d3-shape`, `d3-format`, `d3-array`, `d3-polygon`, `d3-zoom`, `d3-selection`, and `simplify-js`). Includes isotropic/free Cartesian projection (`+X` right, `+Y` up), CAD hatches/dimensions, engineering glyphs, delta-only deflection exaggeration, deterministic anti-collision label layout, hover tooltips, theme-aware SVG & 2×/3× PNG export, fullscreen **Markup & Revise** auto-sending composited redlines + world-space comment coordinates (hidden in Published read-only mode), selection-scoped whiteboard **Send to assistant** magic-wand dropdown backed by `SavedPrompt.whiteboard` (`backend/models.py`, `backend/schemas.py`, `backend/main.py` seeding `/illustration` & `/technical-illustration` and Space Preferences toggle) with icon-only selection bubble action, **Open in new chat** toggle, and `Ctrl+D`/bubble selection duplication, clean chrome-free pinned vector whiteboard elements (`kind: "illustration"`), matching amber-pill width & height (`layout`) resize handles on embedded note whiteboards (`WhiteboardWidget.tsx`), and ```` ```illustration ```` note blocks sourced exclusively from Co-Pilot chat (`Fit to window` control in the front hover menu for notes, Chat-only **Insert**, omitted unrequested header/footer details so requested details stay inside the canvas, matching amber-pill width/height resize handles persisted via `scene.layout`, and `WidgetRemovalGuard`).
- **2026-11-24:** *Tracker Items 10, 34, 30, 24 (Phase 19).* Task comments use the compact TipTap `NoteEditor` (Ctrl+Enter posts, Escape cancels an edit, placeholder, upload-aware buttons) and render through the read-only renderer extracted from `NotePage` into `NoteMarkdown.tsx` (`compact`, `spaceId` context); `TaskCommentIn.text` limit raised to 50,000 (#10). The Co-pilot composer's `Note:` chip can exclude the open note from context (`note_path: null`, no page hint) while keeping an open task (#34). Notes can embed PDFs inline as ```` ```pdf ```` blocks (`PdfWidget.tsx`: page nav, zoom, markup overlay, lightbox, resize, wide toggle, collapse to link) via toolbar, `/pdf`, or a PDF link's **Embed** action; removals are confirmed by `WidgetRemovalGuard` (#30). Conversations can be linked to notes (`linkedNotes` on threads; `GET /api/chat/history?note_path=`, `PATCH /api/chat/history/{id}/links`), with a link popover, linked-notes bar and `All`/`This note` history filter in the chat, a **Linked conversations** section on notes, and links following renames/moves/deletes on both backend and client (`lib/chat.ts` events); linked threads are exempt from the 50-thread cap (#24). Implementation notes: the comment composer is a plain `div`, not a `form`, because the editor's link/task panels are forms whose submits would otherwise post the comment; compact CSS uses `.note-body.note-body-compact` selectors so it wins over the page rules; a link toggled from a note page for a conversation that isn't in this window's history is applied through the PATCH endpoint.
- **2026-11-24:** *Gemini 4 Update & Dynamic Model Refresh (Phase 18).* Replaced decommissioned `gemini-3.8-flash` and `gemini-3.5-flash` defaults with active Gemini 4 models (`gemini-4-neon`, `gemini-4-argon`, `gemini-4-hydrogen`) alongside `gemini-3.1-pro-preview`, updated Claude default Haiku to `claude-haiku-5-5`, and added backward-compatible retired-model aliases (`gemini-3.8-flash`/`gemini-3.5-flash` → `gemini-4-hydrogen`, `claude-haiku-4-5` → `claude-haiku-5-5`). Added hot-reloadable `<data_dir>/models_catalog.json` (`backend/model_catalog.py`), standalone CLI `scripts/refresh_models.py`, `POST /api/models/refresh`, and an in-app Refresh button in `CopilotChat.tsx`.
- **2026-11-05:** *Tracker Items 13, 14, 25, 28, 33 and Layout Snag.* Implemented task panel auto-focus on creation (item 13), interactive column sorting in List and Backlog views (item 14), task tags with autocomplete suggestions and bulk editing (item 25), multiple assignees with avatar clustering and backward-compatible primary assignee sync (item 28), and subdued Kanban styling with greyed-out completed cards (item 33). Resolved layout viewport vertical scrollbar snag on short window heights.
- **2026-10-04:** *Task engine (Phase 9) builds on the existing tables.* The plan asked for a new `Task` table with `project_id` as a foreign key to `FolderMeta`. Instead the existing `tasks` table gained `space_id` and a `backlog` status, and `FolderMeta.project_id` links a Project folder to a `Project` row (matched by folder name, so a `C7801` folder picks up the imported C7801 Gantt). This keeps Gantt import, triage, the evening check-in and version history working unchanged. The due date stays in the existing `deadline` column. The old "All tasks" triage list moved to `/triage`.
- **2026-10-03:** *Meeting Prep (Phase 8) Architecture Shift.* Scrapped the bespoke Meeting Prep UI route. Meeting Prep will instead be handled natively by the Co-pilot Agent using a new Saved Prompts (Slash Commands) feature. The phase was redirected to focus on this, alongside a massive UI overhaul to align with the provided Figma mockups.\n- **2026-10-02:** *Email Intake (Phase 3) modified.* Switched from dedicated email forwarding/IMAP polling to a local automation that saves emails directly to a markdown drop folder. (Decision 6 updated).
- **2026-10-02:** *Version History Integration added.* Inserted Phase 1.5 to implement a unified SQLite history table capturing full snapshots and actor sources for all DB and file changes. Confirmed the use of application-level soft deletes (replacing DB cascades) and explicit file rename actions to guarantee history coverage.
- **2026-10-05:** *Phase 10 Split.* Extracted the Annotations Engine out of Phase 10 into its own dedicated Phase 12. Added the Frontend Tag UI feature to Phase 10 (now "Tags UI & Bulk Ingestion").
