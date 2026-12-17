/**
 * test-fixtures.ts — shared builders for the vitest suites.
 *
 * These fixtures used to be copied into each test file that needed them;
 * they live here once, beside test-utils.ts (which mocks browser APIs).
 */

import { act } from "react";
import { expect } from "vitest";
import type { Tab } from "../store/documentStore";

/**
 * A documentStore `Tab` named after `id`: `/d/<id>.md`, clean, one byte of
 * content. `over` overrides any field.
 */
export function makeTab(id: string, over: Partial<Tab> = {}): Tab {
  return {
    id,
    key: `/d/${id}.md`,
    path: `/d/${id}.md`,
    fileName: `${id}.md`,
    content: "x",
    diskContent: "x",
    size: 1,
    viewMode: "read",
    isDirty: false,
    externalChange: false,
    pendingDisk: null,
    diskVersion: null,
    pendingVersion: null,
    missing: false,
    reloadNonce: 0,
    splitView: false,
    ...over,
  };
}

/**
 * The fenced ````md` block right after `<!-- example: name -->` in a guide
 * document. The marker must appear exactly once, followed by the fence.
 */
export function guideExample(doc: string, name: string): string {
  const sections = doc.split(`<!-- example: ${name} -->\n`);
  expect(sections).toHaveLength(2);
  const match = sections[1].match(/^```md\n([\s\S]*?)```/);
  expect(match).not.toBeNull();
  return match![1];
}

/**
 * Snapshot the localStorage blob under `key` so it can be re-planted after a
 * setState() wipe — zustand persist middleware overwrites LS on setState.
 * Returns a restore function.
 */
export function captureStorageBlob(key: string): () => void {
  const raw = localStorage.getItem(key);
  return () => {
    if (raw) localStorage.setItem(key, raw);
    else localStorage.removeItem(key);
  };
}

/** `ms` of real time inside `act()`, for debounced editor paths. */
export function actWait(ms: number): Promise<void> {
  return act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}
