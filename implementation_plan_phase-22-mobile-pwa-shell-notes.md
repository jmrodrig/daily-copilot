# Implementation Plan: `phase-22-mobile-pwa-shell-notes` (Mobile Companion PWA — Milestone 1: Shell & Notes)

**Task ID:** `phase-22-mobile-pwa-shell-notes`  
**Branch:** `phase-22-mobile-pwa-shell-notes` (branched from `main` at `07ea9a4`)  
**Architect & Reviewer:** Nero  
**Backend & Tray Implementer:** Jibby  
**Sole UI Developer:** Iris  

---

## 1. Goals & Architectural Decisions

1. **PWA-first, repeatable native Android via Capacitor:** Build a standalone React 18 + TypeScript + Tailwind + Vite PWA in `mobile/`, served at `/m/` over the existing Tailscale HTTPS origin (`https://designer.tailf76a98.ts.net/m/` via Desktop Vite proxy to `http://127.0.0.1:5174`). All platform edges (API base URL, viewport/safe-areas, back stack) sit behind thin adapters so Milestone 4 (`phase-25-mobile-capacitor-android`) wraps the exact same app in Capacitor while keeping the live `/m/` PWA permanently for rapid testing and future iterations.
2. **Legacy `android/` untouched:** Leave the existing Phase 2 Kotlin/Jetpack Compose app untouched during PWA milestones; it will be replaced cleanly at the Capacitor packaging milestone.
3. **Milestone 1 scope:**
   - App shell (top bar with live Tailscale connection status + Space switcher, 3-tab bottom bar with honest placeholders for Tasks & Co-Pilot).
   - Screen 1a: Notes Browser — Tree view (expand/collapse persistence, project dots, `draft`/`published` badges, folder & note `⋮`/long-press action sheets).
   - Screen 1b: Notes Browser — Recent view + New Note bottom sheet (folder picker, template picker, sticky CTA).
   - Screen 2a: Note Viewer — Published (title, tags, linked tasks strip with read-only Task Preview Sheet, KaTeX math, overflow-aware GFM tables, touch image lightbox, strict inert server path pills, neutral desktop-only embedded block cards).
   - Screen 2b: Note Editor — Draft (TipTap v3 rich text, mobile formatting toolbar with Undo/Redo, `H` popover, `B`/`I`/`S`, checklist, `A` text colour popover with 8 swatches + Reset, `Attach` popover with photo/gallery/link/note-ref, auto-save gated on `transaction.docChanged`, non-destructive `409` title collision banner, opaque deletion-blocked desktop-only widget nodes).
4. **Explicit exclusions (MUST NOT appear in `mobile/`):**
   - **NO Gantt** charts, banners, or timeline UI.
   - **NO remote server file opening** — zero calls to `/api/local-files/*`; server paths (`Y:\…`, `Y:/…`, `\\server\…`, `//host/…`, `file:…`, `smb:…`) render strictly as inert, selectable monospace `<span>` text.
   - **NO external Google Fonts CDN requests** — self-host IBM Plex Sans, IBM Plex Mono, and KaTeX fonts offline via `@fontsource/*` and `katex`.
5. **Nero resolutions for Iris's review items:**
   - Tapping `Edit` in Published view explicitly flips `state` to `"draft"` via `PUT /api/notes/file` (matching Desktop `NotePage.tsx`), while body auto-saves stay strictly gated on real `transaction.docChanged`.
   - Project root folders (`is_project === true`) hide `Rename`, `Move…`, and `Delete` in mobile folder action sheets for safety.
   - Tables in Draft mode keep cell text editable with no row/column toolbar commands, preserving `ColoredTable` cell tinting and width wrappers intact on round-trip.
   - Delete uses a confirmation sheet explaining soft-delete recovery via Desktop Version History (no fake batch-undo toast).
   - `PUT /api/notes/file` HTTP `409` title collision displays a non-destructive inline banner without losing edits.

---

## 2. Backend & Tray Specification (Owner: Jibby)

### 2.1 `backend/schemas.py`
- Move `NoteState` above `NoteSummary` (or ensure valid ordering without forward-ref issues).
- Add `state: NoteState = NoteState.PUBLISHED` to `NoteSummary`. Since `NoteRecent` subclasses `NoteSummary`, both `GET /api/tree` and `GET /api/notes/recent` expose `"state": "draft" | "published"`.

