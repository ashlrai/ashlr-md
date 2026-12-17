/**
 * reply.ts — one implementation of each reply a `mcp://…` handler sends back
 * to the IPC round-trip waiting on it.
 *
 * Three channels exist: `mcp_edit_result` (open/present/set-content/edit/
 * export), `mcp_stream_edit_preview`, and `mcp_stream_edit_apply_result`.
 * Every send is best-effort — a failed reply is logged, never thrown — so a
 * handler cannot leave the agent waiting on a promise that already resolved.
 */

import { invoke } from "@tauri-apps/api/core";
import type { StreamEditCandidateResult } from "./types";

/**
 * The explicit form of a `mcp_edit_result` reply: the find/replace edits
 * report the real replacement count, so `ok` and `replaced` are set apart.
 */
export interface EditResultReply {
  editId?: string;
  ok: boolean;
  replaced: number;
  error: string | null;
}

/** A `mcp_stream_edit_preview` reply: the diff, or the candidates, or a refusal. */
export interface StreamPreviewReply {
  editId: string;
  ok: boolean;
  diff: string;
  candidates: StreamEditCandidateResult[] | null;
  /** Occurrence count; omitted when the window never searched the document. */
  matchCount?: number;
  previewLines: number;
  error: string | null;
}

/** A `mcp_stream_edit_apply_result` reply. */
export interface StreamApplyReply {
  editId: string;
  ok: boolean;
  replaced: number;
  matchIndex: number;
  /** Occurrence count a refusal carries; omitted when nothing was searched. */
  matchCount?: number;
  error: string | null;
}

/**
 * Send `reply` on `mcp_edit_result`. A payload with no `editId` has nobody
 * waiting (a review opening its file, a UI-driven export), so a failure is
 * only logged.
 */
export async function replyEditResult(
  what: string,
  reply: EditResultReply,
): Promise<void> {
  if (reply.editId === undefined) {
    if (reply.error !== null) console.warn(`[mcp bridge] ${what} failed:`, reply.error);
    return;
  }
  await invoke("mcp_edit_result", { ...reply }).catch((e2) => {
    console.error(`[mcp bridge] mcp_edit_result reply for ${what} failed:`, e2);
  });
}

/**
 * `replyEditResult` for the handlers where `error === null` means "ok, one
 * replacement" (open, present, set-content, export, an applied preview).
 */
export async function replyEditOutcome(
  what: string,
  editId: string | undefined,
  error: string | null,
): Promise<void> {
  await replyEditResult(what, {
    editId,
    ok: error === null,
    replaced: error === null ? 1 : 0,
    error,
  });
}

/** Send `reply` on `mcp_stream_edit_preview`. */
export async function replyStreamEditPreview(reply: StreamPreviewReply): Promise<void> {
  // `matchCount` absent, not undefined: a refusal that never searched sends
  // no count (a key worth undefined would still serialize).
  const { matchCount, ...rest } = reply;
  const args = matchCount === undefined ? rest : { ...rest, matchCount };
  await invoke("mcp_stream_edit_preview", args).catch(() => {
    /* non-fatal */
  });
}

/** Send `reply` on `mcp_stream_edit_apply_result`. */
export async function replyStreamEditApplyResult(
  reply: StreamApplyReply,
): Promise<void> {
  // `matchCount` absent, not undefined: a refusal that never searched sends
  // no count (a key worth undefined would still serialize).
  const { matchCount, ...rest } = reply;
  const args = matchCount === undefined ? rest : { ...rest, matchCount };
  await invoke("mcp_stream_edit_apply_result", args).catch(() => {
    /* non-fatal */
  });
}
