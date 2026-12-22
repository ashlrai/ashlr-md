/**
 * session.ts — restore the previous session on launch.
 *
 * Reopens the saved tabs (at most {@link MAX_RESTORED_TABS}; files that no
 * longer exist on disk are skipped and named), restores each tab's view
 * mode, and re-activates the last-active document. Recents keep their order.
 * A file the app is launched with opens after them ({@link openAtLaunch}).
 */

import { invoke } from "@tauri-apps/api/core";
import {
  type MarkdownFile,
  tabHoldsPath,
  useDocumentStore,
  type ViewMode,
} from "../store/documentStore";
import { type SavedTab, useSessionStore } from "../store/sessionStore";
import { baseName } from "./path";
import { counted } from "./values";

const VIEW_MODES: readonly ViewMode[] = ["read", "edit", "source"];

/**
 * The saved tabs that name a file, once each, with a view mode the app has
 * ("read" for any other). The session is read from storage as it was
 * written, which a damaged or hand-edited file (or another version) may not
 * match: a `savedTabs` that is not a list threw before anything reopened.
 */
function savedTabsToRestore(saved: unknown): SavedTab[] {
  if (!Array.isArray(saved)) return [];
  const seen = new Set<string>();
  const out: SavedTab[] = [];
  for (const t of saved) {
    const path = (t as Partial<SavedTab> | null)?.path;
    if (typeof path !== "string" || path === "" || seen.has(path)) continue;
    seen.add(path);
    const mode = (t as Partial<SavedTab>).viewMode;
    out.push({
      path,
      viewMode: VIEW_MODES.includes(mode as ViewMode) ? (mode as ViewMode) : "read",
    });
  }
  return out;
}

/**
 * Most tabs a restore reopens. Each is a read and an editor; a session of
 * hundreds of tabs (an agent opened them, say) made the launch crawl. The
 * first ones in tab order are reopened, with the active tab always among them.
 */
export const MAX_RESTORED_TABS = 20;

export interface SessionRestore {
  /** Documents reopened. */
  opened: number;
  /** File names of saved tabs whose file was moved or deleted since. */
  gone: string[];
  /** Saved tabs left closed by {@link MAX_RESTORED_TABS}. */
  capped: number;
}

/** The first `max` of `tabs`, with `activePath`'s tab always kept. */
export function capRestoredTabs(
  tabs: SavedTab[],
  activePath: unknown,
  max = MAX_RESTORED_TABS,
): SavedTab[] {
  if (tabs.length <= max) return tabs;
  const kept = tabs.slice(0, max);
  const active = tabs.find((t) => t.path === activePath);
  if (active && !kept.includes(active)) {
    kept[max - 1] = active;
  }
  return kept;
}

/** The one message about a restore, or null when there is nothing to say. */
export function sessionRestoreMessage(r: SessionRestore): string | null {
  const parts: string[] = [];
  if (r.opened >= 1) {
    parts.push(`Reopened ${counted(r.opened, "document")} from your last session.`);
  }
  if (r.capped > 0) {
    parts.push(
      `${r.capped} more tab${r.capped > 1 ? "s were" : " was"} left closed (at most ${MAX_RESTORED_TABS} reopen).`,
    );
  }
  if (r.gone.length > 0) {
    const shown = r.gone.slice(0, 3).map((n) => `"${n}"`);
    const more = r.gone.length - shown.length;
    const list = more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
    parts.push(
      r.gone.length === 1
        ? `${list} was moved or deleted since, so it was not reopened.`
        : `${list} were moved or deleted since, so they were not reopened.`,
    );
  }
  return parts.length ? parts.join(" ") : null;
}

/** Reopen the previously-saved session. */
export async function restoreSession(): Promise<SessionRestore> {
  const none: SessionRestore = { opened: 0, gone: [], capped: 0 };
  const { savedTabs: stored, activePath } = useSessionStore.getState();
  const savedTabs = savedTabsToRestore(stored);
  if (savedTabs.length === 0) return none;

  // Filter to files that still exist. Fail SAFE on IPC error (restore
  // nothing, and keep the session for the next launch) rather than trying
  // to open files that may be gone and tripping the error state.
  const paths = savedTabs.map((t) => t.path);
  let existingList: string[];
  try {
    existingList = await invoke<string[]>("filter_existing", { paths });
  } catch {
    return none;
  }
  const existing = new Set(existingList);
  const gone = savedTabs
    .filter((t) => !existing.has(t.path))
    .map((t) => baseName(t.path));
  const present = savedTabs.filter((t) => existing.has(t.path));

  // Every saved file is gone: clear the stale session so we don't retry forever.
  if (present.length === 0) {
    useSessionStore.getState().clear();
    return { ...none, gone };
  }
  const toOpen = capRestoredTabs(present, activePath);

  // Open every tab in the background and show one at the end. Showing each
  // as it opened rendered every document (and mounted the editor of each tab
  // saved in an edit mode) only to replace it with the next, and re-issued the
  // file watch for each.
  let opened = 0;
  let lastId: string | null = null;
  // Start every read now, open the tabs in saved order as each arrives: the
  // reads overlap (the command runs off the main thread) instead of queueing.
  const reads = toOpen.map((t) => {
    const read = invoke<MarkdownFile>("read_markdown_file", { path: t.path });
    read.catch(() => {}); // the failure is handled when its tab's turn comes
    return read;
  });
  for (const [i, t] of toOpen.entries()) {
    // A file that is there but cannot be opened (unreadable, too large, not
    // text) gets no tab. Recents keep their order: reopening is not opening
    // anew.
    const failed = await useDocumentStore.getState().openPath(t.path, {
      addRecent: false,
      background: { viewMode: t.viewMode },
      read: reads[i],
    });
    if (failed !== null) continue;
    opened += 1;
    lastId =
      useDocumentStore.getState().tabs.find((tab) => tabHoldsPath(tab, t.path))?.id ??
      lastId;
  }

  // Show the last-active document, else the last one opened. By file
  // identity: the active path may have opened as another spelling of a file
  // already open (other case, a link), so no tab has its path.
  const active =
    typeof activePath === "string" && existing.has(activePath)
      ? useDocumentStore.getState().tabs.find((tab) => tabHoldsPath(tab, activePath))
      : undefined;
  const show = active?.id ?? lastId;
  if (show !== null) {
    useDocumentStore.getState().switchTab(show);
    useDocumentStore.setState({ isLoading: false });
  }

  // A file that failed to open left its error in place of the document the
  // window shows; with documents reopened, show them.
  if (opened > 0 && useDocumentStore.getState().error !== null) {
    useDocumentStore.setState({ error: null });
  }
  return { opened, gone, capped: present.length - toOpen.length };
}

/**
 * Open what the app launches with: the saved session, then `pending` (the
 * files it was opened with: a double-click, `mdopen`, a link) through
 * `openFiles`, the last of them active. A launch with a file used to skip
 * the restore, and the session saved from then on (the open tabs) replaced
 * the saved tabs with that file alone. `afterRestore` runs between the two
 * (the app puts back unsaved text there), so a restored tab cannot be edited
 * while a slow launch file opens and then have its edits replaced, and a
 * launch file stays the active tab.
 */
export async function openAtLaunch(
  pending: string[],
  openFiles: (paths: string[]) => Promise<void>,
  afterRestore: () => Promise<void> = async () => {},
): Promise<SessionRestore> {
  const restored = await restoreSession();
  await afterRestore();
  if (pending.length > 0) await openFiles(pending);
  return restored;
}
