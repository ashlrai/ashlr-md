#!/usr/bin/env node
// Run the OS fast checks and stop at the first failure. The log gets one
// ::error annotation with file:line, not the full compiler or test dump.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Workflow commands treat ":" as syntax, so a Windows path such as D:\a\...
// drops file and line and the log shows only the message.
export function workflowFile(file) {
  const path = String(file ?? '').replaceAll('\\', '/').replace(/^[A-Za-z]:/, '');
  const rel = path.match(/(?:^|\/)((?:src|test|scripts)\/.+)$/);
  return rel ? rel[1] : path.replace(/^\/+/, '');
}

export function annotation(diag) {
  const message = String(diag.message ?? 'failed').replace(/\s+/g, ' ').slice(0, 500);
  const file = workflowFile(diag.file);
  const line = diag.line === undefined || diag.line === null || diag.line === '' ? '' : String(diag.line);
  const col = diag.col === undefined || diag.col === null || diag.col === '' ? '' : String(diag.col);
  const parts = [];
  if (file) parts.push(`file=${file}`);
  if (line) parts.push(`line=${line}`);
  if (col) parts.push(`col=${col}`);
  const loc = parts.length ? ` ${parts.join(',')}` : '';
  return `::error${loc}::${message}`;
}

export function firstTsc(text) {
  const match = String(text).match(/^(.+?)\((\d+),(\d+)\):\s+error\s+(.+)$/m);
  if (!match) return null;
  return { file: match[1], line: match[2], col: match[3], message: match[4] };
}

export function firstBiomeGithub(text) {
  const match = String(text).match(/^::error\b(.*?)::(.*)$/m);
  if (!match) return null;
  const props = {};
  for (const part of match[1].split(',')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    props[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  const file = (props.file || '').replaceAll('\\', '/');
  if (!file || !props.line) return null;
  const message = (match[2] || props.title || 'lint failed').trim();
  return { file, line: props.line, col: props.col || '', message };
}

export function firstBiome(text) {
  const match = String(text).match(/^(.+?\.(?:ts|tsx|js|mjs|json)):(\d+):(\d+)\s+(.+)$/m);
  if (!match) return null;
  return { file: match[1], line: match[2], col: match[3], message: match[4] };
}

export function firstVitest(report) {
  const files = report?.testResults ?? [];
  for (const file of files) {
    for (const test of file.assertionResults ?? []) {
      if (test.status !== 'failed') continue;
      const blob = (test.failureMessages ?? []).join('\n');
      const located = blob.match(/((?:[A-Za-z]:)?[^:\n()]+?\.(?:ts|tsx|js|mjs)):(\d+):(\d+)/);
      return {
        file: test.location?.file ?? file.name ?? located?.[1],
        line: test.location?.line ?? located?.[2],
        col: test.location?.column ?? located?.[3],
        message: test.fullName ?? test.title ?? 'failed test',
      };
    }
  }
  return null;
}

function run(args) {
  return spawnSync('bunx', args, { encoding: 'utf8' });
}

function die(diag, fallback) {
  process.stdout.write(`${annotation(diag ?? { message: fallback })}\n`);
  return 1;
}

export function main(env = process.env) {
  const tsc = run(['tsc', '--noEmit', '--pretty', 'false']);
  if (tsc.error) return die(null, `typecheck could not start: ${tsc.error.message}`);
  if (tsc.status !== 0) return die(firstTsc(`${tsc.stdout}\n${tsc.stderr}`), 'typecheck failed');

  const biome = run(['biome', 'check', 'src', '--max-diagnostics=1', '--reporter=github']);
  if (biome.error) return die(null, `lint could not start: ${biome.error.message}`);
  if (biome.status !== 0) {
    const text = `${biome.stdout}\n${biome.stderr}`;
    return die(firstBiomeGithub(text) ?? firstBiome(text), 'lint failed');
  }

  const dir = mkdtempSync(join(tmpdir(), 'os-vitest-'));
  const output = join(dir, 'results.json');
  const args = ['vitest', 'run', '--project', 'unit', '--bail=1', '--reporter=json', `--outputFile=${output}`];
  const base = env.OS_TEST_BASE ?? '';
  if (base) args.push('--changed', base);
  const vitest = run(args);
  if (vitest.error) return die(null, `unit tests could not start: ${vitest.error.message}`);
  if (vitest.status === 0) return 0;
  const text = `${vitest.stdout ?? ''}\n${vitest.stderr ?? ''}`;
  let report = null;
  if (existsSync(output)) {
    try {
      report = JSON.parse(readFileSync(output, 'utf8'));
    } catch {
      report = null;
    }
  }
  return die(firstVitest(report) ?? firstVitestText(text), 'unit tests failed');
}

export function firstVitestText(text) {
  const arrow = String(text).match(/❯\s+((?:[A-Za-z]:)?[^\s:]+\.(?:ts|tsx|js|mjs)):(\d+):(\d+)/);
  const stack = String(text).match(/((?:[A-Za-z]:)?[^:\n()]+\.(?:ts|tsx|js|mjs)):(\d+):(\d+)/);
  const hit = arrow ?? stack;
  if (!hit) return null;
  const title = String(text).match(/FAIL\s+\S+\s+>\s+(.+)/);
  return {
    file: hit[1],
    line: hit[2],
    col: hit[3],
    message: title?.[1]?.trim() || 'failed test',
  };
}

if (process.argv[1] && process.argv[1].endsWith('first-failure.mjs')) {
  process.exit(main());
}