### 2.2 `backend/spaces.py` (`note_summary`)
- Compute `state` from the already-loaded `note["frontmatter"]`:
  ```python
  raw_state = str(note["frontmatter"].get("state") or "").strip().lower()
  state = NoteState.DRAFT if raw_state == "draft" else NoteState.PUBLISHED
  ```
- Return `NoteSummary(path=path, title=title, state=state)`. Default `state = NoteState.PUBLISHED` on read error.

### 2.3 `backend/main.py` (Strict Local / Tailscale / Capacitor CORS)
- Import `CORSMiddleware` from `fastapi.middleware.cors` and add middleware to `app`:
  - `allow_origins`:
    - `"http://localhost:5173"`, `"http://127.0.0.1:5173"`
    - `"http://localhost:5174"`, `"http://127.0.0.1:5174"`
    - `"https://designer.tailf76a98.ts.net"`
    - `"http://100.125.227.113:5173"`, `"http://100.125.227.113:5174"`
    - `"https://localhost"`, `"http://localhost"`, `"capacitor://localhost"`
  - `allow_credentials=False`, `allow_methods=["*"]`, `allow_headers=["*"]`.
  - Never use `"*"` in `allow_origins` (preserves `CLAUDE.md` §3 invariant #1).

### 2.4 `scripts/copilot_tray.pyw`
- Add `MOBILE_DIR = REPO_ROOT / "mobile"`, `MOBILE_PORT = 5174`, `MOBILE_TAILSCALE_URL = f"{TAILSCALE_URL}/m/"`.
- Add third `ManagedServer` in `default_servers()`:
  ```python
  ManagedServer(
      "mobile",
      MOBILE_PORT,
      ["cmd.exe", "/c", "npm", "run", "dev", "--", "--host", "0.0.0.0"],
      MOBILE_DIR,
      LOG_DIR / "mobile.log",
  )
  ```
- Generalize `compute_status(*up_flags, busy=False)` so it works for 2 or 3 (or N) servers:
  - `PARTIAL` if `busy`
  - `ONLINE` if `up_flags and all(up_flags)`
  - `STOPPED` if `not any(up_flags)`
  - `PARTIAL` otherwise
  *(Note: preserve compatibility with `test_tray_controller.py`'s existing positional `compute_status(backend_up, desktop_up, busy=False)` or pass `busy=` keyword — updating `test_tray_controller.py` to test both 2-server and 3-server tuples cleanly.)*
- Update `ServerController.status()` to check all `self.servers` instead of `self.servers[:2]`.
- Update `TrayApp._menu()` to add:
  - `"Open Mobile PWA (Tailscale /m/)"` → `webbrowser.open(MOBILE_TAILSCALE_URL)`
  - `"View Mobile Logs"` → `open_log(mobile_log)` (guarding gracefully if fewer than 3 servers are supplied in tests).

### 2.5 Backend Tests (`backend/tests/`)
- `backend/tests/test_spaces.py`: update exact `NoteSummary` assertions in `test_tree_nests_folders_and_flags` (and any other affected test) to include `"state": "published"`; add tests confirming `state: draft` appears in both `GET /api/tree` and `GET /api/notes/recent` while notes without `state` default to `"published"`.
- `backend/tests/test_api.py`: test CORS allowlist (`Origin: https://localhost` and `Origin: capacitor://localhost` return `Access-Control-Allow-Origin`; `Origin: https://evil.example` does not).
- `backend/tests/test_tray_controller.py`: update `test_desktop_server_binds_all_interfaces` and status tests for the 3 default servers (`backend :8000`, `desktop :5173`, `mobile :5174`).
- Run `pytest` in `backend/`.

---

## 3. Desktop Proxy & Mobile PWA Milestone 1 Specification (Owner: Iris)

Reference mockups: `C:\Users\designer\.gemini\antigravity\brain\1bbbf3ae-3fb8-4631-94d5-f79602506911\scratch\companion-mockups\unpacked\` (`01_1a_Notes_Tree.html`, `02_1b_Notes_Recent_New_Note_sheet.html`, `03_2a_Note_viewer_Published_full_scroll.html`, `04_2b_Note_editor_Draft.html`).

### 3.1 `desktop/vite.config.ts`
- In `VitePWA.workbox`, add `navigateFallbackDenylist: [/^\/api/, /^\/health/, /^\/m(\/|$)/]`.
- In `server.proxy`, add:
  ```ts
  "/m": {
    target: "http://127.0.0.1:5174",
    ws: true,
  },
  ```
- Preserve `--host 0.0.0.0` compatibility and existing `/api` and `/health` proxies.

### 3.2 Standalone `mobile/` Project Setup
- `mobile/package.json` with:
  - React `^18.3.1`, `react-dom` `^18.3.1`, `react-router-dom` `^6.28.0`
  - `tailwindcss` `^3.4.15`, `postcss` `^8.4.49`, `autoprefixer` `^10.4.20`, `typescript` `~5.6.3`
  - `vite` `^5.4.11`, `@vitejs/plugin-react` `^4.3.4`, `vite-plugin-pwa` `^2.0.0`
  - `@fontsource/ibm-plex-sans`, `@fontsource/ibm-plex-mono`
  - `katex` `^0.19.0`, `react-markdown` `^9.1.0`, `remark-gfm` `^4.0.1`, `remark-math` `^6.0.0`, `rehype-katex` `^7.0.1`, `rehype-raw` `^7.0.0`, `rehype-sanitize` `^6.0.0`
  - TipTap v3 (`^3.31.4`): `@tiptap/core`, `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/markdown`, `@tiptap/extension-heading`, `@tiptap/extension-image`, `@tiptap/extension-link`, `@tiptap/extension-list`, `@tiptap/extension-paragraph`, `@tiptap/extension-table`, `@tiptap/extension-text-align`, `@tiptap/extension-text-style`
  - Dev deps: `@playwright/test` `^1.63.0`, `@types/react` `^18.3.12`, `@types/react-dom` `^18.3.1`, `@types/hast` `^3.0.5`
  - Scripts: `dev` (`vite`), `build` (`tsc -b && vite build`), `build:native` (cross-platform `VITE_CAPACITOR=1` build, e.g., via tiny node command or inline script so it works on Windows PowerShell and POSIX), `preview` (`vite preview`), `typecheck` (`tsc -b`).
- Copy brand icons from `docs/brand/favicon/` (`favicon.ico`, `favicon.svg`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`) into `mobile/public/`.
- `mobile/vite.config.ts`:
  - `base: process.env.VITE_CAPACITOR ? "./" : "/m/"`
  - `server: { port: 5174, strictPort: true, host: true, allowedHosts: true, proxy: { "/api": "http://127.0.0.1:8000", "/health": "http://127.0.0.1:8000" } }`
  - `VitePWA`: `registerType: "autoUpdate"`, `devOptions: { enabled: true }`, `workbox: { skipWaiting: true, clientsClaim: true, maximumFileSizeToCacheInBytes: 4 * 1024 * 1024, navigateFallbackDenylist: [/^\/api/, /^\/health/], globPatterns: ["**/*.{js,css,html,ico,png,svg,woff,woff2}"] }`, `manifest`: `id: "/m/"`, `name: "Daily Co-Pilot Companion"`, `short_name: "Co-Pilot"`, `start_url: "/m/"`, `scope: "/m/"`, `display: "standalone"`, `theme_color: "#0F171C"`, `background_color: "#0C1216"`, icons referencing `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`.
- `mobile/index.html`:
  - `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">` (no `user-scalable=no`).
  - `<meta name="theme-color" content="#0F171C">`.
  - No Google Fonts links.
- `mobile/tailwind.config.js` & `mobile/src/index.css`:
  - Exact tokens from `shared/design-tokens.json` (including `"danger": "#EF6461"`).
  - `--sat`, `--sab`, `--sal`, `--sar` mapped to `env(safe-area-inset-*, 0px)`.
  - `100dvh`, `overscroll-behavior: none`, `touch-action: manipulation`, `user-select: none` on chrome only, 12px minimum font floor, 16px on inputs.

### 3.3 Platform, API & Connection Layer (`mobile/src/lib/`)
- `platform.ts`: Capacitor detection, configurable `apiBaseUrl` (`""` in PWA mode, default `"https://designer.tailf76a98.ts.net"` in Capacitor mode), `apiUrl(path)`, `useVisualViewportHeight()` fallback hook, `useLayerHistory()` helper pushing history entries per sheet/viewer/lightbox so Android Back closes the top layer first.
- `api.ts`: `getJson`, `sendJson`, `uploadImage` (client-side canvas downscale to max 2048px JPEG + XHR progress/abort), `fetchUrlMetadata`.
- `connection.ts`: polls `apiUrl("/health")` every ~15s + listens to `online`/`offline` events + failed fetches, ~2s debounce; exposes `"connected" | "reconnecting" | "offline"`.
- `space.tsx`: `SpaceProvider` / `useSpace()` loading `/api/spaces` and `/api/projects?space_id=`, persisting `copilot.mobile.space` in `localStorage`.
- `localPaths.ts`: strict `isServerPath(str)` detector matching `Y:\…`, `Y:/…`, `\\server\…`, `//host/…`, `file:…`, `smb:…` (never calls `/api/local-files/*`).

### 3.4 App Shell & Navigation
- **Top app bar (`52px + var(--sat)`):** Ashlar SVG mark + 8px status dot & 12px mono label (`tailnet` teal `#56C8A8` | `reconnecting…` pulsing brass `#F2B544` | `offline` solid danger `#EF6461`) + Space Switcher button opening a bottom sheet listing `/api/spaces`. No fake 28px Android clock/battery bar; no duplicate top-bar `+` or search icon.
- **Connection status banner (`28px`, `aria-live="polite"`):** shown only during `reconnecting` / `offline` (e.g. `offline · cached notes · edits not saved`), quiet when connected.
- **Bottom nav (`56px + var(--sab)`):** 3 tabs (**Notes**, **Tasks**, **Co-Pilot**) with icons + 12px labels, brass 2px top indicator + heavier/filled icon + `aria-current="page"` when active. Kept mounted to preserve scroll position; tapping active tab pops to root/scrolls to top. Hidden in Draft Editor and while sheets/keyboard are open.
- **Tasks & Co-Pilot placeholders:** same eyebrow + 20px title + centred outline icon + card: `"Tasks aren't in the mobile app yet. Use the desktop for now."` / `"Co-Pilot chat isn't in the mobile app yet. Use the desktop for now."` (no fake data, no dead CTA, no word "Milestone").

### 3.5 Notes Browser (`1a` Tree, `1b` Recent + New Note sheet)
- Collapsible `KNOWLEDGE BASE` / `Notes` header on scroll; sticky `type="search"` input (16px, `enterkeyhint="search"`, 44px clear button, 200ms debounce, `#` shows tag chip row from `GET /api/spaces/{id}/tags`, flat result list with mono folder path + brass-soft highlights + result count + `No notes match "…"` empty state) + sticky `Tree | Recent` segmented control (hidden/disabled while searching).
- **Tree view (`GET /api/tree?space_id=`):** whole-row toggle with per-space expanded state in `localStorage`; 48px folder rows (project color dot + tinted `Project` pill or folder icon + recursive note count + 44×44 `⋮` & 500ms long-press); 60px note rows (doc icon + title + project pill + `draft` amber / `published` muted badge from `NoteSummary.state` + chevron + 44×44 `⋮` & long-press). `user-select: none` on rows.
- **Recent view (`GET /api/notes/recent?space_id=`):** grouped under `TODAY` / `YESTERDAY` / `EARLIER` mono headers; cards show title, `draft` badge, relative time, project dot + folder path, inert `#tag` pills; skeleton loading rows; refresh on `visibilitychange`; long-press opens note action sheet.
- **56px brass `+` FAB** at bottom-right above nav → opens **New Note bottom sheet**: autofocused Title input, Destination Folder picker (defaults to current folder → `<Project>/Notes-in` → `Inbox`, pushes folder picker inside sheet), collapsed Template row (`TEMPLATE: Blank Note` / space templates from `/api/tree`), sticky `Create Draft Note` CTA (disabled while title empty, spinner + double-submit guard, creates via `POST /api/notes` and opens editor with body focused).
- **Action sheets** (`role="dialog"`, `aria-modal`, focus trap, scrim/swipe-down/Back dismiss, capped to `visualViewport.height`, `--sab` padded, 52px rows):
  - Folder: `New note here`, `New subfolder` (`POST /api/folders`), and when `!folder.is_project`: `Rename`, `Move…`, `Delete` (separated in `danger`).
  - Note: `Rename`, `Duplicate` (`POST /api/content/duplicate`), `Move…`, `Delete` (separated in `danger`).
  - Rename sheet (autofocused, stem selected without `.md`), Move folder-only picker (self & descendants disabled, brass `Move here`), Delete confirm sheet (states `"Recoverable from version history on desktop"` + note count for folders).

### 3.6 Note Viewer (`2a`) & TipTap Draft Editor (`2b`)
- Header (`56px + var(--sat)`): 44px Back button, mono breadcrumb + filename (Published) or save-state pill (`draft · Saved` / `draft · Saving…` / `Save failed · Retry` / `Offline · not saved` in Draft), 44px `Edit` button (explicitly sets `state: "draft"` via `PUT /api/notes/file`) or brass `Publish` button (`state: "published"`).
- **Published Viewer:**
  - Title (`22px/28px`), `#tag` pills.
  - Linked Tasks strip (`GET /api/tasks?space_id=&note_path=`): 44px rows (`[STATUS]` colored from `space.status_colors` + title + mono due date in amber if overdue), inline retry on fetch error, `+ Link task` hidden in M1. Tapping a row or inline `ref:task` pill opens read-only **Task Preview Sheet** (`TASK #id`, status, title, due date, priority, assignee, project, rendered description, footer `"Editing arrives with the Tasks tab"`).
  - Markdown body (`react-markdown`, `remark-gfm`, `remark-math`, `rehype-raw`, `rehype-sanitize`, `rehype-katex`):
    - Inert checkboxes (do not look disabled).
    - Horizontally scrollable display KaTeX.
    - Tables wrapped in `overflow-x: auto`, `overscroll-behavior-x: contain`, `min-width: max-content`, sticky first column, dynamic right-edge fade + `scroll →` hint ONLY when actually overflowing (`ResizeObserver`/scroll check).
    - Images resolved via `apiUrl(src)` with load-error retry card; tap opens full-screen **Media Lightbox** (`rgba(0,0,0,0.96)`, pinch zoom, double-tap 2×, pan, swipe-down & Back close, 44px `✕` inside safe area, mono caption).
    - Reference pills: `ref:task` → Task Preview Sheet, `ref:note` → pushes Note Viewer, `ref:url` → external `http(s)` link with `rel="noopener noreferrer"`.
    - **Strict inert server paths:** `Y:\…`, `Y:/…`, `\\server\…`, `//host/…`, `file:…`, `smb:…` in markdown links, autolinks, bare text, or inline code render as plain `<span>` (dashed `#34434D` border, `#0F171C` bg, mono 12px `#97A5AE`, `word-break: break-all`, `user-select: text`), no `<a>`/`role`/`tabindex`/click handler, zero `/api/local-files/*` requests.
    - **Desktop-only fenced blocks** (`whiteboard`, `spreadsheet`, `pdf`, `listen`, `illustration`, and unknown desktop widget blocks): compact 64–72px neutral card (`#131B21`, `#25323B`, lock glyph, mono type badge, one-line summary, `"Edit on desktop"`).
- **Draft Editor (`MobileNoteEditor.tsx` + `mobileNoteFormatting.ts`):**
  - Single scroll container: editable Title (16px+), `#tag` chips (44px `×` hit areas) + inline `+ Add tag` with autocomplete from `GET /api/spaces/{id}/tags` (lowercased, `#` stripped on commit), compact Linked Tasks summary (no dead `+` button), TipTap v3 editor.
  - Extensions ported cleanly from `desktop/src/components/noteFormatting.ts` & `referencePill.tsx`: `ColoredTextStyle`, `AlignedBlocks`/`AlignedParagraph`/`AlignedHeading`, `ColoredTable` (cell text editable, no row/col toolbar commands), `SizedImage`, `InlineMath`/`BlockMath`, `ReferencePill` (server paths inert), and **opaque non-editable, non-draggable, deletion-blocked atom nodes** for `whiteboard`, `spreadsheet`, `pdf`, `listen`, `illustration` (storing raw fenced payload byte-for-byte and blocking Backspace/Delete/cut/paste deletion via ProseMirror `filterTransaction`).
  - Auto-save: 2s debounce calling `PUT /api/notes/file`, strictly gated on real `transaction.docChanged` (or title edit), flushing on blur/`visibilitychange`/`pagehide`/Back; HTTP `409` title-collision shows non-destructive inline banner.
  - Formatting toolbar (last flex child of `100dvh` column + `visualViewport` listener, `pointerdown` `preventDefault`, horizontally scrollable with edge fade, `Attach` pinned right): `Undo`, `Redo`, `H` popover (`P / H1 / H2 / H3`), `B`, `I`, `S`, `☑` Checklist, `A` Text Colour popover (8 swatches `#ef6461`, `#f59e4b`, `#f2d45c`, `#56c8a8`, `#6cb6ea`, `#b7a3f2`, `#f28bc0`, `#97a5ae` + `Reset`, 44px targets, active colour underline), `📎` Attach popover (`Take photo`, `Choose from gallery` with ≤2048px JPEG downscale + placeholder node with progress/cancel/retry to `POST /api/notes/image`, `Web link` via `GET /api/url-metadata`, `Reference note` picker).

---

## 4. Automated Test & Screenshot Plan
1. **Backend:** `pytest` in `backend/` (must pass with 0 failures).
2. **Desktop:** `npm run typecheck`, `npm run build`, and `npx playwright test` in `desktop/` (zero regressions).
3. **Mobile (`mobile/playwright.config.ts`, `mobile/tests/mobile-notes.spec.ts`):**
   - Served via `vite preview --host 127.0.0.1 --port 5174 --strictPort` with deterministic mocked API routes.
   - Assert: Tree/Recent browse + expand persistence + `#tag` search + empty state; New Note sheet (folder + template + create); action sheets (Rename, Duplicate, Move, Delete confirm, project-root guard); Published viewer (linked tasks, Task Preview Sheet, KaTeX, overflow table fade, image lightbox, **zero network requests on inert server path tap**, desktop-block neutral cards); **desktop-widget round-trip preservation** (edit one paragraph, press Backspace near desktop block, save, verify all 5 fenced blocks remain byte-identical); Draft editor formatting toolbar (`390×844`, keyboard-up `390×544`, `360×740` overflow check, Colour & Attach popovers, Undo/Redo, 409 title collision banner); connection states (`reconnecting…`, `offline` banner); Tasks/Co-Pilot placeholders; Android Back closes overlay before leaving screen.
   - Capture all 13 screenshot groups into `mobile/screenshots/` and have Iris inspect them visually.

---

## 5. Manual Verification Steps for Jose (After Delivery)
1. Open [https://designer.tailf76a98.ts.net/m/](https://designer.tailf76a98.ts.net/m/) on Android Chrome (confirm Tailscale is connected) and install it to your home screen via **Add to Home screen / Install app**.
2. Confirm the top bar shows the Ashlar mark, green `tailnet` indicator, and your active Space switcher (switch spaces and verify the tree updates).
3. Browse **Tree** (expand/collapse a project folder, check `draft` vs `published` badges, tap `⋮` / long-press a non-project folder or note) and **Recent**, and test `#tag` search.
4. Tap the brass **`+` FAB** to create a new draft note in a folder using a template, edit text with the formatting toolbar (`H`, `B/I/S`, Checklist, `A` colour swatch, Undo/Redo, attach a photo), wait for `draft · Saved`, then tap **Publish**.
5. Open an existing published note containing math, a wide table, an image, linked tasks, a `Y:\…` or `\\server\…` path, and a desktop widget (whiteboard/spreadsheet/PDF/listen/illustration). Verify: table scrolls horizontally, image opens in pinch-zoom lightbox, tapping the server path does nothing (selectable text only), linked task opens read-only preview sheet, and editing a paragraph in Draft keeps desktop widgets intact.
6. Tap the **Tasks** and **Co-Pilot** tabs and confirm clean placeholder messages appear.
7. Open [https://designer.tailf76a98.ts.net](https://designer.tailf76a98.ts.net) on desktop to confirm the desktop app and `/api` continue working normally.

---

## 6. Jose Phone-Testing Feedback (Items a–f)

Follow-up `mobile/`-only UI/UX refinements on branch `phase-22-mobile-pwa-shell-notes` (`CLAUDE.md` §1.7a light path):

- **(a) Bullet list & numbered list in formatting toolbar (`mobile/src/components/icons.tsx`, `mobile/src/notes/EditorToolbar.tsx`):**
  - Add `BulletList` and `NumberedList` 20px SVG icons to `icons.tsx` (matching `Checklist` stroke style).
  - In `EditorToolbar.tsx`, track `bullet: e.isActive("bulletList")` and `ordered: e.isActive("orderedList")` in `useEditorState`, and add `TbButton` controls for **Bullet list** (`chain().toggleBulletList().run()`) and **Numbered list** (`chain().toggleOrderedList().run()`) right beside **Checklist** (`toggleTaskList()`), keeping all three (`44px` tap targets, `aria-pressed`).

- **(b) Open draft notes directly in edit mode (`mobile/src/notes/NotesBrowser.tsx`, `mobile/src/notes/NoteScreen.tsx`, `mobile/src/App.tsx`):**
  - In `NotesBrowser.tsx`, when tapping a note in Tree, Recent, or SearchResults, pass `edit = note.state === "draft"` (instead of always `false`).
  - Extend `NoteEntry` (`NoteScreen.tsx` / `App.tsx`) with `focusBody?: boolean`: newly created notes (New Note sheet) pass `{ edit: true, focusBody: true }`, while tapping an existing draft note passes `{ edit: true, focusBody: false }` so it opens directly in Draft Editor without unexpectedly popping the keyboard until the user taps into the title or body.
  - Also in `NoteScreen.tsx`: if a note opened with `edit: false` (e.g., via an inline `ref:note` pill) finishes its initial `GET /api/notes/file` load with `frontmatter.state === "draft"`, automatically switch it into edit mode once (`onSetEdit(true)` with `focusBody = false`), while keeping `fromViewer = false` so Back returns cleanly to the previous screen (flushing edits). Publishing still transitions to the Published viewer cleanly.
  - Update existing Playwright tests in `mobile/tests/mobile-notes.spec.ts` where draft notes are tapped from Tree/Recent to assert they open directly into `[data-testid="note-editor"]`, while published notes still open in `[data-testid="note-viewer"]`.

- **(c) Auto-detect pasted web links and insert a link pill (`mobile/src/notes/MobileNoteEditor.tsx`):**
  - In `editorProps.handlePaste`: when plain text is pasted outside code blocks and inline code marks (`!$from.parent.type.spec.code && !$from.marks().some((m) => m.type.spec.code)`), check whether the trimmed text is a single HTTP(S) web URL (`/^https?:\/\/[^\s<>"]+$/i.test(trimmed)` — never auto-pill server paths `Y:\`, `\\server`, `file:`, `smb:`).
  - If so: `event.preventDefault()`, capture any selected text as custom label, and insert `[{ type: "referencePill", attrs: { kind: "url", href: trimmed, label: customLabel || trimmed } }, { type: "text", text: " " }]`.
  - If no custom selection label was present, asynchronously call `fetchUrlMetadata(trimmed)` (`mobile/src/lib/api.ts`) and when a title resolves (and editor is not destroyed), find any `referencePill` node with `kind === "url"`, `href === trimmed`, and `label === trimmed` and update its label in place via `tr.setNodeMarkup(pos, undefined, { ...node.attrs, label: title }).setMeta("addToHistory", false)` (mirroring Desktop `NoteEditor.tsx`).

- **(d) Remove `"https://"` prefill/placeholder in Attach → Web link (`mobile/src/notes/EditorToolbar.tsx`):**
  - In `WebLinkForm`: initialize `const [url, setUrl] = useState("");` (empty string, NOT `"https://"`).
  - Set `placeholder="Paste or type a web link"` (no `"https://"` in placeholder or initial value).
  - Normalize on submit & validation: trim whitespace; if a bare domain/path like `example.com/page` has no scheme (and is not a server path or `javascript:`/`file:`/`smb:` scheme), prepend `https://`; if `http://` or `https://` is already present, keep it as-is (stripping accidental doubled `https://https://` if pasted twice). Reject non-HTTP(S) schemes and server paths.

- **(e) Reference pill multi-line formatting & fixed corner radius (`mobile/src/index.css`):**
  - Replace `border-radius: 999px` on `.reference-pill` with fixed **`border-radius: 12px`**.
  - Update `.reference-pill` padding/typography: `min-height: 26px; padding: 3px 11px; line-height: 20px; border-radius: 12px; box-sizing: border-box;`.
  - Keep Published view's `.reference-pill .reference-pill-label` single-line truncated (`overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;`).
  - For Draft Editor (`.ProseMirror .reference-pill`), allow wrapped multi-line pills with comfortable padding and fixed corner radius (`padding: 4px 12px; border-radius: 12px; white-space: normal; overflow-wrap: anywhere; word-break: break-word; align-items: flex-start; text-align: left;`) so long titles wrap cleanly inside the pill border with zero clipping or border crowding.

- **(f) Fix mobile table horizontal scrolling & wide first column (`mobile/src/index.css`, `mobile/src/notes/NoteMarkdown.tsx`):**
  - **Remove `position: sticky; left: 0`** from `.note-body table th:first-child, .note-body table td:first-child` so 100% of the table viewport scrolls horizontally and a long first column can never cover remaining columns.
  - Set bounded cell widths so wide prose cells wrap cleanly while multi-column tables still scroll smoothly sideways:
    - `.note-body table`: `border-collapse: separate; border-spacing: 0; width: max-content; min-width: 100%; font-size: 14px; line-height: 20px;`
    - `.note-body th, .note-body td`: `min-width: 72px; max-width: 220px; overflow-wrap: break-word; white-space: normal; padding: 8px 12px;`
    - Subtle alternating row tint (`tbody tr:nth-child(even) td { background: #0f171c; }`).
  - Neutralize desktop breakout percentage widths (`<div style="width: 150%">`) inside `.note-body` on mobile: `.note-body div[style*="width"] { width: 100% !important; max-width: 100% !important; }`.
  - Ensure `.ProseMirror .tableWrapper` in Draft mode also scrolls horizontally with matching bounded cell widths (`max-width: 220px`) and `overscroll-behavior-x: contain`.
  - Verify `ScrollTable`'s dynamic overflow fade & `scroll →` hint still detects overflow accurately.

### Playwright Tests & Screenshots for Items (a)–(f)
- Bullet list & numbered list buttons in `EditorToolbar` alongside checklist; assert saved markdown contains `- ` and `1. `.
- Tapping a draft note in Tree/Recent opens directly in `[data-testid="note-editor"]` (without unintended `PUT /api/notes/file` on mount); published notes still open in `[data-testid="note-viewer"]`.
- Pasting a raw `https://...` URL into Draft Editor inserts a `referencePill` immediately and updates its label via mocked `/api/url-metadata` (never auto-pilling server paths).
- Attach → Web link starts empty (no `https://`), accepts pasting a full `https://...` URL without doubling, and accepts a bare domain.
- Long-title link pill in Draft Editor stays within `.reference-pill` bounds with fixed `12px` border-radius (`getComputedStyle(pill).borderTopLeftRadius === '12px'`), proper padding, and no overflow.
- Multi-column table with a wide 60-char first column (`Items left onboard (protection 17.5 + tools and misc 10.0)`) at `390×844`: assert Column 2 is visible, horizontal scrolling reveals the last column, and no cell obscures scrolled columns.
- Capture and inspect updated screenshots in `mobile/screenshots/` (bullet/numbered list toolbar, long wrapped draft pill vs published truncated pill, empty Web link form, and wide-first-column table scrolled).
- Run `npm run typecheck`, `npm run build`, and `npx playwright test` in `mobile/`.
