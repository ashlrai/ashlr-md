/**
 * vault.ts — determine the effective Obsidian "vault root" for link resolution.
 *
 * Precedence:
 *   1. an explicit Settings override (`settingsStore.vaultRoot`), if set;
 *   2. else the auto-detected `.obsidian/` ancestor of the current document;
 *   3. else null — resolution falls back to the document's own directory.
 *
 * Detection results are memoized per starting path for the session, since the
 * vault root of a given file doesn't change while the app is open.
 */

import { invoke } from "@tauri-apps/api/core";
import { useSettingsStore } from "../store/settingsStore";

// Holds the question while it is asked, too: the links of a document all ask
// at once when it opens, and each used to send its own `detect_vault_root`.
const detectCache = new Map<string, Promise<string | null>>();

function detectVaultRoot(start: string): Promise<string | null> {
  const cached = detectCache.get(start);
  if (cached !== undefined) return cached;
  // The real answer is kept (including a genuine "not in a vault" null).
  const detecting = Promise.resolve()
    .then(() => invoke<string | null>("detect_vault_root", { start }))
    .then(
      (root) => root ?? null,
      () => {
        // Don't cache transient IPC failures (e.g. during cold start) — a permanent
        // null here would disable vault resolution for this file all session.
        detectCache.delete(start);
        return null;
      },
    );
  detectCache.set(start, detecting);
  return detecting;
}

/** The effective vault root for a document at `path` (see module doc). */
export async function effectiveVaultRoot(path: string | null): Promise<string | null> {
  const override = useSettingsStore.getState().vaultRoot;
  if (override) return override;
  if (!path) return null;
  return detectVaultRoot(path);
}
