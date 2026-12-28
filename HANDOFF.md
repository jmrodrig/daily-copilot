# Handoff — where the work stands

Nero keeps this file current. When to update it and how to resume from it are in `CLAUDE.md` §1.11. Replace old content rather than adding to it: history belongs in git and `PROJECT_PLAN.md`.

- **Last updated:** 2026-12-28, by Antigravity (Nero)
- **Task:** Chat panel scroll snap-back fix (`phase-21-fix-chat-scroll`)
- **Branch:** `main` (post-merge of `phase-21-fix-chat-scroll`)
- **Last gate passed (`CLAUDE.md` §1.6):** Verified by Jose; typecheck, build, and Playwright QA passed (`chat-scroll`, `chat-history-sync`, `cad-vault-assistant` — 12/12); committed on `phase-21-fix-chat-scroll` and merged into local `main` (`--no-ff`). Local `main` is ahead of `origin/main` (not pushed).

## Working tree note
Pre-existing uncommitted files remain untouched in the working tree:
- `docs/ASSISTANT_ARCHITECTURE.md`
- `docs/mockups/` → `docs/mockups - deprecated/`
- `desktop/dev-dist/sw.js`
- `desktop/test-results/.last-run.json`

Never discard, stash, or commit them without Jose's direction.

## Next step
Ready for the next task, or to commit/clean up the remaining uncommitted docs files on Jose's direction.
