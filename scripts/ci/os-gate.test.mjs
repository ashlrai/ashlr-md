import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');

function osGateScript(name) {
  const match = workflow.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z-]*:|$(?![\\s\\S]))`, 'm'));
  assert.ok(match, `missing job ${name}`);
  const run = match[1].match(/^        run: \|\n((?:          .*\n|\n)+)/m);
  assert.ok(run, `missing literal run block in ${name}`);
  return run[1].split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n').trimEnd() + '\n';
}

const scripts = ['gate-linux', 'gate-windows', 'gate-macos'].map(osGateScript);
const script = scripts[0];

function gate(needs) {
  return spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, NEEDS: needs == null ? '' : JSON.stringify(needs) },
  });
}

test('all three OS gates share the same inline check script', () => {
  assert.equal(scripts[1], script);
  assert.equal(scripts[2], script);
});

test('a path-gated skip passes and a failure or cancellation fails', () => {
  assert.equal(gate({ 'os-windows': { result: 'success' }, 'install-smoke-windows': { result: 'skipped' } }).status, 0);
  const failed = gate({ 'os-windows': { result: 'failure' }, 'install-smoke-windows': { result: 'skipped' } });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stdout, /os-windows=failure/);
  assert.notEqual(gate({ 'os-windows': { result: 'cancelled' } }).status, 0);
  assert.notEqual(gate(null).status, 0);
});
