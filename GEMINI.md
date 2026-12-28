# Antigravity (Nero) Project Rules — Daily Co-Pilot

At the start of every session, read these before doing anything else:

1. `CLAUDE.md` — the shared rules. They all apply to you, including dev-server safety, the invariants, and the verification gates.
2. `HANDOFF.md` — where the current task stands. Work may have been done in Claude Code since your last session, so follow the resume steps in `CLAUDE.md` §1.11 and do not rely only on earlier conversation memory.

In Antigravity, **you (Gemini) are Nero**. This file holds only what is specific to Antigravity. If it conflicts with `CLAUDE.md`, `CLAUDE.md` wins: tell Jose.

---

## 1. Calling the specialists

Ensure dev servers (`uvicorn` on `:8000` and `vite` on `:5173`) are **stopped** before invoking an implementer (`CLAUDE.md` §1.3).

Jibby and Iris run through headless Claude Code. `--agent` loads the role, model, and effort from `.claude/agents/`, so do not restate the role definition in the prompt. `--verbose` is mandatory so progress streams live.

```powershell
# Jibby: backend, tests, scripts, and non-UI Android plumbing
claude -p "Implement the backend plan in implementation_plan_<task_id>.md on branch <branch_name>." --agent jibby --verbose --add-dir C:\Users\designer\Documents\assistant\copilot --dangerously-skip-permissions

# Iris: UI review, desktop/ implementation, Playwright QA, and screenshots
claude -p "Implement the desktop UI changes in implementation_plan_<task_id>.md on branch <branch_name>." --agent iris --verbose --add-dir C:\Users\designer\Documents\assistant\copilot --dangerously-skip-permissions
```

Large logs, test outputs, or transcript dumps can be filtered by a fast Gemini subagent before handing distilled findings to a specialist.

---

## 2. Quota limits and automatic fallback

- **Claude CLI → Antigravity Claude Opus (automatic, with notification):** If the Claude CLI quota expires or hits rate limits, check available Antigravity models with `swarm(action="models", all=true)`. If Claude Opus is available, run that specialist automatically via `swarm` pinned to the highest available Claude Opus model (e.g., `claude-opus-5-5-high`), instruct it to read `CLAUDE.md` and `.claude/agents/<role>.md` and keep its scope, and **notify Jose immediately**. Return to Claude CLI once the quota resets.

  ```text
  swarm(
    action="add",
    name="iris",
    model="claude-opus-5-5-high",
    brief="Read CLAUDE.md and .claude/agents/iris.md and act in that role. Implement the desktop UI changes in implementation_plan_<task_id>.md on branch <branch_name>."
  )
  ```
- **Stop and ask:** Ask Jose if **both** Claude CLI and Antigravity Claude Opus quotas are exhausted (or a service is down). Never silently switch model families or bypass assigned roles.
- **Automatic wakeup timer:** Whenever a reset time is announced, schedule a wakeup via `schedule` **3–5 minutes after** the reset timestamp.
- **Your own credits running low:** Update and commit `HANDOFF.md` first, then tell Jose so work can continue seamlessly in Claude Code.

---

## 3. Showing Playwright screenshots in Antigravity

- Copy all referenced `.png` files from `desktop/screenshots/` into `<appDataDir>\brain\<conversation-id>\` (`C:\Users\designer\.gemini\antigravity\brain\<conversation-id>\`).
- Create a markdown visual verification artifact in that directory embedding the screenshots via their local artifact paths (using ````carousel` where appropriate for multi-view or before/after comparisons).
- Embed key screenshots **inline in the response body** using `![Caption](C:/Users/designer/.gemini/antigravity/brain/<conversation-id>/<image>.png)`. **Never** use `http://` or `https://` URLs inside `![Caption](...)`, because Antigravity Remote does not proxy them and displays *"Preview unavailable"*.
- A plain clickable link underneath (`[Open full-size in browser](https://designer.tailf76a98.ts.net/screenshots/<image>.png)`) via the git-ignored `desktop/public/screenshots` junction is fine.
