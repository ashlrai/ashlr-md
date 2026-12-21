import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from './suite-failure.mjs';
import { tmpDir } from '../test-kit.mjs';

/** Run `main` on `report` (written to a temp file); returns stdout and the step summary. */
function run(report, t) {
  const dir = tmpDir('suite-fail-', t);
  const path = join(dir, 'results.json');
  const summary = join(dir, 'summary.md');
  writeFileSync(path, JSON.stringify(report));
  writeFileSync(summary, '');
  let written = '';
  const orig = process.stdout.write;
  process.stdout.write = (chunk) => {
    written += chunk;
    return true;
  };
  try {
    assert.equal(main([path], { GITHUB_STEP_SUMMARY: summary }), 0);
  } finally {
    process.stdout.write = orig;
  }
  return { written, summary: readFileSync(summary, 'utf8') };
}

test('the first failed test keeps file and line', (t) => {
  const { written, summary } = run({
    testResults: [{
      name: 'test/llms/links.test.ts',
      assertionResults: [{
        status: 'failed',
        fullName: 'llms.txt link validation',
        location: { line: 77, column: 13 },
        failureMessages: ['Error: Link validation failed\n    at test/llms/links.test.ts:77:13'],
      }],
    }],
  }, t);
  assert.equal(written, '::error file=test/llms/links.test.ts,line=77,col=13::llms.txt link validation\n');
  assert.equal(summary, '### First failure\n\ntest/llms/links.test.ts:77 llms.txt link validation\n');
});

test('a runner path is annotated from the repo root', (t) => {
  const file = '/home/runner/work/ashlr-md/ashlr-md/src/lib/path.test.ts';
  const { written, summary } = run({
    testResults: [{ name: file, assertionResults: [{ status: 'failed', title: 'joins', failureMessages: [`Error: no\n    at ${file}:9:5`] }] }],
  }, t);
  assert.equal(written, '::error file=src/lib/path.test.ts,line=9,col=5::joins\n');
  assert.equal(summary, `### First failure\n\n${file}:9 joins\n`);
});

test('a report with no failed test is one annotation too', (t) => {
  const { written, summary } = run({ testResults: [{ name: 'src/ok.test.ts', assertionResults: [{ status: 'passed' }] }] }, t);
  assert.match(written, /^::error::unit tests failed before a JSON report/);
  assert.equal(summary, '');
});

test('a missing report is one annotation, not a dump', (t) => {
  const dir = tmpDir('suite-fail-', t);
  const summary = join(dir, 'summary.md');
  writeFileSync(summary, '');
  let written = '';
  const orig = process.stdout.write;
  process.stdout.write = (chunk) => {
    written += chunk;
    return true;
  };
  try {
    assert.equal(main(['/no/such/report.json'], { GITHUB_STEP_SUMMARY: summary }), 0);
  } finally {
    process.stdout.write = orig;
  }
  assert.match(written, /::error::unit tests failed before a JSON report/);
  assert.equal(readFileSync(summary, 'utf8'), '');
});
