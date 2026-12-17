import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { checkReadme } from './check-readme-parity.mjs';
import { REPO_ROOT, fixture } from './test-kit.mjs';

function readmeFixture(t) {
  return fixture({
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'scripts/check.mjs': '',
  }, 'readme-parity-', t);
}

test('repository README has no unmatched entries', () => {
  assert.deepEqual(checkReadme(REPO_ROOT).errors, []);
});

test('made-up scripts fail for each package manager, including inline commands', t => {
  const root = readmeFixture(t);
  for (const manager of ['bun', 'npm', 'pnpm', 'yarn']) {
    const result = checkReadme(root, `Run \`${manager} run made-up\` next.`);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /README.md:1: unknown package script made-up/);
  }
  assert.deepEqual(checkReadme(root, '`npm run test -- --watch`').errors, []);
  assert.equal(checkReadme(root, '`bun run toString`').errors.length, 1);
});

test('checks command arguments, inline paths, links and HTML images', t => {
  const root = readmeFixture(t);
  const markdown = '```bash\nnode scripts/missing.mjs\n```\n`missing.json`\n[doc](missing.md#heading)\n<img src="missing.png" />';
  assert.equal(checkReadme(root, markdown).errors.length, 4);
  assert.deepEqual(checkReadme(root, '`node scripts/check.mjs`').errors, []);
});

test('cd resolves subsequent paths and resets at the next fence', t => {
  const root = readmeFixture(t);
  writeFileSync(join(root, 'scripts/build.sh'), '');
  assert.deepEqual(checkReadme(root, '```bash\ncd scripts && ./build.sh\n./build.sh\n```\n`script.json`').errors,
    ['README.md:5: missing repository path script.json']);
});

test('classifies installed paths, examples and external references without probing them', t => {
  const root = readmeFixture(t);
  const result = checkReadme(root, '`~/.cursor/mcp.json` `/Applications/Ashlr MD.app` `notes.md` `docs/LOCAL-INFERENCE.md` [web](https://example.com/no.md)');
  assert.deepEqual(result.errors, []);
  assert.equal(result.entries.filter(e => e.kind === 'example/runtime/other-repo').length, 4);
});

test('checker finds a made-up script injected into the real README', () => {
  assert.match(checkReadme(REPO_ROOT, '`bun run made-up`').errors.join('\n'), /unknown package script made-up/);
});

test('CLI exits nonzero on a made-up script', t => {
  const root = readmeFixture(t);
  const checker = join(root, 'scripts/check-readme-parity.mjs');
  copyFileSync(fileURLToPath(new URL('./check-readme-parity.mjs', import.meta.url)), checker);
  writeFileSync(join(root, 'README.md'), '`npm run made-up`');
  const result = spawnSync(process.execPath, [checker], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown package script made-up/);
});
