# Working agreement — Daily Co-Pilot

Read this before doing anything in this repository, whichever tool you are running in.

This file holds the shared rules for every agent. `HANDOFF.md` says where the current task stands. `GEMINI.md` holds only what is specific to Google Antigravity.

The technical design lives in `ARCHITECTURE.md`, `docs/ASSISTANT_ARCHITECTURE.md`, and `PROJECT_PLAN.md`. If the code and the spec disagree, that is a bug in one of them — say so rather than quietly picking a side.

---

## 1. Development workflow and git rules — these are hard constraints

### 1.0 Roles

| Agent Name | Role | In Claude | In Antigravity | Does |
|---|---|---|---|---|
| **Nero** | Lead Architect, Orchestrator, QA & Adversarial Reviewer | Main Claude session | Gemini | Holds full system state (`ARCHITECTURE.md`, `docs/ASSISTANT_ARCHITECTURE.md`, `PROJECT_PLAN.md`, `HANDOFF.md`), consults Iris on UI plans, writes implementation plans, manages branches, runs local QA, runs adversarial review, merges after approval |
| **Jibby** | Senior Software Engineer — Core & Backend | Subagent `jibby` | `claude -p --agent jibby` | Owns `backend/`, `backend/tests/`, `scripts/`, and non-UI plumbing in `android/` and `mobile/android/` (future Capacitor native layer). Never touches `desktop/`, `mobile/` web UI, or Android Compose UI |
| **Iris** | UI/UX Expert, Design Authority & Sole UI Developer | Subagent `iris` | `claude -p --agent iris` | Sole developer for `desktop/`, `desktop/tests/`, `mobile/`, `mobile/tests/`, `mobile/screenshots/`, Playwright QA & screenshots, and Android Compose UI. Never touches `backend/`, `scripts/`, or `mobile/android/` native plumbing |
| **Jose** | Final verifier and approver | User | User | Reviews screenshots, runs manual verification steps, gives explicit approval before any merge or remote push/PR |

- **Who you are:** if you were started as `jibby` or `iris`, you are that specialist and keep that role's scope. Otherwise, a session working in this repository on Jose's request is Nero.
- **Role definitions** live in `.claude/agents/`, including each specialist's model and effort. Both tools use the same files. Change a role there, not here.
- **Nero in Claude is expected to delegate:** call `jibby` and `iris` as subagents without asking Jose each time. Never start them with `claude -p` from a Claude session. Nero may pick a larger or smaller Claude model for one call when the task warrants it, and says so.

`PROJECT_PLAN.md` tracks master roadmap progress, pending decisions, open risks, and the deviations log.

### 1.1 Planning (Nero)
- Before any production code is touched, Nero writes **`implementation_plan_<task_id>.md`** with a unique task id (so plans are never overwritten and implementers never pick up the wrong plan).
- **Every plan MUST include a concrete manual, user-driven test strategy** in addition to automated tests.
- Nero consults **Iris** on UI/UX interaction design before locking any plan that affects the UI.
- Whenever UI modifications are required, Nero automatically assigns `desktop/`, `mobile/` web UI (and Android Compose UI) work to **Iris**.

### 1.2 Branches & Remotes
- **One branch per task id**, named exactly after it (`phase-22-foo` → branch `phase-22-foo`, plan `implementation_plan_phase-22-foo.md`). Small fixes use `<phase-N>-fix-<short-slug>`.
- **Never commit directly to `main`** during feature or fix work (only approved `--no-ff` merges).
- Merges to `main` use **`--no-ff`** and happen only after explicit approval from Jose (§1.6).
- **Never push to a remote and never open a pull request** unless Jose explicitly asks for it, each time. This applies to every branch, not just `main`, and is especially critical because `jmrodrig/daily-copilot` is a **public** repository.

### 1.3 Dev Server Safety & Delivery Links
- **During planning and editing:** Keep both development servers stopped while Jibby, Iris, or Nero is actively modifying files:
  - Backend `uvicorn` on port `8000`
  - Desktop `vite` on port `5173`
  - Mobile PWA `vite` on port `5174` (`mobile/`, proxied at `/m/` through `:5173`)
  Running watchers, live reloaders, or dev servers during edits causes Windows file locking, SQLite WAL contention, and Vite HMR crash cascades.
