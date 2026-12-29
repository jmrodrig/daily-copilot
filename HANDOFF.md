# Handoff — where the work stands

Nero keeps this file current. When to update it and how to resume from it are in `CLAUDE.md` §1.11. Replace old content rather than appending: history belongs in git and `PROJECT_PLAN.md`.

- **Last updated:** 2026-12-29, by Antigravity (Nero)
- **Task:** `phase-23-mobile-pwa-tasks` (Mobile Companion PWA — Milestone 2 + Phone-Testing Feedback Rounds 1 & 2)
- **Branch:** `phase-23-mobile-pwa-tasks` (branched from `main` at `7c80eea`; **not merged, not pushed**)
- **Last gate passed (`CLAUDE.md` §1.6):**
  - Gate 1 (Local QA): `mobile/` `typecheck`, `build`, and full Playwright **`114/114` passed** (`33` M1 + `43` M2 + `27` Round 1 A–F + `11` Round 2 A–D, mocked API). Zero backend/desktop changes (backend `978 passed` and desktop checks unchanged from M1).
  - Gate 2 (Iris UI Audit & Screenshots): 14 new `m2f2-*.png` captures + refreshed M1/M2/Round-1 captures in `mobile/screenshots/`; Nero inspected all 14 `m2f2-*` screens confirming Round-2 A–D visually (slash menu, Attach → Create task, `+ New task`, long-press highlight + task opened in place, full-width comment composer with Send pinned right & Attach in `H`'s slot, subtle right-aligned `Cancel`/`Save`).
  - Gate 4 pre-check (Adversarial Audit): verified `mobile/`-only scope, `gantt` views stripped at fetch, `is_gantt_task` & `gantt_color_by` preserved on view save/reset, zero `/api/local-files/*` calls, zero `<form>` wrappers around `CompactRichEditor`, and inert server paths preserved.

## Working tree note
Clean after committing Milestone 2 Feedback Round 2 (Items A–D) on `phase-23-mobile-pwa-tasks`.

## Next step
Gate 3 (User Verification): Jose tests Round-2 Items A–D on Android Chrome over Tailscale (`https://designer.tailf76a98.ts.net/m/`), including the `/` slash menu with real Android virtual keyboard and `450ms` touch long-press on task pills (verifying callout suppression), and gives explicit approval before merging `phase-23-mobile-pwa-tasks` into `main` (`--no-ff`). Next milestones: M3 (Co-Pilot Chat & Web Share Receiver) and M4 (Capacitor native Android APK + `VoiceRecordingService.kt` port); shared Wispr Flow–style dictation (`POST /api/voice/dictate`) earmarked across Desktop & Mobile.
