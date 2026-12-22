import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT, tmpDir } from './test-kit.mjs';

const root = REPO_ROOT;
const source = readFileSync(join(root, 'scripts/install.sh'), 'utf8');

function probeFunction() {
  const start = source.indexOf('probe_macos() {');
  assert.ok(start >= 0, 'probe_macos is missing');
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

function runProbe(machine, cltOk) {
  const dir = tmpDir('ashlr-probe-');
  writeFileSync(join(dir, 'uname'), `#!/bin/sh\nprintf '%s\\n' '${machine}'\n`);
  writeFileSync(
    join(dir, 'xcode-select'),
    cltOk
      ? "#!/bin/sh\nif [ \"$1\" = -p ]; then printf '%s\\n' /Library/Developer/CommandLineTools; exit 0; fi\nexit 1\n"
      : '#!/bin/sh\nexit 1\n',
  );
  chmodSync(join(dir, 'uname'), 0o755);
  chmodSync(join(dir, 'xcode-select'), 0o755);
  const script = `
set -euo pipefail
info() { printf 'INFO %s\\n' "$*"; }
die() { printf 'DIE %s\\n' "$*" >&2; exit 7; }
${probeFunction()}
probe_macos
`;
  return execFileSync('/bin/bash', ['--noprofile', '--norc', '-c', script], {
    env: { PATH: `${dir}:/usr/bin:/bin` },
    encoding: 'utf8',
  });
}

test('Apple Silicon with Command Line Tools is accepted', () => {
  const out = runProbe('arm64', true);
  assert.match(out, /Apple Silicon \(arm64\)/);
  assert.match(out, /Xcode Command Line Tools: \/Library\/Developer\/CommandLineTools/);
});

test('Intel with Command Line Tools is accepted', () => {
  const out = runProbe('x86_64', true);
  assert.match(out, /Intel \(x86_64\)/);
});

test('a missing Command Line Tools install stops with xcode-select --install', () => {
  assert.throws(() => runProbe('arm64', false), (error) => {
    assert.equal(error.status, 7);
    assert.match(error.stderr, /xcode-select --install/);
    return true;
  });
});

test('an unknown Mac CPU stops before the build', () => {
  assert.throws(() => runProbe('ppc64', true), (error) => {
    assert.equal(error.status, 7);
    assert.match(error.stderr, /Unrecognized Mac CPU: ppc64/);
    // It names the next step, not only the builds that exist.
    assert.match(error.stderr, /native Terminal/);
    assert.match(error.stderr, /run: bash scripts\/install\.sh/);
    return true;
  });
});

test('a macOS older than 10.15 is told how to update, then the command to rerun', () => {
  const line = source.split('\n').find((l) => l.includes('Catalina or later'));
  assert.ok(line, 'the macOS version check is missing');
  assert.match(line, /you have \$SW_VER/);
  assert.match(line, /Software Update/);
  assert.match(line, /then run: bash scripts\/install\.sh/);
});

test('the probe runs only on Darwin', () => {
  const call = source.indexOf('\n  probe_macos\n');
  const darwin = source.indexOf('if [[ "$(uname)" == "Darwin" ]]; then');
  const next = source.indexOf('\nfi\n', darwin);
  assert.ok(call > darwin && call < next);
});

// ── The whole script, end to end ─────────────────────────────────────────────
// install.sh runs in a temporary checkout holding only what it reads, with
// stand-ins for the tools it calls: `cargo` writes empty binaries, and
// `claude` keeps a one-entry registry in a file and answers `mcp add`, `get`
// and `remove` as Claude Code does (`add` of a registered name fails with
// "already exists"). Nothing outside the temporary directory is touched.

const CLAUDE_STUB = `#!/bin/sh
reg="$HOME/claude-registry"
echo "$*" >> "$HOME/claude.log"
case "$1 $2" in
  "mcp add")
    if [ -n "$CLAUDE_ADD_FAILS" ]; then echo "$CLAUDE_ADD_FAILS" >&2; exit 2; fi
    if [ -f "$reg" ]; then echo "MCP server ashlr-md already exists in user config" >&2; exit 1; fi
    for last; do :; done
    printf '%s\\n' "$last" > "$reg"
    echo "Added stdio MCP server ashlr-md with command: $last to user config" ;;
  "mcp get")
    [ -f "$reg" ] || { echo 'No MCP server named "ashlr-md".' >&2; exit 1; }
    printf 'ashlr-md:\\n  Scope: User config\\n  Type: stdio\\n  Command: %s\\n' "$(cat "$reg")" ;;
  "mcp remove") rm -f "$reg" ;;
esac
`;

/**
 * A temporary checkout and HOME. `run(opts)` runs install.sh there with
 * SKIP_APP_BUILD=1 on a stand-in Linux, `CLI_BIN_DIR` set to `binDir`
 * (default: a fresh writable directory) and `extraPath` prepended to PATH.
 */
function installFixture(t, { claude = true, exe = false } = {}) {
  const dir = tmpDir('ashlr-install-');
  // Folders made read-only get their write bit back before the cleanup.
  const readOnly = [];
  t.after(() => {
    for (const d of readOnly) chmodSync(d, 0o755);
    rmSync(dir, { recursive: true, force: true });
  });
  const lock = (d) => {
    chmodSync(d, 0o555);
    readOnly.push(d);
  };
  const co = join(dir, 'checkout');
  const stub = join(dir, 'stub');
  const home = join(dir, 'home');
  for (const d of [join(co, 'scripts'), join(co, 'src-tauri'), stub, home]) {
    mkdirSync(d, { recursive: true });
  }
  for (const f of ['scripts/install.sh', 'scripts/rustc-version.sh', 'rust-toolchain.toml']) {
    copyFileSync(join(root, f), join(co, f));
  }
  writeFileSync(join(co, 'src-tauri/Cargo.toml'), '');
  const stubs = {
    uname: '#!/bin/sh\necho Linux\n',
    rustc: '#!/bin/sh\necho "rustc 1.99.1 (58cf8f9c3 2026-10-13)"\n',
    // cargo on Windows (Git Bash) writes mdopen.exe and mdopener-mcp.exe.
    cargo: `#!/bin/sh\nmkdir -p src-tauri/target/release\n: > src-tauri/target/release/mdopen${exe ? '.exe' : ''}\n: > src-tauri/target/release/mdopener-mcp${exe ? '.exe' : ''}\n`,
    git: '#!/bin/sh\nexit 0\n',
    curl: '#!/bin/sh\nexit 0\n',
    ...(claude ? { claude: CLAUDE_STUB } : {}),
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(stub, name), body);
    chmodSync(join(stub, name), 0o755);
  }
  // The path install.sh prints: its checkout as `pwd` spells it.
  const mcp = join(co, `src-tauri/target/release/mdopener-mcp${exe ? '.exe' : ''}`);
  const run = ({ binDir, extraPath = [], env = {} } = {}) => {
    const cli = binDir ?? mkdtempSync(join(dir, 'bin-'));
    const r = spawnSync('/bin/bash', ['--noprofile', '--norc', join(co, 'scripts/install.sh')], {
      cwd: dir,
      env: {
        HOME: home,
        PATH: [...extraPath, stub, '/usr/bin', '/bin'].join(':'),
        CLI_BIN_DIR: cli,
        SKIP_APP_BUILD: '1',
        ...env,
      },
      encoding: 'utf8',
    });
    // Colour codes off, so the assertions read the words.
    const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
    return { status: r.status, out: plain(r.stdout), err: plain(r.stderr), cli };
  };
  const registered = () => {
    const reg = join(home, 'claude-registry');
    return existsSync(reg) ? readFileSync(reg, 'utf8').trim() : null;
  };
  return { dir, home, mcp, run, registered, lock };
}

