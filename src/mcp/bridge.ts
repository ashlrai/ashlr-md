/**
 * MCP bridge: keeps the Rust IPC server in sync with the frontend document
 * state, and applies mutations that arrive from the IPC server as Tauri events.
 *
 * Mount once from App.tsx:
 * ```tsx
 * import { useMcpBridge } from "./mcp/bridge";
 * export default function App() {
 *   useMcpBridge();
 *   // … rest of App
 * }
 * ```
 *
 * ## How it works
 *
 * PUSH (frontend → Rust):
 *   Subscribes to documentStore + recentStore (→ `mcp_sync_state`, keeps
 *   `/content` and `/recent` fresh) and activityStore (→ `mcp_sync_vault`, keeps
 *   `/vault` and `/search` fresh). Both debounced 200 ms.
 *
 * PULL (Rust → frontend):
 *   Listens for Tauri events emitted by the IPC server (or deep-link handler)
 *   and routes them to the appropriate store action:
 *     - `mcp://open`        → documentStore.openPath()
 *     - `mcp://set-content` → documentStore.setContent() [+ optional save]
 *     - `mcp://edit`        → exact, unique find/replace [+ optional save]
 *     - `mcp://stream-edit` → preview edits (or apply with preview: false)
 *     - `mcp://stream-edit-apply` → apply a validated proposal [+ optional save]
 *     - `mcp://export`      → export to outputPath, or open the export dialog
 *     - `mcp://review`      → reviewStore.registerReview()
 *     - `mcp://present`     → read view + uiStore.openZen() (distraction-free)
 *
 * ## Architecture
 *
 * Handler implementations live in src/mcp/handlers/:
 *   - export.ts: PDF/DOCX/HTML/EPUB
 *   - edit.ts: set-content, edit, stream-edit, stream-edit-apply
 *   - review.ts: handleRequestReview (mcp://review)
 *   - conversation.ts: open, present
 *
 * This file is responsible only for:
 *   1. PUSH sync subscriptions (documentStore → Rust, vault → Rust)
 *   2. Wiring all handler Promises into the unlisteners array and cleanup
 */

import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { MAX_FILES, useActivityStore } from "../store/activityStore";
import { useDocumentStore } from "../store/documentStore";
import { useRecentStore } from "../store/recentStore";
// ── Handler modules ───────────────────────────────────────────────────────────
import { handleOpen, handlePresent } from "./handlers/conversation";
import {
  handleAtomicEdit,
  handleSetContent,
  handleStreamEdit,
  handleStreamEditApply,
} from "./handlers/edit";
import { handleExportPayload } from "./handlers/export";
import { handleRequestReview } from "./handlers/review";

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useMcpBridge(): void {
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const vaultTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // ── 1. Subscribe to store changes and push to Rust (debounced 200 ms) ──
    // The Rust mirror is written only by this push, so a push that would
    // repeat the last one is skipped. Every documentStore change (view mode,
    // dirty flag, tabs) used to re-send the whole document.
    let sent: { path: string | null; content: string; recents: unknown } | null = null;
    const syncNow = () => {
      const { path, content } = useDocumentStore.getState();
      const recents = useRecentStore.getState().recents;
      if (
        sent &&
        sent.path === (path ?? null) &&
        sent.content === content &&
        sent.recents === recents
      ) {
        return;
      }
      const push = { path: path ?? null, content, recents };
      sent = push;
      void invoke("mcp_sync_state", push).catch((e) => {
        // Not delivered: let the next change try again.
        if (sent === push) sent = null;
        console.warn("[mcp bridge] mcp_sync_state failed:", e);
      });
    };

    const scheduleSync = () => {
      if (syncTimer.current !== null) clearTimeout(syncTimer.current);
      syncTimer.current = setTimeout(syncNow, 200);
    };

    // The same for the folder list: the activity store also changes for the
    // unseen badge and the last error, which the vault mirror does not hold.
    let sentVault: unknown[] | null = null;
    const syncVaultNow = () => {
      const { watchedDir, files, truncated, scanCut, depthCut } =
        useActivityStore.getState();
      const vault = [watchedDir ?? null, files, truncated, scanCut, depthCut === true];
      if (sentVault?.every((v, i) => v === vault[i])) return;
      sentVault = vault;
      void invoke("mcp_sync_vault", {
        watchedDir: watchedDir ?? null,
        files: files.map((f) => ({ path: f.path, name: f.name, dir: f.dir })),
        truncated,
        // The cap the list was cut at, so the app's notices state the real number.
        limit: MAX_FILES,
        // The folder was too large to walk in full: the list is not its newest.
        scanCut,
        // Of those, the depth limit cut it (folders too deep were skipped), so
        // agents can tell "too deep" from "too large".
        depthCut: depthCut === true,
      }).catch((e) => {
        if (sentVault === vault) sentVault = null;
        console.warn("[mcp bridge] mcp_sync_vault failed:", e);
      });
    };

    const scheduleVaultSync = () => {
      if (vaultTimer.current !== null) clearTimeout(vaultTimer.current);
      vaultTimer.current = setTimeout(syncVaultNow, 200);
    };

    const unsubDoc = useDocumentStore.subscribe(scheduleSync);
    const unsubRecent = useRecentStore.subscribe(scheduleSync);
    const unsubActivity = useActivityStore.subscribe(scheduleVaultSync);

    syncNow();
    syncVaultNow();

    // ── 2. Wire all handler modules into the unlisteners array ──────────────
    const unlisteners: Promise<UnlistenFn>[] = [];
    let disposed = false;
    const live: UnlistenFn[] = [];

    // conversation / navigation
    unlisteners.push(handleOpen());
    unlisteners.push(handlePresent());

    // review
    unlisteners.push(handleRequestReview());

    // edit
    unlisteners.push(handleSetContent(syncNow));
    unlisteners.push(handleAtomicEdit(syncNow));
    unlisteners.push(handleStreamEdit(syncNow));
    unlisteners.push(handleStreamEditApply(syncNow));

    // export
    unlisteners.push(handleExportPayload());

    // Track each listener's unlisten fn as it resolves (or unlisten on the spot
    // if we've already been disposed).
    for (const p of unlisteners) {
      void p.then((fn) => {
        if (disposed) fn();
        else live.push(fn);
      });
    }

    // ── Cleanup ──────────────────────────────────────────────────────────────
    return () => {
      disposed = true;
      unsubDoc();
      unsubRecent();
      unsubActivity();
      if (syncTimer.current !== null) clearTimeout(syncTimer.current);
      if (vaultTimer.current !== null) clearTimeout(vaultTimer.current);
      for (const fn of live) fn();
    };
  }, []); // Mount once — stores are singletons, no deps needed.
}
