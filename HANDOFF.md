# Handoff — where the work stands

Nero keeps this file current. When to update it and how to resume from it are in `CLAUDE.md` §1.11. Replace old content rather than appending: history belongs in git and `PROJECT_PLAN.md`.

- **Last updated:** 2026-12-29, by Antigravity (Nero)
- **Task:** `phase-23-mobile-pwa-tasks` (Mobile Companion PWA — Milestone 2 + Feedback Rounds 1–2 + Unified Collapsible `References` Container across Backend, Desktop & Mobile)
- **Branch:** `phase-23-mobile-pwa-tasks` (branched from `main` at `7c80eea`; **not merged, not pushed**)
- **Last gate passed (`CLAUDE.md` §1.6):**
  - Gate 1 (Local QA):
    - Backend (`backend/`): `pytest` **`990/990` passed** (`12` new tests in `test_note_references.py`).
    - Mobile (`mobile/`): `typecheck`, `build`, Playwright **`117/118`** on full run (the 1 transient flake in `mobile-task-sheet.spec.ts` "pickers: status…" passed `3/3` on immediate rerun).
    - Desktop (`desktop/`): `typecheck`, `build`, `note-references.spec.ts` (`5/5`), `note-tags.spec.ts`, and `chat-history-sync.spec.ts` all passed. (`reference-pills.spec.ts` has 2 pre-existing outdated assertions from Phase 19/20 slash-menu additions — last modified in `1732ed6` prior to `slashCommand.tsx` commits `27abe46`–`c64c119`.)
  - Gate 2 (Iris UI Audit & Screenshots): inspected Desktop (`note-references-*.png`) and Mobile (`m2f3-*.png`) screenshots confirming the calm collapsed-by-default `References` row replaces the bulky `Linked tasks` / `Linked conversations` banners on both apps.
  - Gate 4 pre-check (Adversarial Audit): verified zero `/api/local-files/*` calls in `mobile/`, zero Gantt UI/filters in `mobile/`, strict `space_id` scoping & code-block/server-path/hidden-folder exclusions in `GET /api/notes/references`.

## Working tree note
Clean after committing Section 7 (Unified Collapsible `References` Container) on `phase-23-mobile-pwa-tasks`.

## Next step
Gate 3 (User Verification): Jose tests the unified collapsible **`References`** container on both Desktop (`http://localhost:5173` / `https://designer.tailf76a98.ts.net`) and Mobile (`https://designer.tailf76a98.ts.net/m/`), and gives explicit approval before merging `phase-23-mobile-pwa-tasks` into `main` (`--no-ff`). Next milestones: M3 (Co-Pilot Chat & Web Share Receiver) and M4 (Capacitor native Android APK + `VoiceRecordingService.kt` port); shared Wispr Flow–style dictation (`POST /api/voice/dictate`) earmarked across Desktop & Mobile.
