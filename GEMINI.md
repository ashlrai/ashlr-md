# Gemini CLI instructions

@./AGENTS.md

[AGENTS.md](AGENTS.md) is the canonical brief for every coding agent working in `ashlr-md` (Codex, Claude Code, Cursor, GitHub Copilot, Gemini CLI, Grok, Devin, Aider, Windsurf, or a local model). The import above loads it. If your tool does not follow imports, read AGENTS.md before changing anything.

Quick reference (details and exceptions live in AGENTS.md and CONTRIBUTING.md):

- Toolchain: Bun
- Setup: `bash scripts/setup.sh` (or `bun install --frozen-lockfile --ignore-scripts`)
- Test: `bun run test:unit` (then `bun run test` for the full suite)
- Before opening a PR: `scripts/ci-local.sh origin/main` (pass `upstream/main` from a fork)
- Open a focused PR against the default branch; never force-push shared branches or bypass required checks.
- In the PR template, say what changed and list the checks you ran.
- Never commit secrets, tokens or personal data.