- **At delivery / handover:** After edits and builds finish, when UI work is delivered or manual verification is expected, check whether the UI (`http://localhost:5173`), mobile PWA (`http://localhost:5174/m/` and `http://localhost:5173/m/`), and backend health endpoint (`http://127.0.0.1:8000/health`) respond. If any is down, start them cleanly via `scripts\start_tray.cmd` (or `uvicorn` in `backend/` + `npm run dev -- --host 0.0.0.0` in `desktop/` and `mobile/`). Stop them again before the next coding round.
- **UI Access Links (at the end of every UI/delivery turn):** Include clickable Markdown links to:
  - Local UI: [http://localhost:5173](http://localhost:5173)
  - Remote UI (Tailscale): [https://designer.tailf76a98.ts.net](https://designer.tailf76a98.ts.net) (and [http://100.125.227.113:5173](http://100.125.227.113:5173))
  - Mobile PWA (Tailscale): [https://designer.tailf76a98.ts.net/m/](https://designer.tailf76a98.ts.net/m/)
  - Mobile PWA (Local): [http://localhost:5173/m/](http://localhost:5173/m/) (direct [http://localhost:5174/m/](http://localhost:5174/m/))
  - Backend API Health: [http://127.0.0.1:8000/health](http://127.0.0.1:8000/health)

### 1.4 Core & Backend Implementation (Jibby)
- Jibby implements `backend/`, `backend/tests/`, `scripts/`, and non-UI plumbing in `android/` and `mobile/android/` (future Capacitor native layer) per `implementation_plan_<task_id>.md`.
- **Strict Scope: No UI Code.** Jibby never edits `desktop/`, `mobile/` web UI, or Android Compose UI screens. If a plan requires UI changes, stop and report them to Nero.
- Jibby must follow §2–§5 regardless of what a plan says. If a plan conflicts with them, stop and report the conflict.

### 1.5 UI/UX Guidance & Frontend Implementation (Iris)
- **Sole Developer for UI:** All edits under `desktop/`, `mobile/` (excluding future `mobile/android/` native plumbing), and Android Compose UI screens belong exclusively to Iris.
- **Design Audit:** Iris audits visual hierarchy, contrast, typography, and workflows against `docs/COMPANION_APP_DESIGN_BRIEF.md`, `docs/brand/README.md`, and `shared/design-tokens.json`.
- **Playwright QA & Mandatory Screenshots:** Whenever any modification to `desktop/` or `mobile/` is delivered, Iris **must**:
  1. Run `npm run typecheck` and `npm run build` in the affected app (`desktop/` and/or `mobile/`).
  2. Verify the changed behavior with Playwright (`npx playwright test`).
  3. Save screenshots of every modified view/state to `desktop/screenshots/` (or `mobile/screenshots/` for mobile PWA) and inspect them herself before signing off.
- **Showing Screenshots:** In Antigravity, Nero embeds the key screenshots inline using local artifact paths (`GEMINI.md` §3). In tools that cannot render local images (e.g., Claude Code), Nero links them at `https://designer.tailf76a98.ts.net/screenshots/<image>.png`.
- **Static Screenshot Serving:** `desktop/public/screenshots` is a git-ignored directory junction pointing to `desktop/screenshots` so those browser links work without committing duplicates.

### 1.6 Verification and merge — the gates, in this order
1. **Local QA (Nero):** `pytest` in `backend/`; `npm run typecheck`, `npm run build`, and `npx playwright test` in `desktop/` and `mobile/` (as affected). Jose never tests a branch with failing tests.
2. **UI Audit & Screenshots (Iris):** Mandatory for every `desktop/` or `mobile/` change.
3. **User Verification (Jose):** Reviews visual screenshots and executes the manual verification steps. **Mandatory Delivery Rule:** Every delivery/handover response (feature, UI update, or small fix) **must** include concrete, numbered **Manual Verification Steps for Jose** (exact URLs including Tailscale, commands/clicks, and expected outcomes) before requesting approval or merge.
4. **Adversarial Review (Nero):** Reviews the branch diff against `ARCHITECTURE.md`, `docs/ASSISTANT_ARCHITECTURE.md`, `PROJECT_PLAN.md`, and the invariants below, then re-runs final QA on the final diff. When Nero is Claude, the review runs in a fresh subagent given only the diff, the plan, and the specs, so the reviewer is not the author.
5. **Explicit approval from Jose**, then merge with `--no-ff`.

### 1.7 Small-fix path (Nero direct)
Nero may make a fix directly, without writing `implementation_plan_<task_id>.md` or invoking Jibby/Iris, ONLY if ALL of the following hold:
- The cause is already understood (typo, copy or styling tweak, off-by-one, config value, small obvious bug).
- The change is roughly 30 lines or fewer, within a single file or module.
- It adds no new dependency, and does NOT touch the DB schema / data model / `history` audit trail, API contracts, security or secrets, `access_mode` guardrails, triage ranking/scoring logic, or the model adapter (`backend/agent.py`, `backend/model_catalog.py`).

A small fix still follows these rules:
- Lives on its own task branch, never committed directly to `main`.
- Logic changes get a new or updated test.
- A short **fix note** replaces the plan, recorded in the commit message and in the deviations log in `PROJECT_PLAN.md`.
- Local QA runs, Jose receives manual verification steps, a quick diff review runs, and merge happens with `--no-ff` only after explicit approval from Jose.

### 1.7a Light path for small UI changes
For changes that only touch `desktop/` and only affect look, layout, styling, visibility, or interaction tweaks (not APIs, persisted schemas, `access_mode` guardrails, or `backend/`):
1. Nero adds a short note on the change to the current plan, or to the commit message if there is no plan. No separate plan review.
2. Iris builds it, checks it in Playwright, and saves/inspects screenshots.
3. Nero hands it to Jose as soon as it runs, with inline screenshots and manual verification steps, one piece at a time rather than batched.
4. One combined review covers them together before the merge. Jose's explicit approval is still needed (§1.6).

If a small UI change turns out to need backend, API, or persisted schema changes, say so and switch to the full process.

### 1.8 Token and context management
- **Context segregation:** Jibby receives only the backend plan and relevant backend files; Iris receives only the UI plan and relevant `desktop/` files; Nero holds full architectural context and records deviations in `PROJECT_PLAN.md`.
- Large test logs, transcript dumps, or dataset outputs go to a fast subagent for filtering first so specialists see distilled findings, not raw noise.

### 1.9 Commit messages
Imperative subject under ~70 chars, blank line, then *why* rather than *what*. Reference the task id and any spec section (e.g., `phase-22-foo: enforce space_id scoping per CLAUDE.md §3`).

### 1.10 Quota limits
- **Never silently change model families or bypass assigned roles.**
- When a quota limit reports an announced reset time, schedule a wakeup 3–5 minutes after that reset time.
- Antigravity's automatic fallback rules (Claude CLI → Antigravity Claude Opus, with immediate notification to Jose) are in `GEMINI.md` §2.
- If automatic fallback is unavailable or also exhausted, or a service is down, **stop and ask Jose** how to proceed. Switching orchestrator (§1.11) is Jose's choice.

### 1.11 Switching between Claude and Antigravity
Neither tool can see the other's conversation, so everything needed to continue must live in the repository.

- **`HANDOFF.md` is the live cross-tool record.** Nero updates and commits it on the task branch when a plan is locked, after every gate in §1.6, and whenever Jose makes a decision. Replace old content rather than appending — history belongs in git and `PROJECT_PLAN.md`. The last update before a merge describes the state after the merge.
- **Starting or resuming:** read `CLAUDE.md` and `HANDOFF.md`, then compare the note against `git status`, the current branch, and recent commits. If they disagree, git is right: tell Jose, then fix `HANDOFF.md`.
- **Uncommitted changes you did not make** may be the other tool's unfinished work. Never discard, stash, or commit them without telling Jose.
- **No orphan authored docs or files:** Whenever an agent creates a new doc, spec, or config file in the repo outside an active feature branch, commit it on a `docs-`/`chore-` branch or explicitly ask Jose how to handle it before ending the turn — never leave newly authored repo files silently untracked.
- **One orchestrator at a time** in the working folder. `HANDOFF.md` names the tool that wrote it last.

### 1.12 Environment
- **Repository:** `C:\Users\designer\Documents\assistant\copilot` (native Windows git repository; public remote `jmrodrig/daily-copilot`).
- **Git-ignored local data (never commit):** `backend/data/`, `backend/notes/`, `backend/copilot.db*`, `backend/.env`, `backend/models/*.onnx`, `backend/vault_bridge/bin/`, `.logs/`, `desktop/public/screenshots`.
- **Backend:** Python 3.12, FastAPI / uvicorn, SQLite (`backend/copilot.db`), pytest (`backend/tests/`).
- **Desktop:** Node 24, React 18, Vite 5, TypeScript, Tailwind CSS, TipTap, Playwright (`desktop/`).
- **Mobile PWA (Capacitor-ready):** React 18, Vite 5, TypeScript, Tailwind CSS, TipTap, Playwright (`mobile/`, served at `/m/` on port `5174`, proxied via `:5173`).
- **Android (Legacy):** Kotlin / Jetpack Compose (`android/`, to be replaced by Capacitor `mobile/android/` at packaging milestone).
- **Ports & Launcher:** Backend `:8000` (`/health`), Desktop `:5173` (`--host 0.0.0.0`), Mobile PWA `:5174` (`--host 0.0.0.0`, proxied at `/m/`); managed via `scripts\start_tray.cmd` (`scripts/copilot_tray.pyw`).
- **Tailscale:** HTTPS `https://designer.tailf76a98.ts.net` (`100.125.227.113`).

---

## 2. Daily Co-Pilot rules that are easy to get wrong

- **Windows dev-server locking:** Never edit files while `uvicorn` (`:8000`), desktop `vite` (`:5173`), or mobile `vite` (`:5174`) is running — file locks, SQLite WAL contention, and HMR reload cascades break local sessions on Windows.
- **Tailscale Serve IPv4 binding:** Vite must bind `--host 0.0.0.0` (IPv4 `127.0.0.1`), or Tailscale Serve returns `502 Bad Gateway`. Preserve the `/api` and `/health` proxy rules in `desktop/vite.config.ts`.
- **`ask_first` conflict & dirty-state hygiene:** Keep `base_hash` optimistic conflict checks intact. In TipTap (`NoteEditor.tsx`), guard updates on real document changes (`transaction.docChanged`) and keep turn `access_mode` snapshotted so `ask_first` proposals do not trigger false-positive HTTP `409` conflicts.
- **Unified `history` audit trail & soft deletes:** Every DB row and note mutation records a full JSON snapshot plus actor `source` in `history`. Use application-level soft deletes (`deleted_at`), not silent DB cascades, and explicit file rename actions so history stays complete.
- **Public-repo secret hygiene:** `jmrodrig/daily-copilot` is public. Keep API keys and Vault credentials strictly in git-ignored `backend/.env`, typed as `SecretStr` in `backend/config.py`, and never print them in logs, commits, or screenshots.
- **CAD / Autodesk Vault / Inventor safety:** Never check in, overwrite, or mutate external Inventor/Vault files without explicit user confirmation.
- **Gantt & triage ranking discipline:** Completion history stays a *light tiebreaker* only so habitually deferred tasks are not buried. Gantt PDF imports keep manual UI review before committing tasks.

---

## 3. Architectural invariants

1. **Local-first & Tailscale-only privacy.** All project data and embeddings remain on the local workstation; no public endpoints.
2. **Two-box stateless chat.** `POST /api/chat/stream` holds no server session state; clients own threads with debounced atomic sync (`temp + os.replace`).
3. **Strict `space_id` isolation.** Notes, templates, tasks, saved views, prompts, people, chat history, and MCP settings stay scoped to their `space_id`.
4. **Strict `access_mode` enforcement.** `read_only`, `ask_first`, and `write_directly` guardrails are enforced on both backend and frontend.
5. **UI continuity & guarded removal.** `CopilotChat.tsx` stays mounted when collapsed so active streams survive navigation, and embedded TipTap widgets remain protected by `WidgetRemovalGuard`.
6. **Design system adherence.** UI matches `docs/COMPANION_APP_DESIGN_BRIEF.md`, `docs/brand/README.md`, and `shared/design-tokens.json`.

---

## 4. Before you say something is done

- Do changes have automated tests (`pytest` for backend logic, Playwright E2E for UI flows)?
- Did you actually run the tests, typecheck, and build — or only write/read them? State explicitly which.
- If a spec decision changed, were `ARCHITECTURE.md` and/or `docs/ASSISTANT_ARCHITECTURE.md` updated in the same commit?
- New deviation or open question? Record it in `PROJECT_PLAN.md` rather than resolving it silently in code.
- Are dev servers stopped during edits and only left running when delivering for manual verification?
- **Pre-merge `git status` hygiene callout:** Before merging to `main`, check `git status` and surface any lingering untracked or uncommitted files to Jose in one line rather than silently carrying "ignore file X" notes across phases.

---

## 5. Honesty

Label untested scaffolding, mocked endpoints, or estimates clearly. Never fabricate test results, build outcomes, or screenshot checks. Verify library APIs, CLI flags, and codebase behavior directly against the installed packages and source files rather than guessing.
