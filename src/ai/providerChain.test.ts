// Behavior tests for the AI provider chain in registry.ts: which provider
// detectProvider() picks, and what each picked provider streams back from
// generate(). The Tauri IPC seam (./bridge) is mocked; registry.test.ts
// already covers the hosted (Tier 3) SSE provider, so this file covers the
// local-inference, Apple FM, Ollama and Anthropic tiers and the NoOp fallback.

import { beforeEach, describe, expect, it, vi } from "vitest";

type Delta = (d: string) => void;

const bridge = vi.hoisted(() => ({
  detectLocalInference: vi.fn(),
  detectAfm: vi.fn(),
  detectOllama: vi.fn(),
  detectOfflineMode: vi.fn(),
  anthropicEnvKeyStatus: vi.fn(),
  detectAnthropicKey: vi.fn(),
  detectHostedToken: vi.fn(),
  aiGenerateStream: vi.fn(),
  afmGenerateStream: vi.fn(),
}));

vi.mock("./bridge", () => bridge);

import { noProviderAnswer } from "./errors";
import {
  ANTHROPIC_MODEL,
  detectProvider,
  getCachedProvider,
  NOOP_PROVIDER_ID,
  OFFLINE_MESSAGE,
  runSelectionAction,
} from "./registry";
import type { AIMessage, AIProvider } from "./types";

const MESSAGES: AIMessage[] = [{ role: "user", content: "Summarize this" }];

/** Nothing is available unless a test says otherwise. */
function nothingAvailable() {
  bridge.detectLocalInference.mockResolvedValue(null);
  bridge.detectAfm.mockResolvedValue(null);
  bridge.detectOllama.mockResolvedValue(null);
  bridge.detectOfflineMode.mockResolvedValue(false);
  bridge.anthropicEnvKeyStatus.mockResolvedValue(null);
  bridge.detectAnthropicKey.mockReturnValue(null);
  bridge.detectHostedToken.mockReturnValue(null);
}

/** A stream that emits `deltas` (one per macrotask) and then settles. */
function streaming(deltas: string[], fail?: Error) {
  return async (...args: unknown[]) => {
    const onDelta = args.find((a) => typeof a === "function") as Delta;
    for (const d of deltas) {
      await new Promise((r) => setTimeout(r, 0));
      onDelta(d);
    }
    if (fail) throw fail;
  };
}

async function collect(provider: AIProvider, signal?: AbortSignal): Promise<string[]> {
  const out: string[] = [];
  for await (const d of provider.generate(MESSAGES, { signal })) out.push(d);
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  nothingAvailable();
});

