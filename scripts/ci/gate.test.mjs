import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const rustToolchain = readFileSync(new URL('../../rust-toolchain.toml', import.meta.url), 'utf8');
const pinnedRust = rustToolchain.match(/^\s*channel\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(pinnedRust, 'missing channel in rust-toolchain.toml');

// Deliberately fail if the workflow layout changes: exercise its real script,
// not a second implementation of the gate policy or a copied shell fixture.
function job(name) {
  const match = workflow.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z-]*:|$(?![\\s\\S]))`, 'm'));
  assert.ok(match, `missing job ${name}`);
  return match[1];
}
const gate = job('gate');
const run = gate.match(/^        run: \|\n((?:          .*\n|\n)+)/m);
assert.ok(run, 'missing literal gate run block');
const script = run[1].split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n');
const keys = ['fast', 'secret-scan', 'linux-full', 'linux-rust', 'macos-full', 'secret-shape'];
const fullJobs = ['linux-full', 'linux-rust', 'macos-full'];
function needs(event) {
  return Object.fromEntries(keys.map(key => [key, {result: ['pull_request', 'merge_group'].includes(event) && fullJobs.includes(key) ? 'skipped' : 'success'}]));
}
function execute(event, values, ref = 'refs/heads/main') {
  return new Promise((resolve, reject) => {
    execFile(
      'bash',
      ['-c', script],
      {
        env: {...process.env, EVENT: event, REF: ref, NEEDS: JSON.stringify(values)},
        encoding: 'utf8',
        timeout: 5000,
      },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') return reject(error);
        resolve({status: error ? error.code : 0, stdout, stderr});
      },
    );
  });
}
async function expectGate(event, values, passes) {
  const result = await execute(event, values);
  assert.equal(result.status === 0, passes, `${event}: ${JSON.stringify(values)}\n${result.stdout}\n${result.stderr}`);
}
async function mapLimit(items, limit, fn) {
  let index = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (index < items.length) {
      const current = index++;
      await fn(items[current]);
    }
  }));
}

test('full job predicates select main push/daily/manual, never PR or queue', () => {
  assert.equal(gate.match(/^    if: (.+)$/m)?.[1], 'always()');
  const dependencies = gate.match(/^    needs: \[(.+)\]$/m)?.[1];
  assert.ok(dependencies, 'gate needs must remain an explicit dependency list');
  assert.deepEqual(dependencies.split(',').map(key => key.trim()).sort(), [...keys].sort());
  for (const name of fullJobs) {
    const condition = job(name).match(/^    if: (.+)$/m)?.[1];
    assert.ok(condition);
    // Parse only the supported OR-of-AND equality grammar, not arbitrary
    // GitHub expressions; reject future syntax rather than mis-evaluate it.
    const alternatives = condition.split(' || ').map(term =>
      term.replace(/^\((.*)\)$/, '$1').split(' && ').map(equality => {
        const match = equality.match(/^github\.(event_name|ref) == '([^']+)'$/);
        assert.ok(match, `unsupported predicate: ${equality}`);
        return [match[1], match[2]];
      }));
    const selected = (event_name, ref) => alternatives.some(terms =>
      terms.every(([key, value]) => ({event_name, ref})[key] === value));
    for (const event of ['push', 'pull_request', 'merge_group', 'schedule', 'workflow_dispatch']) {
      for (const ref of ['refs/heads/main', 'refs/heads/topic', 'refs/tags/v0.5.0', '']) {
        assert.equal(selected(event, ref),
          ['schedule', 'workflow_dispatch'].includes(event) || (event === 'push' && ref === 'refs/heads/main'),
          `${name}: ${event} ${ref}`);
      }
    }
  }
  assert.match(job('fast'), /run: node --test scripts\/ci\/gate\.test\.mjs[\s\S]*scripts\/package-scripts\.test\.mjs/);
  assert.match(job('fast'), /^      - name: Unit tests\n        run: bun run test:unit$/m);
  assert.doesNotMatch(job('fast'), /^    if:/m);
  const scripts = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).scripts;
  assert.match(scripts['test:unit'], /^vitest run --project unit /);
  assert.match(scripts['test:unit'], /\bsrc\/noDashes\.test\.ts\b/);
});

test('required fast job checks documentation links before merge', () => {
  assert.match(job('fast'), /- name: Check documentation links\n        run: bun run check:doc-links\n/);
  assert.doesNotMatch(job('fast').match(/- name: Check documentation links\n([\s\S]*?)(?=\n      - name:|\n  [a-z][a-z-]*:)/)?.[1] ?? '', /continue-on-error|\n        if:/);
});

for (const event of ['push', 'merge_group', 'schedule', 'workflow_dispatch', 'pull_request']) {
  test(`${event}: actual gate accepts intended successes/skips and rejects every required failure`, {concurrency: true}, async () => {
    const cases = [[needs(event), true]];
    for (const key of keys) {
      for (const state of ['failure', 'cancelled', 'skipped', '']) {
        const values = needs(event);
        values[key].result = state;
        cases.push([values, ['pull_request', 'merge_group'].includes(event) && fullJobs.includes(key) && state === 'skipped']);
      }
      const missing = needs(event);
      delete missing[key];
      cases.push([missing, false]);
      const missingResult = needs(event);
      missingResult[key] = {};
      cases.push([missingResult, false]);
    }
    cases.push([{...needs(event), unexpected: {result: 'success'}}, false]);
    await mapLimit(cases, 8, ([values, passes]) => expectGate(event, values, passes));
  });
}

test('Codecov remains schedule/manual only with no merge-queue OIDC expansion', () => {
  assert.equal(job('codecov').match(/^    if: (.+)$/m)?.[1], "${{ !cancelled() && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') }}");
  for (const name of fullJobs) assert.doesNotMatch(job(name), /id-token:/);
});

test('post-merge full suite splits JS and Rust cleanly without duplicated checks', () => {
  const linux = job('linux-full');
  const rust = job('linux-rust');
  const macos = job('macos-full');
  assert.match(linux, /vitest run --project unit --coverage --coverage\.reporter=lcov/);
  assert.match(linux, /if \[ ! -s "\$f" \]; then/);
  assert.doesNotMatch(linux, /bun run typecheck|biome check/);
  const upload = linux.match(/- name: Keep coverage reports for the Codecov job\n        if: (.+)/)?.[1];
  assert.equal(upload, "${{ !cancelled() && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && (steps.unit.outcome == 'success' || steps.unit.outcome == 'failure') }}");
  assert.match(rust, /vitest run --project cli/);
  assert.match(rust, /Swatinem\/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0/);
  assert.match(rust, /scripts\/release-signature-check/);
  assert.ok(rust.indexOf('Swatinem/rust-cache') < rust.indexOf('cargo test'), 'rust-cache must restore before any cargo command');
  for (const body of [rust, macos]) {
    assert.doesNotMatch(body, /cargo check --workspace/);
    assert.match(body, /cargo clippy --workspace --manifest-path src-tauri\/Cargo\.toml --all-targets -- -D warnings/);
  }
});

// The push predicate is safe only with a main-only trigger: no branches/tags
// outside main may start a second expensive full suite.
test('push trigger is restricted to main and PR/queue triggers remain', () => {
  const triggers = workflow.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1];
  assert.ok(triggers);
  const push = triggers.match(/^  push:\n((?:    .*\n)+)/m)?.[1];
  assert.equal(push, '    branches: [main]\n');
  assert.match(triggers, /^  merge_group:\s*$/m);
  assert.match(triggers, /^  pull_request:\n    types: \[opened, synchronize, reopened\]/m);
});

test('fork pull requests restore caches and never save them', () => {
  const fast = job('fast');
  assert.match(fast, /no-cache: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name != github\.repository \}\}/);
  assert.match(fast, /uses: actions\/cache\/restore@0057852bfaa89a56745cba8c7296529d2fc39830/);
  assert.doesNotMatch(fast, /uses: actions\/cache@0057852bfaa89a56745cba8c7296529d2fc39830/);
  const save = fast.match(/- name: Save Bun install cache\n        if: (.+)\n        continue-on-error: true\n        uses: actions\/cache\/save@0057852bfaa89a56745cba8c7296529d2fc39830/);
  assert.ok(save, 'save step must stay continue-on-error and pinned');
  assert.equal(save[1], "steps.bun-cache.outputs.cache-hit != 'true' && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository)");
  const saveTsc = fast.match(/- name: Save TypeScript incremental cache\n        if: (.+)\n        continue-on-error: true\n        uses: actions\/cache\/save@0057852bfaa89a56745cba8c7296529d2fc39830/);
  assert.ok(saveTsc, 'tsc cache save step must stay continue-on-error and pinned');
  assert.equal(saveTsc[1], "steps.tsc-cache.outputs.cache-hit != 'true' && github.event_name == 'push' && github.ref == 'refs/heads/main'");
  assert.ok(fast.indexOf('bun install --frozen-lockfile') < fast.indexOf('Restore TypeScript incremental cache'));
  const triggers = workflow.match(/^on:\n([\s\S]*?)(?=^\S)/m)?.[1];
  assert.ok(triggers);
  assert.doesNotMatch(triggers, /paths(-ignore)?:/);
  assert.equal(job('gate').match(/^    name: (.+)$/m)?.[1], 'Check (Linux)');
  assert.doesNotMatch(job('secret-scan'), /^    if:/m);
  assert.doesNotMatch(job('secret-shape'), /^    if:/m);
  assert.match(fast, /bun run check:crypto/);
});

test('Rust toolchain pins match rust-toolchain.toml and install smokes cache by toolchain with restore-keys', () => {
  const rustJobs = ['linux-rust', 'macos-full', 'install-smoke-linux', 'install-smoke-windows', 'install-smoke-macos'];
  for (const name of rustJobs) {
    const body = job(name);
    assert.match(body, new RegExp(`toolchain: '${pinnedRust.replaceAll('.', '\\.')}'`), name);
    assert.match(body, /components: clippy, rustfmt/, name);
  }
  for (const name of ['install-smoke-linux', 'install-smoke-windows', 'install-smoke-macos']) {
    const body = job(name);
    assert.doesNotMatch(body, /setup-bun/, `${name} is CLI-only and should not install Bun`);
    assert.match(body, /hashFiles\('rust-toolchain\.toml'\)/, `${name} cache key must include rust-toolchain.toml`);
    assert.match(body, /restore-keys:/, `${name} cache must declare restore-keys`);
  }
  const linuxSmoke = job('install-smoke-linux');
  assert.doesNotMatch(linuxSmoke, /uses: actions\/cache@0057852bfaa89a56745cba8c7296529d2fc39830/);
  assert.match(linuxSmoke, /Save Cargo cache\n        if: steps\.cargo-cache\.outputs\.cache-hit != 'true' && \(github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository\)/);
});

test('OS gates report under their own names without redundant classify or checkout steps', () => {
  assert.doesNotMatch(workflow, /^  classify:/m);
  assert.equal(job('gate').match(/^    needs: \[(.+)\]$/m)?.[1], 'fast, secret-scan, linux-full, linux-rust, macos-full, secret-shape');
  const gates = [
    ['gate-linux', 'Gate (linux)', 'fast, install-smoke-linux'],
    ['gate-windows', 'Gate (windows)', 'os-windows, install-smoke-windows'],
    ['gate-macos', 'Gate (macos)', 'os-macos, install-smoke-macos'],
  ];
  for (const [id, name, deps] of gates) {
    const body = job(id);
    assert.equal(body.match(/^    name: (.+)$/m)?.[1], name);
    assert.equal(body.match(/^    if: (.+)$/m)?.[1], 'always()');
    assert.match(body, /runs-on: ubuntu-latest/);
    assert.match(body, /^    permissions: \{\}$/m);
    assert.equal(body.match(/^    needs: \[(.+)\]$/m)?.[1], deps);
    assert.doesNotMatch(body, /actions\/checkout/);
  }
  for (const [id, name] of [
    ['install-smoke-linux', 'install smoke (linux)'],
    ['install-smoke-windows', 'install smoke (windows)'],
    ['install-smoke-macos', 'install smoke (macos)'],
  ]) {
    assert.equal(job(id).match(/^    name: (.+)$/m)?.[1], name);
  }
  for (const id of ['os-windows', 'os-macos', 'install-smoke-windows', 'install-smoke-macos']) {
    assert.equal(job(id).match(/^    if: (.+)$/m)?.[1], "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'", id);
    assert.doesNotMatch(job(id), /fetch-depth: 0/, id);
  }
  assert.match(job('os-windows'), /runs-on: windows-latest/);
  assert.match(job('os-macos'), /runs-on: macos-latest/);
});

test('actual gate rejects any unexpected non-main push even with successful jobs', async () => {
  assert.match(gate, /REF: \$\{\{ github.ref \}\}/);
  for (const ref of ['refs/heads/topic', 'refs/tags/v0.5.0', '']) {
    const result = await execute('push', needs('push'), ref);
    assert.notEqual(result.status, 0, ref);
    assert.match(result.stdout, /unexpected non-main push/);
  }
});