test('install.sh links both tools, registers the MCP server and finishes', (t) => {
  const f = installFixture(t);
  const r = f.run({ extraPath: [] });
  assert.equal(r.status, 0, r.err);
  for (const tool of ['mdopen', 'mdopener-mcp']) {
    assert.equal(
      realpathSync(join(r.cli, tool)),
      join(realpathSync(join(f.dir, 'checkout')), `src-tauri/target/release/${tool}`),
    );
  }
  assert.equal(f.registered(), f.mcp);
  assert.match(r.out, /MCP server registered/);
  assert.match(r.out, /Installation complete/);
});

test('a link folder already on PATH gets no PATH advice; one off PATH names the rc file', (t) => {
  const f = installFixture(t);
  const bin = mkdtempSync(join(f.dir, 'on-path-'));
  const quiet = f.run({ binDir: bin, extraPath: [bin] });
  assert.equal(quiet.status, 0, quiet.err);
  assert.doesNotMatch(quiet.err, /PATH/);

  const off = f.run();
  assert.equal(off.status, 0, off.err);
  // Linux starts bash, so the advice is for ~/.bashrc, not macOS's ~/.zshrc.
  assert.ok(
    off.err.includes(`${off.cli} is not on your PATH yet`) &&
      off.err.includes(`echo 'export PATH="${off.cli}:$PATH"' >> ~/.bashrc`),
    off.err,
  );
});

