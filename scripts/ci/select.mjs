#!/usr/bin/env node
// Affected-scope selector. Emits GITHUB_OUTPUT-style key=value lines: mode,
// js, js_base, rust, rust_args. scripts/ci-local.sh is its only caller today;
// ci.yml does not run it. The unapplied scripts/ci/ci-shards.patch would add a
// `select` job that appends stdout to $GITHUB_OUTPUT for a `linux-shard` matrix.
//
// Fail-open to the full suite, never to an empty one: any event that is not a
// pull_request, any .github/** change, an empty or unavailable diff and any
// selection error all select everything (a merge_group or scheduled event
// always gets the full suite). Path classification mirrors the rules
// scripts/ci-local.sh used to inline; keep ci-local.sh calling this script so
// the two never drift.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { toolPath } from '../tool-path.mjs';

// Workspace members of src-tauri/Cargo.toml, in declaration order.
export const CRATES = ['md-opener', 'mdopen', 'mdopener-mcp'];
// Workspace-level cargo inputs: touching either can change every crate's build.
const SHARED_RUST = new Set(['src-tauri/Cargo.toml', 'src-tauri/Cargo.lock']);

// Paths that never need the Rust shards (ported verbatim from ci-local.sh).
const NOT_RUST = /^(src\/|landing\/|samples\/|integrations\/|index\.html$|biome\.json$|vite\.config\.ts$|vitest\.config\.ts$|tsconfig(\.node)?\.json$|package\.json$|bun\.lockb?$|[^/]*\.md$|docs\/)/;
// Paths that need the JS shard (also verbatim; .github/ forces full anyway).
const JS_IN = /^(src\/|index\.html$|biome\.json$|vite\.config\.ts$|vitest\.config\.ts$|tsconfig(\.node)?\.json$|package\.json$|bun\.lockb?$|\.github\/workflows\/|scripts\/)/;

const FULL = { mode: 'full', js: true, rust: true, rustArgs: '--workspace' };

// Windows and macOS fast checks run only when the diff can change what those
// checks compile or install. Docs, landing pages and samples do not.
const OS_FAST = [
  /^src\//,
  /^src-tauri\//,
  /^index\.html$/,
  /^biome\.json$/,
  /^vite\.config\.ts$/,
  /^vitest\.config\.ts$/,
  /^vitest\.workspace\.ts$/,
  /^scripts\/ci\/(select|first-failure)\.mjs$/,
  /^tsconfig(\.node)?\.json$/,
  /^package\.json$/,
  /^bun\.lockb?$/,
  /(^|\/)Cargo\.(toml|lock)$/,
  /(^|\/)package-lock\.json$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /^\.github\/workflows\//,
  /\.(sh|ps1|bat|cmd)$/,
  /(^|\/)install[^/]*$/,
  /\.(wxs|iss)$/,
  /nsis/i,
  /^integrations\/[^/]+\/package\.json$/,
];

// schedule and workflow_dispatch measure every OS even when no PR diff exists.
// push keeps the existing Linux full suite and does not add the OS legs.
// A missing diff fails open (run the legs) so a classify error cannot skip them.
export function runOs(event, files) {
  if (event === 'schedule' || event === 'workflow_dispatch') return true;
  if (event === 'push') return false;
  if (!files) return true;
  return files.some((file) => OS_FAST.some((pattern) => pattern.test(file)));
}

