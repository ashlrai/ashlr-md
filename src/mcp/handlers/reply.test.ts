/**
 * reply.ts is the one place the mcp:// handlers answer the IPC round-trip
 * waiting on them. A reply never throws, and a refusal that searched nothing
 * sends no matchCount key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  replyEditOutcome,
  replyEditResult,
  replyStreamEditApplyResult,
  replyStreamEditPreview,
} from "./reply";

beforeEach(() => {
  vi.restoreAllMocks();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
});

describe("replyEditResult", () => {
  it("sends the reply on mcp_edit_result", async () => {
    await replyEditResult("mcp://edit", {
      editId: "e1",
      ok: true,
      replaced: 3,
      error: null,
    });
    expect(invokeMock).toHaveBeenCalledWith("mcp_edit_result", {
      editId: "e1",
      ok: true,
      replaced: 3,
      error: null,
    });
  });

  it("sends nothing without an editId, and warns only about a failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await replyEditResult("mcp://open", { ok: true, replaced: 1, error: null });
    expect(warn).not.toHaveBeenCalled();
    await replyEditResult("mcp://open", { ok: false, replaced: 0, error: "nope" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("does not throw when the reply itself fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    invokeMock.mockRejectedValue(new Error("ipc down"));
    await expect(
      replyEditResult("mcp://edit", {
        editId: "e",
        ok: true,
        replaced: 1,
        error: null,
      }),
    ).resolves.toBeUndefined();
  });
});

describe("replyEditOutcome", () => {
  it("answers ok with one replacement when there is no error", async () => {
    await replyEditOutcome("mcp://open", "e1", null);
    expect(invokeMock).toHaveBeenCalledWith("mcp_edit_result", {
      editId: "e1",
      ok: true,
      replaced: 1,
      error: null,
    });
  });

  it("answers not ok with zero replacements and the error", async () => {
    await replyEditOutcome("mcp://open", "e1", "file missing");
    expect(invokeMock).toHaveBeenCalledWith("mcp_edit_result", {
      editId: "e1",
      ok: false,
      replaced: 0,
      error: "file missing",
    });
  });
});

describe("stream edit replies", () => {
  const preview = {
    editId: "e1",
    ok: false,
    diff: "",
    candidates: null,
    previewLines: 0,
    error: "no match",
  };

  it("omits matchCount from a preview that never searched", async () => {
    await replyStreamEditPreview({ ...preview, matchCount: undefined });
    const args = invokeMock.mock.calls[0][1];
    expect(invokeMock.mock.calls[0][0]).toBe("mcp_stream_edit_preview");
    expect("matchCount" in args).toBe(false);
  });

  it("keeps a matchCount of zero on a preview", async () => {
    await replyStreamEditPreview({ ...preview, matchCount: 0 });
    expect(invokeMock.mock.calls[0][1].matchCount).toBe(0);
  });

  it("omits matchCount from an apply result that never searched, keeps a real one", async () => {
    const base = { editId: "e1", ok: false, replaced: 0, matchIndex: 0, error: "x" };
    await replyStreamEditApplyResult(base);
    await replyStreamEditApplyResult({ ...base, matchCount: 2 });
    expect(invokeMock.mock.calls[0][0]).toBe("mcp_stream_edit_apply_result");
    expect("matchCount" in invokeMock.mock.calls[0][1]).toBe(false);
    expect(invokeMock.mock.calls[1][1].matchCount).toBe(2);
  });

  it("swallows a failed send on both channels", async () => {
    invokeMock.mockRejectedValue(new Error("ipc down"));
    await expect(replyStreamEditPreview(preview)).resolves.toBeUndefined();
    await expect(
      replyStreamEditApplyResult({
        editId: "e",
        ok: true,
        replaced: 1,
        matchIndex: 0,
        error: null,
      }),
    ).resolves.toBeUndefined();
  });
});