describe("detectProvider: chain order", () => {
  it("falls back to the NoOp provider, whose answer explains how to set up AI", async () => {
    const p = await detectProvider();
    expect(p.id).toBe(NOOP_PROVIDER_ID);
    expect(getCachedProvider()).toBe(p);
    expect(await collect(p)).toEqual([noProviderAnswer()]);
  });

  it("prefers an explicitly configured local server over every other tier", async () => {
    bridge.detectLocalInference.mockResolvedValue({
      model: "qwen3:8b",
      loopback: true,
      offline: false,
    });
    bridge.detectAfm.mockResolvedValue("Apple FM");
    bridge.detectOllama.mockResolvedValue("llama3");
    bridge.detectAnthropicKey.mockReturnValue("sk-test");
    const p = await detectProvider();
    expect(p.id).toBe("local-inference");
    expect(p.capabilities).toMatchObject({
      tier: 1,
      modelName: "qwen3:8b",
      isLocal: true,
      isFree: true,
    });
  });

  it("reports a remote local-inference server as not local", async () => {
    bridge.detectLocalInference.mockResolvedValue({
      model: "m",
      loopback: false,
      offline: false,
    });
    const p = await detectProvider();
    expect(p.id).toBe("local-inference");
    expect(p.capabilities.isLocal).toBe(false);
  });

  it("never routes offline mode at a non-loopback local server", async () => {
    bridge.detectLocalInference.mockResolvedValue({
      model: "m",
      loopback: false,
      offline: true,
    });
    bridge.detectOfflineMode.mockResolvedValue(true);
    bridge.detectAnthropicKey.mockReturnValue("sk-test");
    const p = await detectProvider();
    // Offline also rules out Anthropic and hosted, so nothing is left.
    expect(p.id).toBe(NOOP_PROVIDER_ID);
  });

  it("picks Apple Foundation Models before Ollama and names the detected model", async () => {
    bridge.detectAfm.mockResolvedValue("Apple Intelligence 3B");
    bridge.detectOllama.mockResolvedValue("llama3");
    const p = await detectProvider();
    expect(p.id).toBe("apple-fm");
    expect(p.capabilities).toMatchObject({
      tier: 0,
      modelName: "Apple Intelligence 3B",
      isLocal: true,
    });
  });

  it("picks Ollama with the model Rust selected", async () => {
    bridge.detectOllama.mockResolvedValue("llama3.2:3b");
    bridge.detectAnthropicKey.mockReturnValue("sk-test");
    const p = await detectProvider();
    expect(p.id).toBe("ollama");
    expect(p.capabilities.modelName).toBe("llama3.2:3b");
  });

  it("skips a tier whose detection throws and keeps walking the chain", async () => {
    bridge.detectLocalInference.mockRejectedValue(new Error("ipc down"));
    bridge.detectAfm.mockRejectedValue(new Error("sidecar missing"));
    bridge.detectOllama.mockResolvedValue("llama3");
    expect((await detectProvider()).id).toBe("ollama");
  });

  it("uses Anthropic with a Settings key, and not in offline mode", async () => {
    bridge.detectAnthropicKey.mockReturnValue("sk-test");
    const p = await detectProvider();
    expect(p.id).toBe("anthropic");
    expect(p.capabilities).toMatchObject({
      tier: 2,
      modelName: ANTHROPIC_MODEL,
      isLocal: false,
      isFree: false,
    });

    bridge.detectOfflineMode.mockResolvedValue(true);
    expect((await detectProvider()).id).toBe(NOOP_PROVIDER_ID);
  });

  it("with the environment-key opt-in, only a usable env key counts", async () => {
    bridge.detectAnthropicKey.mockReturnValue("sk-settings");
    bridge.anthropicEnvKeyStatus.mockResolvedValue({ enabled: true, usable: false });
    expect((await detectProvider()).id).toBe(NOOP_PROVIDER_ID);

    bridge.detectAnthropicKey.mockReturnValue(null);
    bridge.anthropicEnvKeyStatus.mockResolvedValue({ enabled: true, usable: true });
    expect((await detectProvider()).id).toBe("anthropic");
  });
});

describe("local providers: generate()", () => {
  it("local-inference streams every delta in order through aiGenerateStream", async () => {
    bridge.detectLocalInference.mockResolvedValue({
      model: "qwen3:8b",
      loopback: true,
      offline: false,
    });
    bridge.aiGenerateStream.mockImplementation(streaming(["Hel", "lo", "!"]));
    const p = await detectProvider();
    const signal = new AbortController().signal;
    expect(await collect(p, signal)).toEqual(["Hel", "lo", "!"]);
    // No key ever goes to a local server.
    expect(bridge.aiGenerateStream).toHaveBeenCalledWith(
      "local-inference",
      "qwen3:8b",
      null,
      MESSAGES,
      expect.any(Function),
      signal,
    );
  });

  it("Ollama streams deltas with the detected model and no key", async () => {
    bridge.detectOllama.mockResolvedValue("llama3");
    bridge.aiGenerateStream.mockImplementation(streaming(["a", "b"]));
    const p = await detectProvider();
    expect(await collect(p)).toEqual(["a", "b"]);
    expect(bridge.aiGenerateStream.mock.calls[0].slice(0, 3)).toEqual([
      "ollama",
      "llama3",
      null,
    ]);
  });

  it("Apple FM streams deltas from the sidecar", async () => {
    bridge.detectAfm.mockResolvedValue("Apple FM");
    bridge.afmGenerateStream.mockImplementation(streaming(["on", "-device"]));
    const p = await detectProvider();
    expect(await collect(p)).toEqual(["on", "-device"]);
    expect(bridge.afmGenerateStream).toHaveBeenCalledWith(
      MESSAGES,
      expect.any(Function),
      undefined,
    );
  });

  it("delivers deltas emitted synchronously before the stream settles", async () => {
    bridge.detectOllama.mockResolvedValue("llama3");
    bridge.aiGenerateStream.mockImplementation(async (...args: unknown[]) => {
      const onDelta = args[4] as Delta;
      onDelta("one");
      onDelta("two");
      onDelta("three");
    });
    expect(await collect(await detectProvider())).toEqual(["one", "two", "three"]);
  });

  it("yields the deltas that arrived, then throws the stream's error", async () => {
    bridge.detectOllama.mockResolvedValue("llama3");
    bridge.aiGenerateStream.mockImplementation(
      streaming(["partial"], new Error("Ollama: connection reset")),
    );
    const p = await detectProvider();
    const got: string[] = [];
    await expect(async () => {
      for await (const d of p.generate(MESSAGES, {})) got.push(d);
    }).rejects.toThrow("Ollama: connection reset");
    expect(got).toEqual(["partial"]);
  });

  it("wraps a non-Error rejection in an Error", async () => {
    bridge.detectAfm.mockResolvedValue("Apple FM");
    bridge.afmGenerateStream.mockRejectedValue("sidecar exited");
    const p = await detectProvider();
    await expect(collect(p)).rejects.toThrow("sidecar exited");
  });
});

