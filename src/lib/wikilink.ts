/**
 * wikilink.ts — resolve a wikilink target to an absolute file path.
 *
 * Resolution runs in Rust (`resolve_wikilinks`), scoped to the effective vault
 * root (Obsidian-faithful: vault-wide, closest-to-current-doc wins) and falling
 * back to the current document's directory. Results are memoized per
 * (vaultRoot, baseDir, target) so hover/render don't spam IPC, and the links
 * a render asks about together go to Rust in one call ({@link askRust}).
 *
 * A RESOLVED path is cached until a file changes, appears or is renamed on
 * disk ({@link watchWikilinkChanges}): it was cached for the session, so a
 * link to a note deleted or renamed since still showed as a working link. A
 * BROKEN (null) result is cached only briefly, so creating the missing note then
 * re-rendering picks it up instead of showing "broken" forever.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { useDocumentStore } from "../store/documentStore";
import { dirName } from "./path";
import { effectiveVaultRoot } from "./vault";

/** How long a "broken link" (null) result stays cached before we re-resolve. */
const NULL_TTL_MS = 5000;

interface CacheEntry {
  value: string | null;
  at: number;
}
const cache = new Map<string, CacheEntry>();

/** Bumped when the cache is dropped, so rendered links resolve again. */
let version = 0;
const listeners = new Set<() => void>();

/** Drop every cached resolution, and have rendered links resolve again. */
export function invalidateWikilinkCache(): void {
  cache.clear();
  version++;
  for (const l of listeners) l();
}

/**
 * A number that changes whenever the cache is dropped: a link that keys
 * its resolution on it shows a note deleted or renamed since as broken.
 */
export function useWikilinkCacheVersion(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
}

/** How long a burst of file events is gathered before links resolve again. */
const CHANGE_SETTLE_MS = 250;

/**
 * Drop the cache when a file changes, appears or is renamed on disk: the
 * open file's watcher (`file-changed`, also sent when it is deleted, and
 * `file-renamed`) and the watched folder's (`activity://file`, a note
 * created, deleted or renamed in it). A burst of events drops it once. Returns a
 * function that stops listening.
 */
export async function watchWikilinkChanges(): Promise<() => void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const changed = () => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      invalidateWikilinkCache();
    }, CHANGE_SETTLE_MS);
  };
  const stops = await Promise.all(
    ["file-changed", "file-renamed", "activity://file"].map((e) => listen(e, changed)),
  );
  return () => {
    if (timer !== null) clearTimeout(timer);
    for (const stop of stops) stop();
  };
}

/** The targets asked about from one folder of one vault, and who asked. */
interface Batch {
  baseDir: string;
  vaultRoot: string | null;
  asked: Map<
    string,
    { resolve: (path: string | null) => void; reject: (e: unknown) => void }[]
  >;
}
let batches: Map<string, Batch> | null = null;

/**
 * Ask Rust where `target` is, together with every other target asked about
 * in the same turn: a rendered document's links all resolve at once, and
 * each was its own command and its own walk of the whole vault (50 links by
 * name read every folder of the vault 50 times, about 3 s in a vault of
 * 4,000 notes). One command answers them from a single walk, and a target
 * linked twice is asked about once. Rejects when the command fails.
 */
function askRust(
  vaultRoot: string | null,
  baseDir: string,
  target: string,
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (batches === null) {
      batches = new Map();
      queueMicrotask(sendBatches);
    }
    const key = `${vaultRoot ?? ""}|${baseDir}`;
    let batch = batches.get(key);
    if (!batch) {
      batch = { baseDir, vaultRoot, asked: new Map() };
      batches.set(key, batch);
    }
    const askers = batch.asked.get(target) ?? [];
    askers.push({ resolve, reject });
    batch.asked.set(target, askers);
  });
}

function sendBatches(): void {
  const sending = batches ?? new Map<string, Batch>();
  batches = null;
  for (const { baseDir, vaultRoot, asked } of sending.values()) {
    const targets = [...asked.keys()];
    const all = [...asked.values()];
    // The call itself may throw (no IPC yet), which is a failure like any other.
    new Promise<(string | null)[]>((resolve) => {
      resolve(invoke("resolve_wikilinks", { baseDir, targets, vaultRoot }));
    }).then(
      (paths) => {
        all.forEach((askers, i) => {
          for (const a of askers) a.resolve(paths?.[i] ?? null);
        });
      },
      (e) => {
        for (const a of all.flat()) a.reject(e);
      },
    );
  }
}

/**
 * Resolve `target` to an absolute path, or `null` if it can't be found.
 * It is resolved from the document at `fromPath` (an embedded note's own
 * file), or from the open document when `fromPath` is not given.
 */
export async function resolveWikilink(
  target: string,
  fromPath?: string | null,
): Promise<string | null> {
  const path = fromPath === undefined ? useDocumentStore.getState().path : fromPath;
  const dir = path ? dirName(path) : null;
  if (!dir) return null;
  const vaultRoot = await effectiveVaultRoot(path);
  const key = `${vaultRoot ?? ""}|${dir}|${target}`;
  const cached = cache.get(key);
  // Use a cached hit; for a cached miss (null) only within the TTL, else re-ask.
  if (cached && (cached.value !== null || Date.now() - cached.at < NULL_TTL_MS)) {
    return cached.value;
  }
  try {
    const resolved = await askRust(vaultRoot, dir, target);
    cache.set(key, { value: resolved, at: Date.now() });
    return resolved;
  } catch {
    // Don't cache transient IPC failures (e.g. cold start) — a permanent null
    // would render a valid link as broken for the rest of the session.
    return null;
  }
}
