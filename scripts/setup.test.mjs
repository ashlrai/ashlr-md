import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

test('LICENSE and all JS and Rust manifests declare MIT consistently', () => {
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
