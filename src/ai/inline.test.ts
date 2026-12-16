// runInlineTransform: the contract both editors rely on. No provider means a
// typed NoProviderError (never an LLM call); a clean run returns the trimmed
// streamed text; abort and provider failures propagate so callers keep the
// original selection.

import { beforeEach, describe, expect, it, vi } from "vitest";

const reg = vi.hoisted(() => ({
  detectProvider: vi.fn(),
  runSelectionAction: vi.fn(),
}));
vi.mock("./registry", async (orig) => ({
  ...(await orig<typeof import("./registry")>()),
  detectProvider: reg.detectProvider,
  runSelectionAction: reg.runSelectionAction,
}));

import { NoProviderError, runInlineTransform } from "./inline";
import { NOOP_PROVIDER_ID } from "./registry";

const provider = { id: "ollama" };

beforeEach(() => {
  reg.detectProvider.mockReset();
  reg.runSelectionAction.mockReset();
});

describe("runInlineTransform", () => {
  it("throws NoProviderError when nothing is configured", async () => {
    reg.detectProvider.mockResolvedValue(null);
    await expect(
      runInlineTransform({ text: "x", actionId: "rewrite" }),
    ).rejects.toBeInstanceOf(NoProviderError);
    expect(reg.runSelectionAction).not.toHaveBeenCalled();
  });

  it("treats the no-op provider as no provider", async () => {
    reg.detectProvider.mockResolvedValue({ id: NOOP_PROVIDER_ID });
    await expect(
      runInlineTransform({ text: "x", actionId: "rewrite" }),
    ).rejects.toThrow("No AI provider is available.");
    expect(reg.runSelectionAction).not.toHaveBeenCalled();
  });

  it("concatenates deltas, reports each one, and trims the result", async () => {
    reg.detectProvider.mockResolvedValue(provider);
    reg.runSelectionAction.mockImplementation(async (_p, _m, onDelta) => {
      onDelta("\n Hel");
      onDelta("lo \n");
    });
    const seen: string[] = [];
    const out = await runInlineTransform({
      text: "hi",
      actionId: "rewrite",
      onDelta: (d) => seen.push(d),
    });
    expect(out).toBe("Hello");
    expect(seen).toEqual(["\n Hel", "lo \n"]);
  });

  it("sends the selected text to the provider and forwards the signal", async () => {
    reg.detectProvider.mockResolvedValue(provider);
    reg.runSelectionAction.mockResolvedValue(undefined);
    const ac = new AbortController();
    await runInlineTransform({
      text: "SELECTED TEXT",
      actionId: "rewrite",
      signal: ac.signal,
    });
    const [p, messages, , signal] = reg.runSelectionAction.mock.calls[0];
    expect(p).toBe(provider);
    expect(JSON.stringify(messages)).toContain("SELECTED TEXT");
    expect(signal).toBe(ac.signal);
  });

  it("propagates abort and provider errors instead of returning partial text", async () => {
    reg.detectProvider.mockResolvedValue(provider);
    reg.runSelectionAction.mockImplementation(async (_p, _m, onDelta) => {
      onDelta("partial");
      throw new DOMException("Aborted", "AbortError");
    });
    await expect(
      runInlineTransform({ text: "x", actionId: "rewrite" }),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
    reg.runSelectionAction.mockRejectedValue(new Error("boom"));
    await expect(
      runInlineTransform({ text: "x", actionId: "rewrite" }),
    ).rejects.toThrow("boom");
  });
});
