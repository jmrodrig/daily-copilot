# Agent Setup (Moved)

The Daily Co-Pilot multi-agent working agreement is no longer duplicated across multiple setup files. Use these single-source locations instead:

- **[`CLAUDE.md`](../CLAUDE.md)** — Shared working agreement for all agents (roles, git/branch rules, dev-server safety, verification gates, invariants, and honesty rules).
- **[`GEMINI.md`](../GEMINI.md)** — Antigravity-specific supplement (headless `claude -p --agent` commands, automatic Opus quota fallback, and inline Playwright screenshot display).
- **[`.claude/agents/`](../.claude/agents/)** — Shared specialist definitions (`jibby.md`, `iris.md`), including model and effort settings.
- **[`HANDOFF.md`](../HANDOFF.md)** — Live cross-tool handoff state for switching between Claude Code and Antigravity.