// Root writes to a read-only folder, so this one runs as a normal user only.
const asRoot = process.getuid?.() === 0;

test('an unwritable link folder falls back to ~/.local/bin', { skip: asRoot && 'root ignores folder modes' }, (t) => {
  const f = installFixture(t);
  const ro = mkdtempSync(join(f.dir, 'ro-'));
  f.lock(ro);
  const local = join(f.home, '.local/bin');

  const off = f.run({ binDir: ro });
  assert.equal(off.status, 0, off.err);
  assert.ok(existsSync(join(local, 'mdopen')) && existsSync(join(local, 'mdopener-mcp')));
  assert.deepEqual(readdirSync(ro), []);
  assert.match(off.err, /is not writable — trying .*\.local\/bin/);
  assert.match(off.err, /\.local\/bin is not on your PATH yet/);

  // Already on PATH (a stock Ubuntu profile adds it): no advice.
  const on = f.run({ binDir: ro, extraPath: [local] });
  assert.doesNotMatch(on.err, /not on your PATH/);
});

test('when no folder can take the links, the manual commands are quoted', (t) => {
  const f = installFixture(t);
  // Files where both folders must be stop the links, for root too.
  const blocked = join(f.dir, 'blocked');
  writeFileSync(blocked, '');
  writeFileSync(join(f.home, '.local'), '');
  const r = f.run({ binDir: blocked });
  assert.equal(r.status, 0, r.err);
  assert.match(r.err, /Could not install mdopen or mdopener-mcp/);
  for (const tool of ['mdopen', 'mdopener-mcp']) {
    const built = join(f.dir, 'checkout/src-tauri/target/release', tool);
    assert.ok(r.err.includes(`sudo ln -sf "${built}" /usr/local/bin/${tool}`), r.err);
  }
});

test('a Windows (.exe) build is linked under both names and registered as built', (t) => {
  const f = installFixture(t, { exe: true });
  const r = f.run();
  assert.equal(r.status, 0, r.err);
  const built = join(realpathSync(join(f.dir, 'checkout')), 'src-tauri/target/release');
  for (const name of ['mdopen', 'mdopener-mcp']) {
    assert.equal(readlinkSync(join(r.cli, `${name}.exe`)), join(f.dir, 'checkout/src-tauri/target/release', `${name}.exe`));
    assert.equal(realpathSync(join(r.cli, name)), join(built, `${name}.exe`));
  }
  assert.equal(f.registered(), f.mcp);
});

