#!/usr/bin/env node
// Turn the first Vitest JSON failure into one annotation and a one-line summary.
import { appendFileSync, readFileSync } from 'node:fs';
import { annotation, firstVitest } from './first-failure.mjs';

export function main(argv = process.argv.slice(2), env = process.env) {
  const path = argv[0];
  let report = null;
  try {
    report = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    report = null;
  }
  const diag = firstVitest(report);
  if (!diag) {
    process.stdout.write('::error::unit tests failed before a JSON report was written\n');
    return 0;
  }
  process.stdout.write(`${annotation(diag)}\n`);
  const line = `${diag.file ?? ''}${diag.line ? `:${diag.line}` : ''} ${diag.message}`.trim();
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `### First failure\n\n${line}\n`);
  } else {
    process.stdout.write(`first failure: ${line}\n`);
  }
  return 0;
}

if (process.argv[1] && process.argv[1].endsWith('suite-failure.mjs')) {
  process.exit(main());
}
