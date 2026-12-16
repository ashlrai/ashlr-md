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
 *   1. PUSH sync subscriptions (documentStore → Rust, vault → Rust, session → Rust)
 *   2. Wiring all handler Promises into the unlisteners array and cleanup
 */

import { invoke } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { MAX_FILES, useActivityStore } from "../store/activityStore";
import { useDocumentStore } from "../store/documentStore";
import { useConversationStore } from "../store/memoryStore";
import { useRecentStore } from "../store/recentStore";
import { syncDocToSession } from "../store/sessionPersistenceStore";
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

// ── Session persistence helpers (exported for use in MCP tools / tests) ────────

/**
 * Persist the current session's message log to the Rust layer, which writes it
 * atomically to `~/.mdopener/sessions/{sessionId}.json`.
 *
 * Non-fatal: a failure logs a warning but never throws so the app keeps running.
 */
export async function persistSession(sessionId: string): Promise<void> {
  const { messages } = useConversationStore.getState();
  const sessionMessages = messages.filter((m) => m.sessionId === sessionId);
  await invoke("mcp_persist_session", {
    sessionId,
    messages: sessionMessages,
  }).catch((e) => {
    console.warn("[mcp bridge] mcp_persist_session failed:", e);
  });
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useMcpBridge(): void {
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const vaultTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // ── 1. Subscribe to store changes and push to Rust (debounced 200 ms) ──
    const syncNow = () => {
      const { path, content } = useDocumentStore.getState();
      const recents = useRecentStore.getState().recents;
      void invoke("mcp_sync_state", {
        path: path ?? null,
        content,
        recents,
      }).catch((e) => {
        console.warn("[mcp bridge] mcp_sync_state failed:", e);
      });
    };

    const scheduleSync = () => {
      if (syncTimer.current !== null) clearTimeout(syncTimer.current);
      syncTimer.current = setTimeout(syncNow, 200);
    };

    const syncVaultNow = () => {
      const { watchedDir, files, truncated, scanCut, depthCut } =
        useActivityStore.getState();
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
        console.warn("[mcp bridge] mcp_sync_vault failed:", e);
      });
    };

    const scheduleVaultSync = () => {
      if (vaultTimer.current !== null) clearTimeout(vaultTimer.current);
      vaultTimer.current = setTimeout(syncVaultNow, 200);
    };

    const scheduleSessionSync = () => {
      const { currentSessionId } = useConversationStore.getState();
      if (!currentSessionId) return;
      if (sessionTimer.current !== null) clearTimeout(sessionTimer.current);
      sessionTimer.current = setTimeout(() => {
        const { currentSessionId: sid } = useConversationStore.getState();
        if (sid) {
          void persistSession(sid);
        }
      }, 500);
    };

    // Debounced 800 ms: it used to run per store update, so every keystroke
    // (and every non-content update — cursor moves, OT bookkeeping) wrote the
    // whole document to IndexedDB at once. The cache is a recovery aid, so
    // trailing-edge lag is harmless.
    const schedulePersistenceSync = () => {
      if (persistTimer.current !== null) clearTimeout(persistTimer.current);
      persistTimer.current = setTimeout(() => {
        const { path, content } = useDocumentStore.getState();
        if (path && content) {
          void syncDocToSession(path, content).catch(() => {
            // Non-fatal — persistence is best-effort.
          });
        }
      }, 800);
    };

    // The doc subscriptions are gated on content/path actually changing:
    // every other store update (remote cursors, op log, dirty flag, pending
    // ops) used to schedule a sync that pushed the whole document to Rust —
    // and wrote it to IndexedDB — anyway.
    const docChanged = (
      s: ReturnType<typeof useDocumentStore.getState>,
      prev: ReturnType<typeof useDocumentStore.getState>,
    ) => s.content !== prev.content || s.path !== prev.path;
    const unsubDoc = useDocumentStore.subscribe((s, prev) => {
      if (docChanged(s, prev)) scheduleSync();
    });
    const unsubDocPersistence = useDocumentStore.subscribe((s, prev) => {
      if (docChanged(s, prev)) schedulePersistenceSync();
    });
    const unsubRecent = useRecentStore.subscribe(scheduleSync);
    const unsubActivity = useActivityStore.subscribe((s, prev) => {
      if (
        s.watchedDir !== prev.watchedDir ||
        s.files !== prev.files ||
        s.truncated !== prev.truncated ||
        s.scanCut !== prev.scanCut ||
        s.depthCut !== prev.depthCut
      ) {
        scheduleVaultSync();
      }
    });
    const unsubConversation = useConversationStore.subscribe(scheduleSessionSync);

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
      unsubDocPersistence();
      unsubRecent();
      unsubActivity();
      unsubConversation();
      if (syncTimer.current !== null) clearTimeout(syncTimer.current);
      if (vaultTimer.current !== null) clearTimeout(vaultTimer.current);
      if (sessionTimer.current !== null) clearTimeout(sessionTimer.current);
      if (persistTimer.current !== null) clearTimeout(persistTimer.current);
      for (const fn of live) fn();
    };
  }, []); // Mount once — stores are singletons, no deps needed.
}
