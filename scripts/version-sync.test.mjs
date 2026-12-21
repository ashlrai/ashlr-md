import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPO_ROOT, fixture } from './test-kit.mjs';

// The app version is carried by package.json (npm and the release scripts
// read it), tauri.conf.json (it ships in the bundle and drives the updater)
// and the [package] section of each Cargo manifest (the app and the two
// sidecars report it). If they drift, a release can ship with the wrong
// version string, so every carrier must hold the same non-empty value.

/** `version` of a JSON file, as written. */
function jsonVersion(file) {
  return JSON.parse(readFileSync(file, 'utf8')).version;
}

/** `version` in the [package] section of a Cargo.toml, or undefined when missing or empty. */
function cargoVersion(file) {
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf('[package]');
  if (start === -1) return undefined;
  const rest = text.slice(start + '[package]'.length);
  // The section runs to the next `[...]` header, or to the end of the file.
  const next = rest.match(/^\r?\n(?=\[[\w-]+\])/m);
  const body = next ? rest.slice(0, next.index) : rest;
  return body.match(/^\s*version\s*=\s*"([^"]*)"/m)?.[1] || undefined;
}

const TAURI_CONF = 'src-tauri/tauri.conf.json';
const CARGO_MANIFESTS = [
  'src-tauri/Cargo.toml',
  'src-tauri/bins/mdopen/Cargo.toml',
  'src-tauri/bins/mdopener-mcp/Cargo.toml',
];

/** Whether the version in `path` (under `dir`) equals package.json's, and what to say. */
function checkVersions(dir, path) {
  const packageVersion = jsonVersion(join(dir, 'package.json'));
  const read = path.endsWith('.toml') ? cargoVersion : jsonVersion;
  const other = read(join(dir, path));
  const ok = typeof packageVersion === 'string' && packageVersion !== '' && packageVersion === other;
  const message = ok
    ? `ok: ${packageVersion}`
    : `version mismatch: package.json is ${JSON.stringify(packageVersion)} but ${path} is ${JSON.stringify(other)}. Set both to the same version.`;
  return { ok, message };
}

/** The body of a version carrier at `path` holding `version` (none when undefined). */
function carrier(path, version) {
  if (!path.endsWith('.toml')) return JSON.stringify({ name: 'x', version });
  return `[package]\nname = "x"\n${version === undefined ? '' : `version = ${JSON.stringify(version)}\n`}`;
}

test("the repo's package.json, tauri.conf.json and Cargo package versions match", () => {
  for (const path of [TAURI_CONF, ...CARGO_MANIFESTS]) {
    const r = checkVersions(REPO_ROOT, path);
    assert.equal(r.ok, true, r.message);
  }
});

for (const path of [TAURI_CONF, CARGO_MANIFESTS[0]]) {
  const check = (t, packageVersion, version) =>
    checkVersions(fixture({ 'package.json': carrier('package.json', packageVersion), [path]: carrier(path, version) }, 'version-sync-', t), path);

  test(`${path}: matching versions pass`, (t) => {
    assert.equal(check(t, '1.2.3', '1.2.3').ok, true);
  });

  test(`${path}: mismatched versions fail and name both values`, (t) => {
    const r = check(t, '1.2.3', '1.2.4');
    assert.equal(r.ok, false);
    assert.match(r.message, /"1\.2\.3".*"1\.2\.4"/);
  });

  test(`${path}: a missing version on either side fails, even when both are missing`, (t) => {
    for (const [packageVersion, version] of [[undefined, undefined], ['1.0.0', undefined], [undefined, '1.0.0'], ['', '']]) {
      assert.equal(check(t, packageVersion, version).ok, false, `package=${packageVersion} other=${version}`);
    }
  });
}

test('a Cargo version is read from [package] only', (t) => {
  const dir = fixture({ 'Cargo.toml': '[package]\nname = "x"\n\n[dependencies]\nversion = "9.9.9"\n' }, 'version-sync-', t);
  assert.equal(cargoVersion(join(dir, 'Cargo.toml')), undefined);
});
