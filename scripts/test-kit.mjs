/**
 * test-kit.mjs — shared helpers for the `node --test` suites in scripts/.
 *
 * Every scripts test used to resolve the repo root and build temporary
 * fixture directories with its own copy of the same helpers; they live here
 * once. Import from the test file's depth (`./test-kit.mjs` in scripts/,
 * `../test-kit.mjs` in scripts/ci/, scripts/doclive/ and scripts/freshness/).
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root, however deep the importing test file sits. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * A fresh temporary directory named `<prefix><random>` under the OS temp
 * dir. When `t` (the node:test context) is given the directory is removed
 * after the test; otherwise the caller removes it.
 */
export function tmpDir(prefix, t) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t?.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A fresh temporary directory holding `files` ({ relative path: contents }),
 * with the same cleanup rule as {@link tmpDir}.
 */
export function fixture(files, prefix = 'fixture-', t) {
  const root = tmpDir(prefix, t);
  for (const [rel, body] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  return root;
}
