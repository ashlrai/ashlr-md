/**
 * MCP export handler — PDF, DOCX, HTML and EPUB.
 *
 * Each exported function registers a single `listen()` call and returns the
 * resulting Promise<UnlistenFn> so the bridge can collect them for cleanup.
 *
 * A headless export (one with `outputPath`) carries an `editId`: the IPC
 * `/export` request waits for the outcome on `mcp_edit_result`, so the agent's
 * `export` call gets the error at once instead of timing out. Failures are
 * also toasted for the human. An export for the dialog reports nothing back.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { errorText } from "../../lib/errorText";
import { READ_VIEW_REQUIRED, ShownExportError } from "../../lib/exportErrors";
import { exportTitle } from "../../lib/exportName";
import { useDocumentStore } from "../../store/documentStore";
import { toast } from "../../store/toastStore";
import { useUiStore } from "../../store/uiStore";
import type { ExportPayload } from "./types";

// ── mcp://export ─────────────────────────────────────────────────────────────

/**
 * The agent's reply when the export needs Read view. The app's own message,
 * "Switch to Read view before exporting.", names a toggle only the human can
 * click; `open_file` with `mode: "read"` switches an open document's view.
 */
export const NOT_IN_READ_VIEW =
  'Export failed in the app: the document is not in Read view, which a headless export renders. Call open_file with its path and mode "read", then retry.';

/**
 * The agent's reply when no document is open. It used to say "open one
 * before exporting" without the tool that does it.
 */
export const NO_DOCUMENT_TO_EXPORT =
  'No document is open to export. Call open_file with the document\'s `path` and mode "read", then retry.';

export function handleExportPayload(): Promise<UnlistenFn> {
  return listen<ExportPayload>("mcp://export", async (e) => {
    const { editId, format, outputPath, overwrite } = e.payload;
    if (!useDocumentStore.getState().path) {
      toast.info("Open a document before exporting.");
      await replyToExport(editId, NO_DOCUMENT_TO_EXPORT);
      return;
    }

    if (outputPath) {
      // Headless export — agent supplied a destination path.
      try {
        const title = exportTitle(useDocumentStore.getState().fileName);
        // html/docx/epub write to the agent's path with no dialog. pdf can only
        // print, so the MCP server never sends a path for it.
        // Without `overwrite`, the write itself refuses a file that is
        // there (the agent's check came before, and a file may have
        // appeared since).
        const opts = { newFile: overwrite === false };
        // Loaded on first export, not at startup.
        const { exportDocx, exportEpub, exportHtml, exportPdf } = await import(
          "../../lib/export"
        );
        if (format === "pdf") {
          await exportPdf(title);
        } else if (format === "docx") {
          await exportDocx(title, outputPath, opts);
        } else if (format === "epub") {
          await exportEpub(title, outputPath, opts);
        } else {
          await exportHtml(title, outputPath, opts);
        }
        await replyToExport(editId, null);
      } catch (err) {
        const errStr = errorText(err);
        // A failed write was toasted by the export already.
        if (!(err instanceof ShownExportError))
          toast.error(`MCP export failed: ${errStr}`);
        await replyToExport(
          editId,
          errStr === READ_VIEW_REQUIRED
            ? NOT_IN_READ_VIEW
            : `Export failed in the app: ${errStr}`,
        );
      }
    } else {
      // Open the dialog with the format pre-selected.
      useUiStore.getState().openExport(format);
    }
  });
}

/**
 * Report a headless export to the IPC `/export` request waiting on
 * `mcp_edit_result` (`error` null once the file is written). Nothing waits
 * when there is no `editId`.
 */
async function replyToExport(
  editId: string | undefined,
  error: string | null,
): Promise<void> {
  if (editId === undefined) return;
  await invoke("mcp_edit_result", {
    editId,
    ok: error === null,
    replaced: error === null ? 1 : 0,
    error,
  }).catch((e2) => {
    console.error("[mcp bridge] mcp_edit_result reply for export failed:", e2);
  });
}