test('a second run keeps the registration of this binary instead of failing', (t) => {
  const f = installFixture(t);
  assert.equal(f.run().status, 0);
  const again = f.run();
  assert.equal(again.status, 0, again.err);
  assert.match(again.out, new RegExp(`already registered, running ${f.mcp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.doesNotMatch(again.err, /Registration failed/);
  assert.equal(f.registered(), f.mcp);
});

test('a registration whose program is gone is replaced; one that runs another program is kept', (t) => {
  const f = installFixture(t);
  const reg = join(f.home, 'claude-registry');

  writeFileSync(reg, '/Applications/Old Ashlr MD.app/Contents/Resources/mdopener-mcp\n');
  const moved = f.run();
  assert.equal(moved.status, 0, moved.err);
  assert.match(moved.out, /re-registered: it ran \/Applications\/Old Ashlr MD\.app.*no longer exists/);
  assert.equal(f.registered(), f.mcp);

  const other = join(f.dir, 'other-mcp');
  writeFileSync(other, '');
  writeFileSync(reg, `${other}\n`);
  const kept = f.run();
  assert.equal(kept.status, 0, kept.err);
  assert.match(kept.err, /already registered with Claude Code, running .*other-mcp\. It was left as it is/);
  assert.ok(kept.err.includes('claude mcp remove --scope user ashlr-md && claude mcp add'), kept.err);
  assert.equal(f.registered(), other);
});

test('a failed registration shows Claude Code\'s reason and the command to retry', (t) => {
  const f = installFixture(t);
  const r = f.run({ env: { CLAUDE_ADD_FAILS: 'not logged in' } });
  assert.equal(r.status, 0, r.err);
  assert.match(r.err, /not logged in/);
  assert.match(r.err, /Registration failed \(exit 2\)\. Run manually:/);
  assert.ok(r.err.includes(`claude mcp add --scope user ashlr-md "${f.mcp}"`), r.err);
});

test('without Claude Code the script prints the command to register later', (t) => {
  const f = installFixture(t, { claude: false });
  const r = f.run();
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /Claude Code CLI not found/);
  assert.ok(r.out.includes(`claude mcp add --scope user ashlr-md "${f.mcp}"`), r.out);
});

test('run outside a checkout (curl | bash), it clones into ~/ashlr-md, and a rerun pulls', (t) => {
  const f = installFixture(t);
  // The script alone, as `bash <(curl …/install.sh)` runs it: no checkout
  // around it. The `git` stand-in "clones" the fixture checkout.
  const alone = mkdtempSync(join(f.dir, 'curl-'));
  copyFileSync(join(f.dir, 'checkout/scripts/install.sh'), join(alone, 'install.sh'));
  const stub = join(f.dir, 'stub');
  writeFileSync(
    join(stub, 'git'),
    `#!/bin/sh\necho "$*" >> "$HOME/git.log"\nif [ "$1" = clone ]; then cp -R "${join(f.dir, 'checkout')}" "$3" && mkdir "$3/.git"; fi\n`,
  );
  const run = () => {
    const r = spawnSync('/bin/bash', ['--noprofile', '--norc', join(alone, 'install.sh')], {
      cwd: f.dir,
      env: {
        HOME: f.home,
        PATH: `${stub}:/usr/bin:/bin`,
        CLI_BIN_DIR: mkdtempSync(join(f.dir, 'bin-')),
        SKIP_APP_BUILD: '1',
      },
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const clone = join(f.home, 'ashlr-md');

  assert.match(run(), /Cloning https:\/\/github\.com\/ashlrai\/ashlr-md\.git/);
  assert.ok(existsSync(join(clone, 'src-tauri/target/release/mdopener-mcp')));
  assert.equal(f.registered(), join(clone, 'src-tauri/target/release/mdopener-mcp'));

  assert.match(run(), /Updating existing clone/);
  assert.deepEqual(readFileSync(join(f.home, 'git.log'), 'utf8').trim().split('\n'), [
    `clone https://github.com/ashlrai/ashlr-md.git ${clone}`,
    `-C ${clone} pull --ff-only`,
  ]);
});
