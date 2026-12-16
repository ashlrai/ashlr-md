import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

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

test('rustc 1.85.1 without rustup is refused before cargo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ashlr-rustc-'));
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
    const dir = mkdtempSync(join(tmpdir(), 'ashlr-rustup-'));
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
  const dir = mkdtempSync(join(tmpdir(), 'ashlr-floor-'));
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
