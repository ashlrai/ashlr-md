import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT, tmpDir } from './test-kit.mjs';

const root = REPO_ROOT;

test('the root lockfile uses the format supported by the guardian on Bun 1.1.42', () => {
  const lock = readFileSync(join(root, 'bun.lock'), 'utf8');
  const version = /^\s*"lockfileVersion"\s*:\s*(\d+)\s*,/m.exec(lock)?.[1];
  assert.equal(version, '0');
});

function bash(script, env) {
  return spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

test('setup, install and contributor scripts parse', () => {
  for (const file of [
    'scripts/setup.sh',
    'scripts/install.sh',
    'scripts/rustc-version.sh',
    'scripts/ci-local.sh',
    'scripts/fast-check.sh',
  ]) {
    const result = spawnSync('bash', ['-n', file], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('LICENSE and all JS, Rust, and packaging manifests declare MIT consistently', () => {
  const license = readFileSync(join(root, 'LICENSE'), 'utf8');
  assert.match(license, /^MIT License\r?\n/);
  for (const rel of [
    'package.json',
    'integrations/obsidian/package.json',
    'integrations/raycast/package.json',
    'integrations/vscode/package.json',
  ]) {
    const pkg = JSON.parse(readFileSync(join(root, rel), 'utf8'));
    assert.equal(pkg.license, 'MIT', `${rel} must declare "license": "MIT"`);
  }
  for (const rel of [
    'src-tauri/Cargo.toml',
    'src-tauri/bins/mdopen/Cargo.toml',
    'src-tauri/bins/mdopener-mcp/Cargo.toml',
    'scripts/release-signature-check/Cargo.toml',
  ]) {
    const toml = readFileSync(join(root, rel), 'utf8');
    assert.match(toml, /^\s*license\s*=\s*"MIT"\s*$/m, `${rel} must declare license = "MIT"`);
  }
  const winget = readFileSync(join(root, 'packaging/winget/ashlrai.AshlrMD.locale.en-US.yaml'), 'utf8');
  assert.match(winget, /^License:\s*MIT\s*$/m);
  assert.match(winget, /^LicenseUrl:.*\/LICENSE"?\s*$/m);
  const pkgbuild = readFileSync(join(root, 'packaging/linux/aur/PKGBUILD'), 'utf8');
  assert.match(pkgbuild, /^license=\('MIT'\)\s*$/m);
  assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /\[MIT\]\(\.\/LICENSE\)/);
  assert.match(readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8'), /\[MIT License\]\(\.\/LICENSE\)/);
});

test('no stale job notes or build outputs are tracked in git', () => {
  const listed = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  const forbidden = [
    /(?:^|\/)(?:BRIDGE_NOTES|RESULT|task_plan|notes)\.md$/,
    /(?:^|\/)\.bridge-evidence(?:\/|$)/,
    /(?:^|\/)(?:dist|target|node_modules|coverage|__pycache__|\.release-staging)(?:\/|$)/,
    /(?:^|\/)(?:junit\.xml|vitest-results\.json|\.DS_Store)$/,
    /\.pyc$/,
  ];
  const bad = listed.stdout
    .split('\0')
    .filter((rel) => rel && existsSync(join(root, rel)))
    .filter((rel) => forbidden.some((re) => re.test(rel)));
  assert.deepEqual(bad, [], `Unexpected tracked note or build artifact:\n${bad.join('\n')}`);
});

test('issue and PR templates exist with valid metadata and doc links', () => {
  const prTemplate = readFileSync(join(root, '.github/PULL_REQUEST_TEMPLATE.md'), 'utf8');
  assert.match(prTemplate, /scripts\/ci-local\.sh/);
  assert.match(prTemplate, /CONTRIBUTING\.md#contribute-with-an-agent/);

  const issueConfig = readFileSync(join(root, '.github/ISSUE_TEMPLATE/config.yml'), 'utf8');
  assert.match(issueConfig, /SECURITY\.md#reporting-a-vulnerability/);
  assert.match(issueConfig, /\/discussions\b/);

  for (const rel of [
    '.github/ISSUE_TEMPLATE/bug_report.md',
    '.github/ISSUE_TEMPLATE/feature_request.md',
  ]) {
    const body = readFileSync(join(root, rel), 'utf8');
    assert.match(body, /^---\r?\n[\s\S]*?\r?\n---\r?\n/, `${rel} must start with YAML frontmatter`);
    assert.match(body, /^name:\s+\S/m, `${rel} must set name`);
    assert.match(body, /^about:\s+\S/m, `${rel} must set about`);
    assert.match(body, /^title:\s+\S/m, `${rel} must set title`);
    assert.match(body, /^labels:\s+\S/m, `${rel} must set labels`);
  }
  const bugReport = readFileSync(join(root, '.github/ISSUE_TEMPLATE/bug_report.md'), 'utf8');
  assert.match(bugReport, /mdopener-mcp --version --json/);
  assert.match(bugReport, /mdopener-mcp doctor --json/);
});

test('ci-local.sh covers every blocking fast CI step, runs scrub.pl, and rejects an unknown base ref', () => {
  const script = readFileSync(join(root, 'scripts/ci-local.sh'), 'utf8');
  for (const required of [
    'bun run typecheck',
    'bunx biome check src',
    'scripts/setup.test.mjs',
    'scripts/test-apt-dependency-plan.py',
    'scripts/test-apt-https-sources.py',
    'scripts/test-prefetch-tauri-bundler-tools.py',
    'scripts/ci/apt-budget.test.py',
    'scripts/test-connect-cursor.py',
    'bun run test:unit',
    'scripts/package-scripts.test.mjs',
    'bun run check:doc-links',
    'bun run check:version',
    'bun run check:workflow-bash',
    'bun run check:crypto',
    'bun run test:conflicts',
    '.github/tests/secret-shape/scrub.pl --check --allow-fixtures',
  ]) {
    assert.ok(script.includes(required), `scripts/ci-local.sh must include ${required}`);
  }
  const badRef = spawnSync('bash', ['scripts/ci-local.sh', 'refs/does-not-exist-999999'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.notEqual(badRef.status, 0);
  assert.match(badRef.stderr, /base ref 'refs\/does-not-exist-999999' not found/);
});

test('ci-local.sh names the check that failed and how to re-run it', (t) => {
  // A fake `bun` that fails makes the first JS check fail; a fake `cargo`
  // passes so a Rust lane (selected when the tree touches src-tauri) is quick.
  const bin = tmpDir('ci-local-bin-', t);
  writeFileSync(join(bin, 'bun'), '#!/bin/sh\necho "fake bun: typecheck error" >&2\nexit 1\n');
  writeFileSync(join(bin, 'cargo'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'bun'), 0o755);
  chmodSync(join(bin, 'cargo'), 0o755);
  const run = spawnSync('bash', ['scripts/ci-local.sh', 'HEAD'], {
    cwd: root,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /ci-local: FAIL\. These checks failed/);
  assert.match(run.stderr, /^ {2}bun run typecheck$/m);
  assert.match(run.stderr, /re-run that command on its own .* scripts\/ci-local\.sh HEAD again/);
  assert.doesNotMatch(run.stdout, /ci-local: PASS/);
});

test('PowerShell setup names the rustc floor and does not prompt', () => {
  const read = (name) => spawnSync('cat', [`scripts/${name}`], { cwd: root, encoding: 'utf8' }).stdout;
  const floor = read('rustc-version.ps1');
  assert.match(floor, /1\.90/);
  assert.match(floor, /101/);
  assert.match(floor, /rust-toolchain\.toml/);
  const source = read('setup.ps1');
  assert.equal(/Read-Host/.test(source), false);
  assert.equal(/Invoke-Expression|\| iex\b/.test(source), false);
  assert.match(source, /rustc-version\.ps1/);
  assert.match(source, /--ignore-scripts/);
  assert.match(source, /Join-Path/);
});

test('setup.sh is non-interactive and names macOS and Linux', () => {
  const source = spawnSync('cat', ['scripts/setup.sh'], { cwd: root, encoding: 'utf8' }).stdout;
  assert.equal(/^\s*read\b/m.test(source), false);
  assert.match(source, /Darwin/);
  assert.match(source, /Linux/);
  assert.match(source, /bun install --frozen-lockfile --ignore-scripts/);
  assert.match(source, /discord\.gg\/jBQrSU6XeD/);
});

/** The text of `name() { ... }` in `source`, extracted by brace counting. */
function shellFunction(source, name) {
  const start = source.indexOf(`${name}() {`);
  assert.ok(start >= 0, `${name} is missing`);
  let depth = 0;
  let end = -1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert.ok(end > start);
  return source.slice(start, end);
}

function bashLines(script) {
  return spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', script], {
    cwd: root,
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });
}

test('setup.sh names the install command for the OS when a tool is missing', () => {
  const source = spawnSync('cat', ['scripts/setup.sh'], { cwd: root, encoding: 'utf8' }).stdout;
  const hint = shellFunction(source, 'pkg_hint');
  for (const [os, expected] of [
    ['Darwin', /xcode-select --install|brew install curl/],
    ['Linux', /sudo apt install curl/],
  ]) {
    const out = bashLines(`uname() { printf '%s\\n' '${os}'; }\n${hint}\npkg_hint curl`);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, expected);
  }
});

test('install.sh gives an OS-appropriate hint when git is missing', () => {
  const source = spawnSync('cat', ['scripts/install.sh'], { cwd: root, encoding: 'utf8' }).stdout;
  const block = source.slice(
    source.indexOf('check_cmd()'),
    source.indexOf('# macOS probe'),
  );
  for (const [os, expected, absent] of [
    ['Darwin', /xcode-select --install/, /sudo apt install/],
    ['Linux', /sudo apt install git/, /xcode-select/],
  ]) {
    // Every `command -v` fails, so the first check_cmd (git) reports.
    const result = bashLines(
      `uname() { printf '%s\\n' '${os}'; }
command() { return 1; }
die() { printf '%s\\n' "$*" >&2; exit 7; }
${block}`,
    );
    assert.equal(result.status, 7);
    assert.match(result.stderr, /git is not installed/);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, absent);
  }
});

test('install.sh build failures name the rebuild command', () => {
  const source = spawnSync('cat', ['scripts/install.sh'], { cwd: root, encoding: 'utf8' }).stdout;
  assert.match(source, /mdopener-mcp binary not found.*cargo build --release --manifest-path src-tauri\/Cargo\.toml -p mdopen -p mdopener-mcp/);
  assert.match(source, /mdopen binary not found.*cargo build --release/);
  assert.match(source, /Ashlr MD\.app was not produced.*bun run tauri build/);
});

test('PowerShell setup and install errors name the fix', () => {
  const read = (name) => spawnSync('cat', [`scripts/${name}`], { cwd: root, encoding: 'utf8' }).stdout;
  const setup = read('setup.ps1');
  assert.match(setup, /git is not installed\. Install Git from https:\/\/git-scm\.com\/downloads/);
  assert.match(setup, /rustup-init failed \(exit \$LASTEXITCODE\).*rustup\.rs/);
  assert.match(setup, /Bun installer failed \(exit \$LASTEXITCODE\).*bun\.sh/);
  assert.match(setup, /bun install failed \(exit \$LASTEXITCODE\).*bun install --frozen-lockfile --ignore-scripts/);
  assert.match(setup, /node_modules is missing after bun install\. Run: bun install/);
  assert.match(setup, /cargo metadata failed \(exit \$LASTEXITCODE\).*cargo metadata --manifest-path/);
  const install = read('install.ps1');
  assert.match(install, /no single Windows installer.*github\.com\/\$Repo\/releases\/latest/);
  assert.match(install, /Download URL returned HTTP.*releases page/);
  assert.match(install, /installer exited.*Run it by hand to see why it failed/);
});

test('PowerShell network and installer failures say why and what to run', () => {
  const read = (name) => readFileSync(join(root, 'scripts', name), 'utf8');
  const install = read('install.ps1');
  const setup = read('setup.ps1');
  // Each cause of a failed release lookup has its own next step.
  assert.match(install, /rejected the token in GITHUB_TOKEN \(HTTP 401\).*Remove-Item Env:GITHUB_TOKEN/);
  assert.match(install, /refused the release lookup \(HTTP \$Status\).*hourly limit.*Wait an hour.*\$manual/);
  assert.match(install, /no published release \(HTTP 404\).*Remove-Item Env:ASHLR_GITHUB_REPO/);
  assert.match(install, /Could not reach api\.github\.com.*Test-NetConnection api\.github\.com -Port 443.*\$manual/);
  assert.match(install, /answered the release lookup with HTTP \$Status.*githubstatus\.com.*\$manual/);
  assert.match(install, /\$manual = "download the installer yourself: https:\/\/github\.com\/\$Repo\/releases\/latest"/);
  // "Run the install again" is the documented one-liner, written out.
  assert.match(
    install,
    /AshlrInstallCommand = 'irm https:\/\/raw\.githubusercontent\.com\/ashlrai\/ashlr-md\/main\/scripts\/install\.ps1 \| iex'/,
  );
  assert.match(read('../docs/INSTALL.md'), /^irm https:\/\/raw\.githubusercontent\.com\/ashlrai\/ashlr-md\/main\/scripts\/install\.ps1 \| iex$/m);
  assert.match(install, /Could not download \$\(\$Installer\.Name\).*disk has room.*AshlrInstallCommand.*\$\(\$Installer\.Url\)/);
  assert.match(install, /would not start the installer.*delete \$dest.*AshlrInstallCommand/);
  assert.match(install, /download URL did not answer.*releases page/);
  // msiexec's "installed, restart needed" is a success; "another install is running" has a fix.
  assert.match(install, /\$ExitCode -eq 0 -or \$ExitCode -eq 3010\) \{ return \$null \}/);
  assert.match(install, /Installation complete\. Restart Windows to finish it\./);
  assert.match(install, /Another installation is already running \(installer exit 1618\).*AshlrInstallCommand/);
  assert.match(setup, /Could not download \$What from \$Uri.*install it from \$Site, then run scripts\/setup\.ps1 again/);
  assert.match(setup, /-What 'the rustup installer' -Site 'https:\/\/rustup\.rs'/);
  assert.match(setup, /-What 'the Bun installer' -Site 'https:\/\/bun\.sh'/);
  // No web request is left to fail with PowerShell's raw exception: each one
  // opens a try block whose catch names the fix (or, for the HEAD probe, falls
  // back to a ranged GET).
  for (const [name, source] of [['install.ps1', install], ['setup.ps1', setup]]) {
    const lines = source.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#'));
    lines.forEach((line, i) => {
      if (!/^\s*(\$\w+ = )?Invoke-(WebRequest|RestMethod)\b/.test(line)) return;
      assert.match(lines[i - 1], /^\s*try \{$/, `${name}: ${line.trim()}`);
    });
    const count = (ch) => source.split(ch).length - 1;
    assert.equal(count('{'), count('}'), `${name}: braces balance`);
    assert.equal(count('('), count(')'), `${name}: parentheses balance`);
  }
});

test('rustc 1.85.1 without rustup is refused before cargo', () => {
  const dir = tmpDir('ashlr-rustc-');
  const bin = join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'rustc'), '#!/bin/sh\necho "rustc 1.85.1 (fake)"\n');
  writeFileSync(join(bin, 'cargo'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  chmodSync(join(bin, 'rustc'), 0o755);
  const result = bash(
    `
    set -euo pipefail
    source scripts/rustc-version.sh
    die() { printf '%s\\n' "$*" >&2; exit 1; }
    info() { printf '%s\\n' "$*"; }
    require_rustc "$PWD"
    `,
    { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /1\.85\.1/);
  assert.match(result.stderr, /1\.90/);
  assert.match(result.stderr, /1\.99\.1/);
  assert.match(result.stderr, /101/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /cargo build/);
});

for (const missing of ['cargo', 'cargo-clippy', 'rustfmt', '']) {
  test(missing ? `rustup installs the pin when ${missing} is missing` : 'rustup reuses a complete pin', () => {
    const dir = tmpDir('ashlr-rustup-');
    const bin = join(dir, 'bin');
    const log = join(dir, 'rustup.log');
    spawnSync('mkdir', ['-p', bin]);
    writeFileSync(
      join(bin, 'rustc'),
      '#!/bin/sh\nif [ "$RUSTUP_TOOLCHAIN" = "1.99.1" ]; then echo "rustc 1.99.1 (fake)"; else echo "rustc 1.85.1 (fake)"; fi\n',
    );
    writeFileSync(
      join(bin, 'rustup'),
      `#!/bin/sh
      printf '%s\\n' "$*" >> "$RUSTUP_TEST_LOG"
      if [ "$1" = which ]; then
        [ "$3" = 1.99.1 ] && [ "$4" != "$RUSTUP_TEST_MISSING" ]
      else
        [ -n "$RUSTUP_TEST_MISSING" ] && [ "$1" = toolchain ] && [ "$2" = install ]
      fi
      `,
    );
    writeFileSync(join(bin, 'cargo'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    chmodSync(join(bin, 'rustc'), 0o755);
    chmodSync(join(bin, 'rustup'), 0o755);
    const result = bash(
      `
      set -euo pipefail
      source scripts/rustc-version.sh
      die() { printf '%s\\n' "$*" >&2; exit 1; }
      info() { printf '%s\\n' "$*"; }
      require_rustc "$PWD"
      `,
      { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, RUSTUP_TEST_LOG: log, RUSTUP_TEST_MISSING: missing },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /rustc 1\.99\.1 meets the requirement \(1\.99\.1\)/);
    const calls = spawnSync('cat', [log], { encoding: 'utf8' }).stdout;
    assert.equal(calls.includes('toolchain install 1.99.1 --profile minimal --component clippy,rustfmt'), Boolean(missing));
  });
}

test('a compiler at the crate floor is accepted when rustup is absent', () => {
  const dir = tmpDir('ashlr-floor-');
  const bin = join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'rustc'), '#!/bin/sh\necho "rustc 1.90.0 (fake)"\n');
  writeFileSync(join(bin, 'cargo'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  chmodSync(join(bin, 'rustc'), 0o755);
  const result = bash(
    `
    set -euo pipefail
    source scripts/rustc-version.sh
    die() { printf '%s\\n' "$*" >&2; exit 1; }
    info() { printf '%s\\n' "$*"; }
    require_rustc "$PWD"
    `,
    { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /meets the requirement \(1\.90\)/);
});

test('setup.sh and install.ps1 smoke and validation errors include actionable commands', () => {
  const setupSh = readFileSync(join(root, 'scripts/setup.sh'), 'utf8');
  assert.match(setupSh, /smoke: rustc.*rustup toolchain install/);
  assert.match(setupSh, /smoke: node_modules is missing.*bun install --frozen-lockfile --ignore-scripts/);

  const installPs1 = readFileSync(join(root, 'scripts/install.ps1'), 'utf8');
  assert.match(installPs1, /ASHLR_GITHUB_REPO.*Remove-Item Env:ASHLR_GITHUB_REPO/);
  assert.match(installPs1, /Refusing a non-HTTPS download URL.*releases\/latest/);
});

// Runs install.sh's "Symlink mdopen and mdopener-mcp" step (step 6) alone, with
// the logging helpers stubbed, against a scratch HOME.
function runLinkStep({ home, cliBinDir, mdopenName = 'mdopen', mcpName = 'mdopener-mcp' }) {
  const source = readFileSync(join(root, 'scripts/install.sh'), 'utf8');
  const step = source.slice(source.indexOf('install_cli_to() {'), source.indexOf('# ── 7.'));
  const targets = join(home, 'built');
  mkdirSync(targets, { recursive: true });
  for (const name of [mdopenName, mcpName]) writeFileSync(join(targets, name), '');
  const result = spawnSync(
    '/bin/bash',
    [
      '--noprofile',
      '--norc',
      '-c',
      `set -euo pipefail
success() { printf 'OK %s\\n' "$*"; }
warn() { printf 'WARN %s\\n' "$*"; }
MDOPEN_BIN="${targets}/${mdopenName}"
MCP_BIN="${targets}/${mcpName}"
CLI_BIN_DIR="${cliBinDir}"
${step}`,
    ],
    { env: { PATH: '/usr/bin:/bin', HOME: home }, encoding: 'utf8' },
  );
  return { ...result, targets };
}

test('install.sh links mdopen and mdopener-mcp into the CLI directory', (t) => {
  const home = tmpDir('ashlr-link-', t);
  const cliBinDir = join(home, 'bin');
  const r = runLinkStep({ home, cliBinDir });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readlinkSync(join(cliBinDir, 'mdopen')), join(r.targets, 'mdopen'));
  assert.equal(readlinkSync(join(cliBinDir, 'mdopener-mcp')), join(r.targets, 'mdopener-mcp'));
  assert.doesNotMatch(r.stdout, /WARN/);
});

test('install.sh falls back to ~/.local/bin when the CLI directory is not writable', (t) => {
  const home = tmpDir('ashlr-link-', t);
  const locked = join(home, 'locked');
  mkdirSync(locked);
  chmodSync(locked, 0o555);
  if (process.getuid?.() === 0) return t.skip('root ignores directory modes');
  const r = runLinkStep({ home, cliBinDir: locked });
  assert.equal(r.status, 0, r.stderr);
  const fallback = join(home, '.local', 'bin');
  assert.equal(readlinkSync(join(fallback, 'mdopen')), join(r.targets, 'mdopen'));
  assert.equal(readlinkSync(join(fallback, 'mdopener-mcp')), join(r.targets, 'mdopener-mcp'));
  assert.deepEqual(readdirSync(locked), []);
  assert.match(r.stdout, /WARN .*not writable/);
  assert.match(r.stdout, /WARN Add .*\.local\/bin to your PATH/);
});

test('install.sh finishes with manual copy commands when no directory takes the links', (t) => {
  const home = tmpDir('ashlr-link-', t);
  // A file where ~/.local must be makes the fallback fail too.
  writeFileSync(join(home, '.local'), '');
  const blocked = join(home, 'blocked');
  writeFileSync(blocked, '');
  const r = runLinkStep({ home, cliBinDir: blocked });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Could not install mdopen or mdopener-mcp/);
  assert.match(r.stdout, /sudo cp .*mdopen \/usr\/local\/bin\/mdopen/);
  assert.match(r.stdout, /sudo cp .*mdopener-mcp \/usr\/local\/bin\/mdopener-mcp/);
});

test('install.sh also links the extensionless names for Windows .exe builds', (t) => {
  const home = tmpDir('ashlr-link-', t);
  const cliBinDir = join(home, 'bin');
  const r = runLinkStep({ home, cliBinDir, mdopenName: 'mdopen.exe', mcpName: 'mdopener-mcp.exe' });
  assert.equal(r.status, 0, r.stderr);
  for (const name of ['mdopen', 'mdopener-mcp']) {
    assert.equal(readlinkSync(join(cliBinDir, `${name}.exe`)), join(r.targets, `${name}.exe`));
    assert.equal(readlinkSync(join(cliBinDir, name)), join(r.targets, `${name}.exe`));
  }
});

// build-sidecars.sh run from a scratch checkout: `cargo` and `uname` are stubs
// and each Swift sidecar's build.sh succeeds or fails as asked.
function runBuildSidecars(t, { os, cargo = true, cargoOk = true, afmOk = true, setdefaultOk = true }) {
  const dir = tmpDir('ashlr-sidecars-', t);
  const bin = join(dir, 'bin');
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(bin);
  writeFileSync(
    join(dir, 'scripts/build-sidecars.sh'),
    readFileSync(join(root, 'scripts/build-sidecars.sh')),
  );
  for (const [name, ok] of [['mdopener-afm', afmOk], ['mdopener-setdefault', setdefaultOk]]) {
    mkdirSync(join(dir, 'src-tauri/bins', name), { recursive: true });
    writeFileSync(join(dir, 'src-tauri/bins', name, 'build.sh'), `echo "ran ${name}"\nexit ${ok ? 0 : 1}\n`);
  }
  if (cargo) writeFileSync(join(bin, 'cargo'), `#!/bin/sh\necho "cargo $*"\nexit ${cargoOk ? 0 : 1}\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'dirname'), '#!/bin/sh\necho "${1%/*}"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'uname'), `#!/bin/sh\necho ${os}\n`, { mode: 0o755 });
  return spawnSync('/bin/bash', ['--noprofile', '--norc', join(dir, 'scripts/build-sidecars.sh')], {
    // Without the stub there must be no cargo at all, so PATH is the stubs alone.
    env: { PATH: cargo ? `${bin}:/usr/bin:/bin` : bin },
    encoding: 'utf8',
  });
}

test('build-sidecars.sh builds both Rust sidecars and, on macOS, both Swift ones', (t) => {
  const r = runBuildSidecars(t, { os: 'Darwin' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cargo build --release --manifest-path .*Cargo\.toml -p mdopen -p mdopener-mcp/);
  assert.match(r.stdout, /mdopener-afm built/);
  assert.match(r.stdout, /mdopener-setdefault built/);
});

test('build-sidecars.sh keeps going when the macOS 26 Swift sidecar cannot build', (t) => {
  const r = runBuildSidecars(t, { os: 'Darwin', afmOk: false });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /mdopener-afm did NOT build/);
  assert.match(r.stdout, /ran mdopener-setdefault/);
  assert.match(r.stdout, /mdopener-setdefault built/);
});

test('build-sidecars.sh reports a setdefault failure but still succeeds', (t) => {
  const r = runBuildSidecars(t, { os: 'Darwin', setdefaultOk: false });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /mdopener-afm built/);
  assert.match(r.stdout, /mdopener-setdefault did NOT build/);
});

test('build-sidecars.sh skips Swift off macOS', (t) => {
  const r = runBuildSidecars(t, { os: 'Linux' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /ran mdopener-/);
  assert.match(r.stdout, /skipping Swift sidecars/);
});

test('build-sidecars.sh fails when a Rust sidecar does not build', (t) => {
  const r = runBuildSidecars(t, { os: 'Darwin', cargoOk: false });
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /ran mdopener-/);
  assert.match(r.stderr, /the Rust sidecars did not build/);
  assert.match(r.stderr, /Fix the cargo error above, then run: bash scripts\/build-sidecars\.sh/);
});

test('build-sidecars.sh says how to install cargo when it is missing', (t) => {
  const r = runBuildSidecars(t, { os: 'Darwin', cargo: false });
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /command not found/);
  assert.match(r.stderr, /cargo is not on PATH/);
  assert.match(r.stderr, /Install the pinned toolchain with: bash scripts\/setup\.sh/);
  assert.doesNotMatch(r.stdout, /Building Rust sidecars|ran mdopener-/);
});