describe("Anthropic: generate()", () => {
  async function anthropic(): Promise<AIProvider> {
    bridge.detectAnthropicKey.mockReturnValue("sk-test");
    const p = await detectProvider();
    expect(p.id).toBe("anthropic");
    return p;
  }

  it("streams with the Settings key and the default model", async () => {
    const p = await anthropic();
    bridge.aiGenerateStream.mockImplementation(streaming(["Hi"]));
    expect(await collect(p)).toEqual(["Hi"]);
    expect(bridge.aiGenerateStream.mock.calls[0].slice(0, 3)).toEqual([
      "anthropic",
      ANTHROPIC_MODEL,
      "sk-test",
    ]);
  });

  it("re-reads the key per request: a key removed after detection is refused", async () => {
    const p = await anthropic();
    bridge.detectAnthropicKey.mockReturnValue(null);
    await expect(collect(p)).rejects.toThrow("no API key configured");
    expect(bridge.aiGenerateStream).not.toHaveBeenCalled();
  });

  it("sends nothing once offline mode is on", async () => {
    const p = await anthropic();
    bridge.detectOfflineMode.mockResolvedValue(true);
    await expect(collect(p)).rejects.toThrow(OFFLINE_MESSAGE);
    expect(bridge.aiGenerateStream).not.toHaveBeenCalled();
  });

  it("with the env opt-in, sends no key from the webview", async () => {
    const p = await anthropic();
    bridge.anthropicEnvKeyStatus.mockResolvedValue({ enabled: true, usable: true });
    bridge.aiGenerateStream.mockImplementation(streaming(["ok"]));
    expect(await collect(p)).toEqual(["ok"]);
    expect(bridge.aiGenerateStream.mock.calls[0][2]).toBeNull();
  });

  it("with an unusable env key, surfaces the reason and sends nothing", async () => {
    const p = await anthropic();
    bridge.anthropicEnvKeyStatus.mockResolvedValue({
      enabled: true,
      usable: false,
      problem: "ANTHROPIC_API_KEY is empty",
    });
    await expect(collect(p)).rejects.toThrow("ANTHROPIC_API_KEY is empty");
    bridge.anthropicEnvKeyStatus.mockResolvedValue({ enabled: true, usable: false });
    await expect(collect(p)).rejects.toThrow("ANTHROPIC_API_KEY cannot be used");
    expect(bridge.aiGenerateStream).not.toHaveBeenCalled();
  });
});

describe("runSelectionAction", () => {
  it("forwards every delta and the abort signal to the provider", async () => {
    bridge.detectOllama.mockResolvedValue("llama3");
    bridge.aiGenerateStream.mockImplementation(streaming(["x", "y"]));
    const p = await detectProvider();
    const onDelta = vi.fn();
    const ctrl = new AbortController();
    await runSelectionAction(p, MESSAGES, onDelta, ctrl.signal);
    expect(onDelta.mock.calls).toEqual([["x"], ["y"]]);
    expect(bridge.aiGenerateStream.mock.calls[0][5]).toBe(ctrl.signal);
  });
});
