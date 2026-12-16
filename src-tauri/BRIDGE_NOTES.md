# BRIDGE_NOTES: RQ-LF-DOCSTRUTH-ASHLRMD-1216054189

## Summary
Docstruth pass on README.md quickstart and CLI docs at v0.7.7. No doc was wrong, so no files changed (net LOC 0).

## Commands run (temp HOME, real RUSTUP_HOME/CARGO_HOME)
- `mdopen --help`: flags table in README matches.
- `mdopener-mcp --version --json`: `{"version":"0.7.7"...}` as README says.
- `mdopener-mcp --help`, `doctor --json`, `doctor --fix --json` (dry run), `setup --local --json`, `--ashlr-handshake --json`, `--export-tool-schema`: all work and match the README command table.
- `python3 scripts/check-docs.py`: 11 tests OK.
- `bun run check:doc-links`: 53 files, 452 links, 0 broken.
- `cmp llms*.txt landing/`: in sync.
- Not run: `scripts/install.sh` (builds and installs into $HOME), `mdopen samples/agent-plan.md` (needs the app); both targets exist.

## Result
Pass: all checks. Fail: none. Nothing to fix; no PR content needed.
