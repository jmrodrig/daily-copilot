# Handoff — where the work stands

Nero keeps this file current. When to update it and how to resume from it are in `CLAUDE.md` §1.11. Replace old content rather than adding to it: history belongs in git and `PROJECT_PLAN.md`.

- **Last updated:** 2026-12-28, by Antigravity (Nero)
- **Task:** Repo cleanup — remove deprecated `docs/mockups/`, untrack & git-ignore `desktop/dev-dist/` and `desktop/test-results/`, refresh handoff (`chore-cleanup-mockups-and-artifacts`)
- **Branch:** `chore-cleanup-mockups-and-artifacts` (branched from `main` at `c294392`, after `phase-21-inventor-vault-cad`, `chore-multi-agent-charter`, and `phase-21-fix-chat-scroll` were merged to local `main`; local `main` is ahead of `origin/main` by 7 commits, not pushed)
- **Last gate passed (`CLAUDE.md` §1.6):** Cleanup changes committed on `chore-cleanup-mockups-and-artifacts`; awaiting Jose's decision on `docs/ASSISTANT_ARCHITECTURE.md` + proposed `CLAUDE.md` orphan-file hygiene rule, and explicit approval to `--no-ff` merge to `main`.

## Working tree note
Only `docs/ASSISTANT_ARCHITECTURE.md` (created `2026-11-24`, never committed) remains untracked while awaiting Jose's direction.

## Next step
On Jose's confirmation, optionally add `docs/ASSISTANT_ARCHITECTURE.md` and the proposed `CLAUDE.md` hygiene rule to `chore-cleanup-mockups-and-artifacts`, update `HANDOFF.md` for post-merge state, and `--no-ff` merge to local `main`.
