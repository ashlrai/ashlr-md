/**
 * unsavedBuffers.ts — keep unsaved text for the next launch.
 *
 * The text of every tab with unsaved edits is copied to localStorage (half a
 * second after the last change), so a crash, a forced quit, a quit the
 * close prompt cannot catch (⌘Q on macOS) or an update's relaunch does not
 * lose it. On the next launch each kept text is put back in its document's
 * tab, unsaved; when the file changed on disk since, the external-change
 * banner offers the disk version too. A text whose file cannot be opened
 * (deleted, moved, unreadable) is put back in a tab of its own, flagged as
 * gone, so the banner offers Save As: it used to be reported and dropped.
 * Close Without Saving forgets the copy. A write storage refuses (full,
 * unavailable) is not taken as done: the next flush tries it again, so the
 * one on pagehide or before a relaunch still keeps the text.
 *
 * Limits: a document over {@link MAX_BUFFER_CHARS} characters is not kept,
 * nor any past {@link MAX_TOTAL_CHARS} in all (localStorage holds a few MB).
 */

import { useDocumentStore } from "../store/documentStore";
import { safeLocalStorage } from "./safeStorage";

export const BUFFERS_KEY = "mdopener-unsaved";
export const MAX_BUFFER_CHARS = 1_000_000;
const MAX_TOTAL_CHARS = 3_000_000;
const DEBOUNCE_MS = 500;

interface KeptBuffer {
  path: string;
  fileName: string;
  /** The unsaved text. */
  content: string;
  /** The disk text it was edited from. */
  base: string;
}

type DocState = ReturnType<typeof useDocumentStore.getState>;

/** The tabs with unsaved edits, as kept buffers, within the size limits. */
export function collectBuffers(s: DocState): KeptBuffer[] {
  const out: KeptBuffer[] = [];
  let total = 0;
  for (const t of s.tabs) {
    const live = t.id === s.activeId;
    const isDirty = live ? s.isDirty : t.isDirty;
    const path = live ? s.path : t.path;
    if (!isDirty || !path) continue;
    const content = live ? s.content : t.content;
    const base = live ? s.diskContent : t.diskContent;
    const size = content.length + base.length;
    if (content.length > MAX_BUFFER_CHARS || total + size > MAX_TOTAL_CHARS) continue;
    total += size;
    out.push({ path, fileName: live ? s.fileName : t.fileName, content, base });
  }
  return out;
}

/**
 * Write `buffers` (none: remove the key). Never throws; returns whether the
 * write happened, so a caller can try it again rather than take it as done.
 */
export function writeBuffers(buffers: KeptBuffer[]): boolean {
  try {
    const ls = safeLocalStorage();
    if (!ls) return false;
    if (buffers.length === 0) ls.removeItem(BUFFERS_KEY);
    else ls.setItem(BUFFERS_KEY, JSON.stringify({ version: 1, buffers }));
    return true;
  } catch {
    // Full or unavailable: the edits are still in the window.
    return false;
  }
}

/** The kept buffers, each checked; a damaged entry is skipped. */
export function readBuffers(): KeptBuffer[] {
  try {
    const raw = safeLocalStorage()?.getItem(BUFFERS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const list = (parsed as { buffers?: unknown } | null)?.buffers;
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    return list.filter((b): b is KeptBuffer => {
      const ok =
        b != null &&
        typeof b.path === "string" &&
        b.path !== "" &&
        typeof b.fileName === "string" &&
        typeof b.content === "string" &&
        typeof b.base === "string" &&
        !seen.has(b.path);
      if (ok) seen.add(b.path);
      return ok;
    });
  } catch {
    return [];
  }
}

/** Whether `a` and `b` hold the same buffers, in the same order. */
function sameBuffers(a: KeptBuffer[], b: KeptBuffer[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (x, i) =>
        x.path === b[i].path &&
        x.fileName === b[i].fileName &&
        x.content === b[i].content &&
        x.base === b[i].base,
    )
  );
}

function clearBuffers(): void {
  writeBuffers([]);
}

/** Write the current unsaved text now (before a relaunch, say). */
export function flushBuffers(): void {
  if (keeper?.stopped === false) keeper.flush();
}

interface Keeper {
  stopped: boolean;
  flush: () => void;
  discard?: () => void;
}
let keeper: Keeper | null = null;

/**
 * Keep the unsaved text from now on. Returns `{ stop, discard }`: `discard`
 * forgets the kept text and keeps nothing more (Close Without Saving).
 */
