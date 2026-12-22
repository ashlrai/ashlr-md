# Contributing to Ashlr MD

Start with the [roadmap](./ROADMAP.md#next) or look for issues labeled
[good first issue](https://github.com/ashlrai/ashlr-md/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
Use the [issue templates](https://github.com/ashlrai/ashlr-md/issues/new/choose)
for bugs and feature requests, or see [SUPPORT.md](./SUPPORT.md) for questions.
The [code of conduct](./CODE_OF_CONDUCT.md) applies to project spaces.

## Contribute with an agent

People and agents use the same pull request flow. Have your agent read
[AGENTS.md](./AGENTS.md) and [llms.txt](./llms.txt).

1. Fork the repository and clone your fork. From the clone, track the project
   and start your branch:

   ```bash
   git remote add upstream https://github.com/ashlrai/ashlr-md.git
   git fetch upstream
   git switch -c my-change upstream/main
   ```

   Follow [Develop](#develop) to install dependencies and start the app.
   Keep the lockfiles pinned. Regenerate them when changing dependencies.

2. Make one change per pull request and keep the diff small. Never commit
   secrets: both diff secret scans fail closed. Keep an agent's working
   notes out of the commit too; `.gitignore` skips a `task_plan.md` or
   `notes.md` at the repository root.
3. Run the local CI gate before pushing:

   ```bash
   scripts/ci-local.sh upstream/main
   ```

   It runs every blocking step of the required `fast` CI job (typecheck,
   Biome, the CI gate and setup regression tests, the dependency plan parser
   tests, `bun run test:unit`, npm script paths, doc links, version sync,
   workflow run-block syntax and the crypto policy), the conflict tests, and
   the secret-shape diff scan (`.github/tests/secret-shape/scrub.pl`). It also
   classifies the diff with `scripts/ci/select.mjs` and adds Vitest on changed
   files when the frontend changed, plus `cargo clippy` and `cargo test` on
   the affected crates when Rust changed (defaulting
   `TAURI_CONFIG='{"bundle":{"resources":null}}'` so fresh checkouts pass
   without pre-built sidecars). The default base is `origin/main`, which in a
   fork clone is your fork, so pass `upstream/main` (or `HEAD` to check
   uncommitted changes).

   Note that `bun run test:unit` matters even for docs: its punctuation test
   fails on an em or en dash in the top-level Markdown, `docs/`,
   `integrations/`, `samples/` and the landing page, as well as in UI strings.

   For a docs-only change, `bun run check:doc-links` and `bun run doclive:check`
   cover links and doc claims. After editing `docs/AGENTS.md`, also run
   `python3 scripts/check-docs.py`. After editing `llms.txt` or
   `llms-full.txt`, copy it over the deployed copy in `landing/` and run the
   llms.txt test. The `landing/` copies are what the website serves, and no CI
   job runs this test (only `bun run test` does), so a stale copy would merge
   unnoticed:

   ```bash
   cp llms.txt llms-full.txt landing/
   node --test scripts/llms-txt.test.mjs
   ```

   Many docs double as test fixtures: a test reads the file and checks its
   examples, headings, counts or lists against the real code. Markdown changes
   alone do not select the JS gate in `scripts/ci/select.mjs`, and the fast
   job's `test:unit` runs only three files. The agent guide also selects Rust
   tests in `ci-local.sh` because they read it. After editing one of these
   files, run the test that reads it:

   | Doc | Test that reads it |
   |---|---|
   | `README.md`, `ROADMAP.md`, `docs/AGENTS.md`, `docs/EXAMPLES.md`, `docs/INSTALL.md`, `docs/PHANTOM.md`, `docs/RELEASING.md`, `docs/SHORTCUTS.md`, `landing/index.html`, `samples/showcase.md`, `integrations/obsidian/README.md`, `integrations/vscode/README.md` | `src/docFacts.test.ts` |
   | `README.md`, `docs/local-ai.md` | `src/ai/noProviderWording.test.ts` |
   | `llms.txt`, `landing/llms.txt` | `src/lib/llms-file.test.ts`, `test/llms/links.test.ts` (and `scripts/llms-txt.test.mjs`, above) |
   | `llms-full.txt`, `landing/llms-full.txt` | `scripts/check-docs.py`, `scripts/llms-txt.test.mjs` |
   | `docs/mdlint-autofix-fixture-index.md` | `src/lib/mdlint-autofix-fixture-index.test.ts` |
   | `docs/mdlint-autofix-guide.md` | `src/lib/mdlint-guide.test.ts` |
   | `docs/mdlint-autofix-order-review.md` | `src/lib/mdlint-autofix-order-review.test.ts` |
   | `docs/mdlint-autofix-preservation.md` | `src/lib/mdlint-autofix-preservation.test.ts` |
   | `docs/mdlint-fix-output-reference.md` | `src/lib/mdlint-fix-output-reference.test.ts` |
   | `docs/mdlint-image-rule-boundaries.md` | `src/lib/mdlint-image-rule-boundaries.test.ts` |
   | `docs/mdlint-link-rule-boundaries.md` | `src/lib/mdlint-link-rule-boundaries.test.ts` |
   | `docs/mdlint-placeholder-resolution.md` | `src/lib/mdlint-placeholder-resolution.test.ts` |
   | `docs/integration-bracket-preservation.md`, `docs/bracketed-prose-example-table.md` | `src-tauri/bins/mdopener-mcp/tests/integration.rs` |

   ```bash
   bunx vitest run --project unit src/docFacts.test.ts src/ai/noProviderWording.test.ts
   cargo test --manifest-path src-tauri/Cargo.toml -p mdopener-mcp --test integration bracket
   ```

   `integration.rs` also reads `docs/AGENTS.md`; `ci-local.sh` already runs
   the Rust tests when that file changes.

   `ci-local.sh` runs the secret-shape diff scan, but not Gitleaks (which
   requires a separate binary and also blocks the required check). With
   [Gitleaks](https://github.com/gitleaks/gitleaks) installed (CI pins 8.30.0
   and ignores any repository Gitleaks config), scan your commits:
   `gitleaks git . --log-opts="upstream/main..HEAD" --redact`.

4. Push your branch to your fork and open a pull request against `main`. Fill
   in the template with what changed and the checks you ran.
5. `Check (Linux)` runs on the pull request and again in the merge queue.
   A maintainer enables auto-merge on fork pull requests. See [CODEOWNERS](./.github/CODEOWNERS)
   for paths that need an owner's review.

## Prerequisites

- [Rust](https://rustup.rs). `rust-toolchain.toml` pins 1.99.1, the same
  compiler the release workflows install. The crates in `src-tauri/Cargo.lock`
  need rustc 1.90 or newer (`tauri-build` 2.7.4 and `tauri-utils` 2.10.2).
  `scripts/setup.sh` installs that pin when rustup is present, and stops with
  the required version when rustc is older.
- [Bun](https://bun.sh) (CI pins 1.3.14)
- [Node.js](https://nodejs.org): `scripts/ci-local.sh` classifies the diff with
  `node scripts/ci/select.mjs`, and many gates run under `node --test`
- Python 3: `scripts/check-docs.py` and the dependency plan parser tests.
  The release assembly validator tests need Python 3.11 or later (`tomllib`).
  `scripts/test-mcp-setup.py` also compiles small test programs with `rustc`
- Perl: the secret-shape scan (`.github/tests/secret-shape/scrub.pl`)
- macOS: Xcode Command Line Tools for the Rust CLIs. Use Xcode 26 or newer
  with the macOS 26 SDK to build the desktop app and its Swift sidecars.
- Windows: the MSVC build tools
- Linux: a C toolchain and the
  [Tauri Linux packages](https://tauri.app/start/prerequisites/#linux)

`scripts/ci-local.sh` is a Bash script. Bun, Node.js, Python 3 and Perl cover
the fast checks in step 3 of [Contribute with an agent](#contribute-with-an-agent).
Rust and the platform toolchain are also needed when the selector enables
Rust gates (including changes to `docs/AGENTS.md` or root `llms*.txt`), to
build the app, change Rust code, or run `scripts/test-mcp-setup.py`.

## Develop

Install the [platform prerequisites](#prerequisites). From the repository root
on macOS or Linux:

```bash
bash scripts/setup.sh
```

On Windows, use PowerShell 7 and run `pwsh -File scripts/setup.ps1` from the
repository root. Setup installs the pinned Rust toolchain and Bun if needed,
installs JS dependencies with the frozen lockfile, and runs smoke checks.

For frontend work, run `bun run dev` and open
`http://localhost:1420` while the dev server is running. The browser can render the frontend.
Use the native app for file, menu, and MCP flows. On macOS or Linux, build
the sidecars before the first desktop run and after changing their code:

```bash
bash scripts/build-sidecars.sh
bun run tauri dev
```

On macOS, check that the sidecar build reports success for both
`mdopener-afm` and `mdopener-setdefault`. The desktop build needs both files
in `src-tauri/target/release/`.

On Windows, build the sidecars with
`cargo build --release --manifest-path src-tauri/Cargo.toml -p mdopen -p mdopener-mcp`
before running `bun run tauri dev`.

In a second terminal, run the frontend checks:

```bash
bun run typecheck
bun run lint
bun run test:unit
```

The full `bun run test` also builds and tests the Rust CLIs. Run
`bun run build` to check the production frontend bundle.

## Quality gates (all must pass)

```bash
bun run typecheck        # tsc --noEmit
bunx biome check src     # lint + format
bun run test             # llms.txt node test, then the full Vitest suite
bun run test:unit        # fast lane CI runs first: punctuation, CLI build setup, mdlint
bun run check:crypto     # classical-only crypto policy
bun run check:doc-links  # relative links in the repo's Markdown resolve
node --test scripts/package-scripts.test.mjs  # npm scripts point at files that exist
node --test scripts/ignore-scripts.test.mjs scripts/install-macos-probe.test.mjs scripts/patched-deps.test.mjs scripts/tauri-plugins-sync.test.mjs scripts/sonar-q9.test.mjs scripts/updater-tmpdir.test.mjs  # repo guards no CI job runs
node --test scripts/ci/*.test.mjs scripts/setup.test.mjs  # CI, release gate and setup script regressions
python3 scripts/test-apt-dependency-plan.py && python3 scripts/test-apt-https-sources.py && python3 scripts/test-prefetch-tauri-bundler-tools.py && python3 scripts/ci/apt-budget.test.py && python3 scripts/test-connect-cursor.py  # dependency plan parser and Cursor connect regressions
python3 scripts/test-mcp-setup.py  # MCP setup helper (needs rustc; CI runs it only on main and daily)
bun run test:select      # tests for scripts/ci/select.mjs, the diff classifier ci-local.sh uses (fails open to every gate)
bun run test:conflicts   # fixture-rebase tests for scripts/resolve-conflicts.mjs
bun run test:freshness && bun run fresh:check  # generated release blocks (`bun run fresh:sync` rewrites them)
bun run test:doclive && bun run doclive:check  # doc claims vs code + generated docs blocks (`bun run doclive:sync` rewrites them)
bun run check:version    # package.json, tauri.conf.json and Cargo.toml versions agree
bun run check:workflow-bash  # bash -n every bash/sh run block in .github/workflows
python3 scripts/check-docs.py  # docs/AGENTS.md matches tool_registry() and the CLI HELP
node --test scripts/check-readme-parity.test.mjs && node scripts/check-readme-parity.mjs
TAURI_CONFIG='{"bundle":{"resources":null}}' cargo check --workspace --manifest-path src-tauri/Cargo.toml
TAURI_CONFIG='{"bundle":{"resources":null}}' cargo clippy --workspace --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
TAURI_CONFIG='{"bundle":{"resources":null}}' cargo test --workspace --manifest-path src-tauri/Cargo.toml   # Rust unit tests
python3 scripts/test-release-provenance.py && python3 scripts/test-prepare-release-assembly.py && python3 scripts/test-release-archive.py && python3 scripts/test-assemble-updater.py  # release assembly validator (Python 3.11+; renameat2 tests require Linux/glibc)
cargo test --locked --manifest-path scripts/release-signature-check/Cargo.toml  # release signature checker
python3 scripts/test-publish-verified-release.py  # release publisher (no CI job runs it)
bunx vite build          # production frontend build
HOME=$(mktemp -d) bun run bench:render  # render benchmark (see bench/README.md); not part of CI
bun audit                # known-vuln JS deps (advisory)
cargo audit --file src-tauri/Cargo.lock  # known-vuln Rust deps (advisory; cargo install cargo-audit)
```

Run `bunx biome check --write src` to auto-fix formatting and imports. The
`TAURI_CONFIG` override above skips `tauri-build`'s `bundle.resources` check so
the workspace commands work on a fresh checkout without running
`bash scripts/build-sidecars.sh` first; omit it after building sidecars to
verify the resource paths too. On macOS, five offline lookalike-canary Rust
tests bind `127.0.0.2`, which macOS does not alias on `lo0` by default (unlike
Linux); add `sudo ifconfig lo0 alias 127.0.0.2 up` to run them locally, or pass
`-- --skip lookalike --skip anthropic_is_unreachable_offline`.

The pull request check runs only the fast job's subset of this list (listed
at the end of this section), and the full suites after merge add the whole
Vitest suite, the Rust checks, the release assembly validator tests and the
production build. No workflow runs the rest, so a regression in them merges
unnoticed unless you run them: the `scripts/llms-txt.test.mjs` half of
`bun run test`, `test:conflicts`, the freshness and doclive lines,
`check-docs.py`, the README parity check, the two MCP setup helper tests, the
release publisher test, and the repo guards on the second `node --test` line.
`ci-local.sh` covers the entire blocking fast job, the secret-shape scan and
`test:conflicts`. Run the others when you touch what they check.

The repo guards check:

- `ignore-scripts.test.mjs`: each `bun`, `npm`, `pnpm` or `yarn install` in
  `scripts/install.sh`, `scripts/setup.sh`, `scripts/setup.ps1` and
  `scripts/generate-icons.sh` passes `--ignore-scripts`, or the line above it
  is an `# ignore-scripts exception: <reason>` comment.
- `install-macos-probe.test.mjs`: `scripts/install.sh` checks the macOS CPU
  architecture and Xcode Command Line Tools before building.
- `patched-deps.test.mjs`: every `patchedDependencies` entry in
  `package.json` points at a patch file that exists and starts with
  `diff --git`.
- `tauri-plugins-sync.test.mjs`: every `@tauri-apps/plugin-*` dependency has a
  matching `tauri-plugin-*` line in `src-tauri/Cargo.toml`.
- `sonar-q9.test.mjs`: ordering and hunk-matching edge cases in
  `scripts/ci/select.mjs` and `scripts/resolve-conflicts.mjs`.
- `updater-tmpdir.test.mjs`: `scripts/test-assemble-updater.py` does not
  hard-code a `/tmp/` path.

`scripts/fast-check.sh` is a quicker pre-push pass: typecheck, `bun run lint`,
`bun run check:workflow-bash`, then `node --test` on every `*.test.mjs`,
`*.test.cjs` or `*.test.js` file changed against `origin/main`, including
untracked ones (it skips `scripts/fast-check.test.mjs`, which runs
`fast-check.sh` itself). It prints PASS or FAIL per step and the total time.
It takes no base argument, so in a fork clone it compares against your fork's
`main`; sync that with upstream first, or use `scripts/ci-local.sh upstream/main`.

After adding, renaming or removing a test in `src/lib/mdlint-autofix.test.ts`,
run `bun run docs:fixtures` to regenerate
[docs/mdlint-autofix-fixture-index.md](./docs/mdlint-autofix-fixture-index.md).
The index is a lookup aid, so no test fails while it lags the test file.

`scripts/ci-local.sh [base-ref]` runs every blocking step of the fast job,
the secret-shape diff scan, and the JS/Rust gates your change needs before
you push. On a pull request, `Check (Linux)` is the one required check. It passes only when these jobs in `.github/workflows/ci.yml` succeed:

- the fast job: typecheck, Biome, the CI gate and setup regression tests, the dependency
  plan parser tests, `bun run test:unit`, npm script paths, doc links, version
  sync, workflow run-block syntax and the crypto policy (`bun audit` runs too,
  but does not block);
- two diff secret scans: Gitleaks and the secret-shape scan.

The same check runs again in the merge queue. The full suites run after merge
on `main` and daily: `Linux full suite (JS)` runs the unit Vitest project and
frontend build, `Linux full suite (Rust)` runs the workspace Rust gates,
release validator and CLI Vitest project, and `macOS full suite` runs workspace
Clippy. Run the suites above for anything
beyond a docs change. If you touch a release script in `scripts/` (the
`*release*` files, `assemble-updater.py` or `release-signature-check/`), run
the three release lines too; no pull request job runs them.

The editor companions in `integrations/` are separate packages, each with its
own `package.json`. No workflow installs, typechecks, tests or builds them,
and the root typecheck, Biome and Vitest cover only `src/` (and Vitest
`test/`), so the required check passes whatever state they are in. The only
gate that reads them is the punctuation test in `bun run test:unit`. After
changing one, run its own checks from its folder:

```bash
cd integrations/vscode && npm install && npm test         # tsc, then node:test on src/*.test.ts
cd integrations/obsidian && bun install --frozen-lockfile && bun run typecheck && bun run test && bun run build
cd integrations/raycast && bun install && bun run typecheck && bun run test && bun run build
```

Use `bun run test` for the Obsidian plugin, not `bun test`: its script runs
the tests under Node. Each folder's README covers building and installing it.

## DeepWiki documentation

[`.devin/wiki.json`](./.devin/wiki.json) steers DeepWiki generation with
repository-wide notes and an explicit list of pages. DeepWiki generates only
the listed pages, so update their titles and purposes when major areas of the
codebase change; keep parent titles in sync when renaming pages. Both
`repo_notes` and a nonempty `pages` array are required. See the
[DeepWiki configuration guide](https://docs.devin.ai/work-with-devin/deepwiki)
for the format and limits.

The config does not itself trigger indexing or refresh. Follow DeepWiki's
service instructions to index the repository and regenerate the wiki after
changes. Generated documentation is a navigation aid; source code and the
maintained guides remain authoritative.

## Resolving merge conflicts

Some files churn on every PR and are resolved mechanically, never by hand.
The rules match by file name, so they apply at any depth. "Main's version"
below assumes a rebase onto `main`, the usual flow; during a `git merge`,
"ours" is your current branch instead.

- `CHANGELOG.md` is union-merged: both sides' entries survive. The root
  `.gitattributes` sets `merge=union` for it too, but GitHub's server-side
  merge ignores custom drivers, so the attribute only helps local
  `git merge` and `git rebase` runs.
- `CLAUDE.md` and `README.md` take main's version and re-apply the PR's
  own hunks; a hunk whose preimage is gone keeps main's version.
- `bun.lock`, `bun.lockb` and `Cargo.lock` are never hand-merged: take
  main's version, then re-run `bun install` or `cargo metadata`. Resolve the
  manifest beside it (`package.json` or `Cargo.toml`) first. The manifest
  must not change during the regeneration, and resolved sources must stay
  on `registry.npmjs.org` or `crates.io`; otherwise the lockfile is left for
  a human.

When a rebase stops on conflicts (from a fork clone,
`git rebase upstream/main`; in a clone of `ashlrai/ashlr-md`,
`git rebase origin/main`):

```bash
bun run resolve-conflicts        # or: node scripts/resolve-conflicts.mjs
```

Each conflicted path is resolved by the rules above and staged; anything
else, including a file that main deleted, is reported and left for a human.
The command exits non-zero while any path is still unmerged. Finish those,
re-run it, then `git rebase --continue`. `--dry-run` previews without
touching files. `bun run test:conflicts` runs the fixture-rebase test suite.

## Principles

- **Local-first.** Nothing leaves the device without explicit user action.
- **No GPL** in the bundled dependency tree (keeps the MIT promise intact).
- **Verify in the real app**, not just in theory; a feature is done when it
  works end-to-end and looks great in all three themes (Paper / Sepia / Midnight).
- Match the surrounding code style; comment the non-obvious.

## Architecture

- `src/`: React + TypeScript frontend (Zustand stores, react-markdown renderer,
  Milkdown/CodeMirror editors, AI sidebar, export).
- `src-tauri/src/`: Rust core (file I/O, watcher, deep links, AI proxy, IPC server).
- `src-tauri/bins/`: the `mdopen` CLI, the `mdopener-mcp` MCP server, and the macOS Swift sidecars (`mdopener-afm` on-device AI, `mdopener-setdefault` default-handler helper).

## License

By contributing you agree your contributions are licensed under the [MIT License](./LICENSE).
