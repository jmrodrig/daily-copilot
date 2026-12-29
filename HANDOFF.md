# Handoff — where the work stands

Nero keeps this file current. When to update it and how to resume from it are in `CLAUDE.md` §1.11. Replace old content rather than appending: history belongs in git and `PROJECT_PLAN.md`.

- **Last updated:** 2026-12-29, by Antigravity (Nero)
- **Task:** `phase-23-mobile-pwa-tasks` (Mobile Companion PWA — Milestone 2 + Phone-Testing Feedback Items A–F)
- **Branch:** `phase-23-mobile-pwa-tasks` (branched from `main` at `7c80eea`; **not merged, not pushed**)
- **Last gate passed (`CLAUDE.md` §1.6):**
  - Gate 1 (Local QA): `mobile/` `typecheck`, `build`, and Playwright **103 passed** (33 M1 + 43 M2 + 27 M2 feedback A–F, mocked API). Zero backend/desktop changes (backend `978 passed` and desktop checks unchanged from M1).
  - Gate 2 (Iris UI Audit & Screenshots): 26 new `m2f-*.png` captures + refreshed M1/M2 captures in `mobile/screenshots/`; Nero inspected 15 `m2f-*` screens confirming Items A–F visually (Move ▾ strictly inside card border, compact rich editors & portal-floated popovers, pre-filled `CreateTaskSheet`, `Assignees` inside `FiltersSheet`, any-order keyword search, and Desktop-style task/note/url pills).
  - Gate 4 pre-check (Adversarial Audit): verified `mobile/`-only scope, `gantt` views stripped at fetch, `is_gantt_task` & `gantt_color_by` preserved on view save/reset, zero `/api/local-files/*` calls, zero `<form>` wrappers around `CompactRichEditor`, and inert server paths preserved in rich description & comments.

## Working tree note
Clean after committing Milestone 2 Feedback Items A–F on `phase-23-mobile-pwa-tasks`.

## Next step
Gate 3 (User Verification): Jose re-tests Milestone 2 + Items A–F on Android Chrome over Tailscale (`https://designer.tailf76a98.ts.net/m/`), including the Spirit Yachts `Owner` and `Job type` fields and the side-scrolling embedded comment-composer toolbar (~270px wide next to `Post`), and gives explicit approval before merging `phase-23-mobile-pwa-tasks` into `main` (`--no-ff`). Next milestones: M3 (Co-Pilot Chat & Web Share Receiver) and M4 (Capacitor native Android APK + `VoiceRecordingService.kt` port); shared Wispr Flow–style dictation (`POST /api/voice/dictate`) earmarked across Desktop & Mobile.
