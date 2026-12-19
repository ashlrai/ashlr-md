import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { test } from 'node:test';
import { fixture, REPO_ROOT } from './test-kit.mjs';

const root = REPO_ROOT;

// Match repository-relative paths at shell word boundaries, including paths
// quoted as a whole and commands joined without whitespace (e.g. a&&b).
function references(scripts) {
  const paths = [];
  for (const [name, command] of Object.entries(scripts)) {
    const pattern = /(?:^|[\s"'`=;&|()<>])(?:\.\/)?(scripts\/[\w./@+-]+)/g;
    for (const match of command.matchAll(pattern)) paths.push({ name, path: match[1] });
  }
  return paths;
}

function missingFiles(scripts, isFile) {
  return references(scripts).filter(({ path }) => !isFile(path));
}

test('finds script paths across shell commands and reports their npm script', () => {
  const scripts = { check: 'node ./scripts/a.mjs&&node "scripts/ci/b.test.mjs"; cat scripts/missing.sh', other: 'echo nonscripts/nope' };
  assert.deepEqual(missingFiles(scripts, path => path !== 'scripts/missing.sh'), [
    { name: 'check', path: 'scripts/missing.sh' },
  ]);
  assert.deepEqual(references(scripts).map(item => item.path), [
    'scripts/a.mjs', 'scripts/ci/b.test.mjs', 'scripts/missing.sh',
  ]);
});

test('every scripts/ file referenced by package.json exists', () => {
  const { scripts } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const missing = missingFiles(scripts, path => {
    try {
      return statSync(resolve(root, path)).isFile();
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
      throw error;
    }
  });
  assert.deepEqual(missing, [], `Missing script files:\n${missing.map(({ name, path }) => `  ${name}: ${path}`).join('\n')}`);
});

test('typecheck caches results and detects type errors after a source change', (t) => {
  const { scripts } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const dir = fixture({
    'package.json': JSON.stringify({ scripts: { typecheck: scripts.typecheck } }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: { strict: true, types: [], lib: ['ES2022'], skipLibCheck: true },
      include: ['index.ts'],
    }),
    'index.ts': 'export const value: string = "ok";\n',
  }, 'md-typecheck-', t);
  const env = { ...process.env, PATH: `${resolve(root, 'node_modules/.bin')}${delimiter}${process.env.PATH}` };
  const run = () => spawnSync('bun', ['run', 'typecheck'], { cwd: dir, env, encoding: 'utf8' });

  const cold = run();
  assert.equal(cold.status, 0, cold.stdout + cold.stderr);
  assert.ok(statSync(resolve(dir, 'node_modules/.cache/tsc.tsbuildinfo')).isFile());

  writeFileSync(resolve(dir, 'index.ts'), 'export const value: string = 42;\n');
  const invalid = run();
  assert.ok(invalid.status > 0, invalid.stdout + invalid.stderr);
  assert.match(invalid.stdout + invalid.stderr, /TS2322/);

  const cachedInvalid = run();
  assert.ok(cachedInvalid.status > 0, cachedInvalid.stdout + cachedInvalid.stderr);
  assert.match(cachedInvalid.stdout + cachedInvalid.stderr, /TS2322/);

  writeFileSync(resolve(dir, 'index.ts'), 'export const value: string = "fixed";\n');
  const repaired = run();
  assert.equal(repaired.status, 0, repaired.stdout + repaired.stderr);
});