export function startKeepingBuffers(): { stop: () => void; discard: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // What the last write stored; null until the first write, which clears
  // whatever an earlier run left once its buffers were restored.
  let last: KeptBuffer[] | null = null;
  const self: Keeper = {
    stopped: false,
    flush: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (self.stopped) return;
      const buffers = collectBuffers(useDocumentStore.getState());
      // Compared field by field, not by serializing: the store changes for
      // much more than text (view mode, loading, banners), and every such
      // change used to turn each dirty document into JSON twice, once for
      // this check and once for the write.
      if (last !== null && sameBuffers(buffers, last)) return;
      // A failed write is not taken as done: the next flush — on pagehide,
      // or the one before a relaunch — tries it again.
      if (writeBuffers(buffers)) last = buffers;
    },
  };
  keeper = self;
  const unsub = useDocumentStore.subscribe(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(self.flush, DEBOUNCE_MS);
  });
  const onHide = () => self.flush();
  globalThis.addEventListener?.("pagehide", onHide);
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    self.stopped = true;
    unsub();
    globalThis.removeEventListener?.("pagehide", onHide);
    if (keeper === self) keeper = null;
  };
  const discard = () => {
    stop();
    clearBuffers();
  };
  self.discard = discard;
  return { stop, discard };
}

/** Forget the kept text, and keep nothing more (Close Without Saving). */
export function discardBuffers(): void {
  if (keeper?.discard) keeper.discard();
  else clearBuffers();
}

export interface RestoreResult {
  /** File names whose unsaved text is back in their tab. */
  restored: string[];
  /**
   * File names whose file could not be opened: their text is in a tab of its
   * own, flagged as gone, for Save As (it used to be dropped).
   */
  recovered: string[];
}

/**
 * Put each kept buffer back in its document's tab (opened when it is not
 * open). A buffer whose file cannot be opened gets a tab of its own (the
 * store's `openRecovered`): the text is never dropped. The tab that was
 * active stays active.
 */
export async function restoreBuffers(
  openPath: (path: string) => Promise<string | null>,
): Promise<RestoreResult> {
  const result: RestoreResult = { restored: [], recovered: [] };
  const buffers = readBuffers();
  if (buffers.length === 0) return result;
  const store = useDocumentStore;
  const wasActive = store.getState().activeId;
  // Tabs given a kept text in this run: a second text for the same file
  // (kept under another path to it) must not replace the first.
  const filled = new Set<string>();
  for (const b of buffers) {
    const opened = (await openPath(b.path)) === null;
    const s = store.getState();
    // Opened (or already open, by this path or another to the same file):
    // its tab is the active one.
    if (!opened || s.activeId == null || filled.has(s.activeId)) {
      store.getState().openRecovered(b);
      result.recovered.push(b.fileName);
      continue;
    }
    filled.add(s.activeId);
    // Saved after all (the copy is written half a second late): nothing to do.
    if (s.content === b.content) continue;
    const disk = s.diskContent;
    // Changed on disk since the edits began: offer the disk text in the
    // banner, as for a change made while the document was open.
    const changed = disk !== b.base && disk !== b.content;
    const fields = {
      content: b.content,
      isDirty: b.content !== disk,
      externalChange: changed,
      pendingDisk: changed ? disk : null,
      pendingVersion: changed ? s.diskVersion : null,
      reloadNonce: s.reloadNonce + 1,
    };
    store.setState({
      ...fields,
      tabs: s.tabs.map((t) => (t.id === s.activeId ? { ...t, ...fields } : t)),
    });
    result.restored.push(b.fileName);
  }
  const now = store.getState();
  // A document that could not be opened left its error in the window.
  if (now.error !== null && now.tabs.length > 0) store.setState({ error: null });
  if (wasActive != null && now.activeId !== wasActive) {
    if (now.tabs.some((t) => t.id === wasActive)) now.switchTab(wasActive);
  }
  return result;
}

/** One message about a restore, or null when there is nothing to say. */
export function restoreMessage(
  r: RestoreResult,
): { kind: "info" | "error"; text: string } | null {
  const names = (list: string[]) =>
    list.length <= 3
      ? list.map((n) => `"${n}"`).join(", ")
      : `${list
          .slice(0, 3)
          .map((n) => `"${n}"`)
          .join(", ")} and ${list.length - 3} more`;
  if (r.recovered.length > 0) {
    return {
      kind: "error",
      text: `Unsaved changes to ${names(r.recovered)} are back in a tab of their own: the file could not be opened. Use Save As to keep them.${
        r.restored.length ? ` Restored unsaved changes to ${names(r.restored)}.` : ""
      }`,
    };
  }
  if (r.restored.length > 0) {
    return { kind: "info", text: `Restored unsaved changes to ${names(r.restored)}` };
  }
  return null;
}
