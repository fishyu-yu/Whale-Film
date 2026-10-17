# CLAUDE.md

@AGENTS.md

Claude Code reads the rules in `AGENTS.md` (imported above); they are the single source of truth for every AI coding agent working in this repository. Keep project rules there, not here, so the two files cannot contradict each other.

Claude-specific notes:

- `.claude/` (worktrees, local settings) is git-ignored; do not commit anything from it.
- Verify with the commands in `AGENTS.md` ("Before committing") before reporting work as done, and state which checks were not run.