// files: changed paths relative to the repo root, or null when the diff could
// not be computed. Returns the shard plan; rustArgs is a ready-made cargo
// package selector ('--workspace' or '-p <crate> ...'). An explicitly empty
// list means "nothing to test" — every shard is selected off.
export function plan(event, files) {
  if (event !== 'pull_request' || !files) return { ...FULL };
  if (files.some((f) => f === '.github' || f.startsWith('.github/'))) return { ...FULL };
  const crates = new Set();
  for (const f of files) {
    if (f !== 'docs/AGENTS.md' && NOT_RUST.test(f)) continue;
    if (SHARED_RUST.has(f) || !f.startsWith('src-tauri/')) {
      // Unknown or workspace-wide inputs: every crate may be affected.
      for (const c of CRATES) crates.add(c);
    } else {
      const bin = /^src-tauri\/bins\/([^/]+)\//.exec(f);
      crates.add(bin && CRATES.includes(bin[1]) ? bin[1] : 'md-opener');
    }
  }
  const rustArgs = crates.size === CRATES.length ? '--workspace' : [...crates].sort((a, b) => a.localeCompare(b)).map((c) => `-p ${c}`).join(' ');
  return { mode: 'affected', js: files.some((f) => JS_IN.test(f)), rust: crates.size > 0, rustArgs };
}

// Resolved lazily so a missing git stays a selection error (fall back to the
// full suite) instead of an import-time crash.
let gitPath;
function changedFiles(base, head) {
  gitPath ??= toolPath('git');
  const git = (args) => execFileSync(gitPath, args, { encoding: 'utf8' });
  const mergeBase = git(['merge-base', base, head]).trim();
  const files = git(['diff', '--name-only', mergeBase, head]).split('\n').filter(Boolean);
  return { files, mergeBase };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) args[key] = argv[++i];
    else args[key] = true;
  }
  return args;
}

function emit({ mode, js, rust, rustArgs, jsBase = '' }) {
  process.stdout.write(`mode=${mode}\njs=${js}\njs_base=${js ? jsBase : ''}\nrust=${rust}\nrust_args=${rustArgs}\n`);
}

function readFileList(args) {
  const raw = args.filesFile === '-' ? readFileSync(0, 'utf8') : readFileSync(args.filesFile, 'utf8');
  return raw.split('\n').map((s) => s.trim()).filter(Boolean);
}

function osGateMain(args, env) {
  try {
    const event = args.event ?? env.CI_EVENT ?? '';
    let files = null;
    if (event === 'pull_request' || event === 'merge_group') {
      if (args.filesFile) files = readFileList(args);
      else {
        const base = args.base ?? env.CI_BASE;
        const head = args.head ?? env.CI_HEAD;
        if (base && head) files = changedFiles(base, head).files;
      }
      // An empty diff on a pull request or queue run is not a docs-only
      // change; the shas were not what we expected, so fail open.
      if (files && files.length === 0) files = null;
    }
    process.stdout.write(`run_os=${runOs(event, files)}\n`);
  } catch (err) {
    process.stderr.write(`os-gate: error, running OS legs: ${err.message}\n`);
    process.stdout.write('run_os=true\n');
  }
  return 0;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  if (args.osGate) return osGateMain(args, env);
  try {
    const event = args.event ?? env.CI_EVENT ?? '';
    let files = null;
    let mergeBase = '';
    if (args.filesFile) {
      // Escape hatch for ci-local.sh and tests: newline-separated paths.
      const raw = args.filesFile === '-' ? readFileSync(0, 'utf8') : readFileSync(args.filesFile, 'utf8');
      files = raw.split('\n').map((s) => s.trim()).filter(Boolean);
    } else if (event === 'pull_request') {
      const base = args.base ?? env.CI_BASE;
      const head = args.head ?? env.CI_HEAD;
      if (base && head) ({ files, mergeBase } = changedFiles(base, head));
      // A real pull_request always has a non-empty diff; an empty one means the
      // shas or clone were not what we expected — treat as a selection error.
      if (files && files.length === 0) files = null;
    }
    const p = plan(event, files);
    emit({ ...p, jsBase: mergeBase });
    process.stderr.write(`select: mode=${p.mode} js=${p.js} rust=${p.rust} rust_args=${p.rustArgs} files=${files?.length ?? 'n/a'}\n`);
  } catch (err) {
    // Selection errors fall back to the full suite and never fail the job.
    process.stderr.write(`select: error, falling back to full suite: ${err.message}\n`);
    emit({ ...FULL });
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
