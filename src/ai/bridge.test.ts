// Behavior of the Tauri AI bridge: detection helpers fail safe, and streamed
// generation settles exactly once (done, error or abort) and cleans up.

import { beforeEach, describe, expect, it, vi } from "vitest";

type Payload = { requestId: string; delta?: string; error?: string };
const listeners = new Map<string, (e: { payload: Payload }) => void>();
const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (ch: string, cb: (e: { payload: Payload }) => void) => {
    listeners.set(ch, cb);
    return () => listeners.delete(ch);
  }),
}));
const tel = vi.hoisted(() => ({
  recordSuccess: vi.fn(),
  recordFailure: vi.fn(),
  recordAbort: vi.fn(),
}));
vi.mock("../lib/telemetry", () => tel);

import { useAIStore } from "../store/aiStore";
import {
  afmGenerateStream,
  aiGenerateStream,
  detectAfm,
  detectAnthropicKey,
  detectHostedToken,
  detectLocalInference,
  detectOfflineMode,
  detectOllama,
} from "./bridge";

const msgs = [{ role: "user" as const, content: "hi", id: "x", timestamp: 1 }] as never;

/** Emit an event for the request id the bridge passed to invoke. */
function emit(ch: string, extra: Partial<Payload> = {}) {
  const id = invokeMock.mock.calls.at(-1)?.[1].requestId as string;
  listeners.get(ch)?.({ payload: { requestId: id, ...extra } });
}
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  listeners.clear();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
  for (const f of Object.values(tel)) f.mockReset();
});

describe("detection helpers fail safe", () => {
  it("return null when the command throws", async () => {
    invokeMock.mockRejectedValue(new Error("no tauri"));
    expect(await detectOllama()).toBeNull();
    expect(await detectLocalInference()).toBeNull();
    expect(await detectAfm()).toBeNull();
  });

  it("offline mode fails closed: a failed check reports offline", async () => {
    invokeMock.mockRejectedValue(new Error("boom"));
    expect(await detectOfflineMode()).toBe(true);
  });

  it("offline mode is only false when Rust says exactly false", async () => {
    invokeMock.mockResolvedValue(false);
    expect(await detectOfflineMode()).toBe(false);
    invokeMock.mockResolvedValue("false");
    expect(await detectOfflineMode()).toBe(false);
  });

  it("reads keys from the store, null when unset", () => {
    useAIStore.setState({ apiKey: null, hostedToken: null });
    expect(detectAnthropicKey()).toBeNull();
    expect(detectHostedToken()).toBeNull();
    useAIStore.setState({ apiKey: "k", hostedToken: "t" });
    expect(detectAnthropicKey()).toBe("k");
    expect(detectHostedToken()).toBe("t");
  });
});

describe("aiGenerateStream", () => {
  it("forwards deltas for its own request only, then resolves on done", async () => {
    const got: string[] = [];
    const p = aiGenerateStream("ollama", "m", null, msgs, (d) => got.push(d));
    await tick();
    expect(invokeMock).toHaveBeenCalledWith(
      "ai_generate",
      expect.objectContaining({
        provider: "ollama",
        model: "m",
        apiKey: null,
        messages: [{ role: "user", content: "hi" }],
      }),
    );
    emit("ai://delta", { delta: "a" });
    listeners.get("ai://delta")?.({ payload: { requestId: "other", delta: "NO" } });
    emit("ai://delta", { delta: "b" });
    emit("ai://done");
    await p;
    expect(got).toEqual(["a", "b"]);
    expect(tel.recordSuccess).toHaveBeenCalledWith("ollama", 1, expect.any(Number));
    expect(listeners.size).toBe(0);
  });

  it("rejects with the Rust error and records a failure", async () => {
    const p = aiGenerateStream("anthropic", "m", "k", msgs, () => {});
    await tick();
    emit("ai://error", { error: "rate limited" });
    await expect(p).rejects.toThrow("rate limited");
    expect(tel.recordFailure).toHaveBeenCalledWith("anthropic", 2);
    expect(listeners.size).toBe(0);
  });

  it("rejects when invoke itself fails", async () => {
    invokeMock.mockRejectedValue("denied");
    await expect(aiGenerateStream("hosted", "m", "t", msgs, () => {})).rejects.toThrow(
      "denied",
    );
    expect(tel.recordFailure).toHaveBeenCalledWith("hosted", 3);
    expect(listeners.size).toBe(0);
  });

  it("abort rejects with AbortError and stops forwarding deltas", async () => {
    const ac = new AbortController();
    const got: string[] = [];
    const p = aiGenerateStream(
      "ollama",
      "m",
      null,
      msgs,
      (d) => got.push(d),
      ac.signal,
    );
    await tick();
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(tel.recordAbort).toHaveBeenCalledTimes(1);
    expect(got).toEqual([]);
    expect(listeners.size).toBe(0);
  });

  it("an already-aborted signal never starts generation", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      aiGenerateStream("ollama", "m", null, msgs, () => {}, ac.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(invokeMock).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it("an abort after completion is not counted as an abort", async () => {
    const ac = new AbortController();
    const p = aiGenerateStream("ollama", "m", null, msgs, () => {}, ac.signal);
    await tick();
    emit("ai://done");
    await p;
    ac.abort();
    expect(tel.recordAbort).not.toHaveBeenCalled();
    expect(tel.recordSuccess).toHaveBeenCalledTimes(1);
  });

  it("an invoke failure after abort is not double counted", async () => {
    const ac = new AbortController();
    let fail!: (e: unknown) => void;
    invokeMock.mockReturnValue(new Promise((_, r) => (fail = r)));
    const p = aiGenerateStream("ollama", "m", null, msgs, () => {}, ac.signal);
    await tick();
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    fail(new Error("late"));
    await tick();
    expect(tel.recordFailure).not.toHaveBeenCalled();
    expect(tel.recordAbort).toHaveBeenCalledTimes(1);
  });
});

describe("afmGenerateStream", () => {
  it("uses the on-device command and tier 0", async () => {
    const p = afmGenerateStream(msgs, () => {});
    await tick();
    expect(invokeMock).toHaveBeenCalledWith(
      "afm_generate",
      expect.objectContaining({ messages: [{ role: "user", content: "hi" }] }),
    );
    emit("ai://done");
    await p;
    expect(tel.recordSuccess).toHaveBeenCalledWith("apple-fm", 0, expect.any(Number));
  });
});
