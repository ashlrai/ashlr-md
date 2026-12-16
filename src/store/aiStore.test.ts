import { beforeEach, describe, expect, it, vi } from "vitest";
import { getStoredState } from "../test-setup";

// Mock the Tauri bridge so the store runs in plain Node/happy-dom.
const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import type { AICapabilities } from "../ai/types";
import { useAIStore } from "./aiStore";

const CAPS: AICapabilities = {
  tier: 1,
  modelName: "llama3.2",
  isLocal: true,
  isFree: true,
  streaming: true,
};

function reset() {
  useAIStore.setState({
    open: false,
    provider: null,
    providerId: null,
    messages: [],
    busy: false,
    apiKey: null,
    hostedToken: null,
    preferredTier: null,
    libraryScope: false,
  });
}

describe("aiStore", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    reset();
  });

  // ── Panel open/close ────────────────────────────────────────────────────

  it("toggle flips open state", () => {
    expect(useAIStore.getState().open).toBe(false);
    useAIStore.getState().toggle();
    expect(useAIStore.getState().open).toBe(true);
    useAIStore.getState().toggle();
    expect(useAIStore.getState().open).toBe(false);
  });

  it("open_() and close() set open unconditionally", () => {
    useAIStore.getState().open_();
    expect(useAIStore.getState().open).toBe(true);
    useAIStore.getState().close();
    expect(useAIStore.getState().open).toBe(false);
  });

  // ── Provider detection caching ──────────────────────────────────────────

  it("setProvider stores id and capabilities", () => {
    useAIStore.getState().setProvider("ollama", CAPS);
    const s = useAIStore.getState();
    expect(s.providerId).toBe("ollama");
    expect(s.provider).toEqual(CAPS);
  });

  it("clearProvider resets id and capabilities to null", () => {
    useAIStore.getState().setProvider("ollama", CAPS);
    useAIStore.getState().clearProvider();
    const s = useAIStore.getState();
    expect(s.providerId).toBeNull();
    expect(s.provider).toBeNull();
  });

  // ── Chat history ────────────────────────────────────────────────────────

  it("pushMessage appends with an id and timestamp", () => {
    const before = Date.now();
    const msg = useAIStore.getState().pushMessage({ role: "user", content: "hello" });
    const s = useAIStore.getState();
    expect(s.messages).toHaveLength(1);
    expect(msg.id).toBeTruthy();
    expect(msg.content).toBe("hello");
    expect(msg.timestamp).toBeGreaterThanOrEqual(before);
  });

  it("clearMessages empties the transcript", () => {
    useAIStore.getState().pushMessage({ role: "user", content: "a" });
    useAIStore.getState().pushMessage({ role: "assistant", content: "b" });
    useAIStore.getState().clearMessages();
    expect(useAIStore.getState().messages).toHaveLength(0);
  });

  it("updateLastAssistantMessage appends delta to streaming message", () => {
    useAIStore
      .getState()
      .pushMessage({ role: "assistant", content: "Hi", streaming: true });
    useAIStore.getState().updateLastAssistantMessage(" there");
    const msgs = useAIStore.getState().messages;
    expect(msgs[0].content).toBe("Hi there");
    expect(msgs[0].streaming).toBe(true);
  });

  it("finalizeLastAssistantMessage clears streaming flag", () => {
    useAIStore
      .getState()
      .pushMessage({ role: "assistant", content: "done", streaming: true });
    useAIStore.getState().finalizeLastAssistantMessage();
    expect(useAIStore.getState().messages[0].streaming).toBe(false);
  });

  // ── API key lifecycle ───────────────────────────────────────────────────

  it("setApiKey stores key in memory and calls keychain invoke", () => {
    invokeMock.mockResolvedValue(undefined);
    useAIStore.getState().setApiKey("sk-test-key");
    expect(useAIStore.getState().apiKey).toBe("sk-test-key");
    expect(invokeMock).toHaveBeenCalledWith("set_ai_key", {
      account: "anthropic",
      key: "sk-test-key",
    });
  });

  it("setApiKey(null) calls delete_ai_key", () => {
    invokeMock.mockResolvedValue(undefined);
    useAIStore.getState().setApiKey("sk-key");
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    useAIStore.getState().setApiKey(null);
    expect(useAIStore.getState().apiKey).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith("delete_ai_key", { account: "anthropic" });
  });

  it("loadApiKey reads key from keychain and stores in memory", async () => {
    invokeMock.mockResolvedValue("sk-from-keychain");
    await useAIStore.getState().loadApiKey();
    expect(useAIStore.getState().apiKey).toBe("sk-from-keychain");
    expect(invokeMock).toHaveBeenCalledWith("get_ai_key", { account: "anthropic" });
  });

  it("loadApiKey migrates legacy plaintext key from localStorage to keychain", async () => {
    // Plant a legacy key in localStorage (old blob format).
    localStorage.setItem(
      "mdopener-ai",
      JSON.stringify({ state: { apiKey: "sk-legacy" } }),
    );
    invokeMock.mockResolvedValue(undefined); // set_ai_key succeeds
    await useAIStore.getState().loadApiKey();
    expect(useAIStore.getState().apiKey).toBe("sk-legacy");
    // After migration the plaintext key is stripped from localStorage.
    const blob = getStoredState<{ apiKey?: string }>("mdopener-ai");
    expect(blob?.state?.apiKey).toBeUndefined();
  });

  it("a legacy key the keychain refuses stays in localStorage for the next launch", async () => {
    // The plaintext key is the only copy until the keychain holds it.
    localStorage.setItem(
      "mdopener-ai",
      JSON.stringify({ state: { apiKey: "sk-legacy", preferredTier: 2 } }),
    );
    invokeMock.mockRejectedValue(new Error("keychain locked"));
    await useAIStore.getState().loadApiKey();
    expect(useAIStore.getState().apiKey).toBe("sk-legacy");
    expect(getStoredState<{ apiKey?: string }>("mdopener-ai")?.state.apiKey).toBe(
      "sk-legacy",
    );

    // Using the app meanwhile (every change rewrites the blob) keeps it too.
    useAIStore.getState().toggle();
    useAIStore.getState().setPreferredTier(1);
    expect(getStoredState<{ apiKey?: string }>("mdopener-ai")?.state.apiKey).toBe(
      "sk-legacy",
    );

    // The next launch finds it, and a keychain that now works takes it over.
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    await useAIStore.getState().loadApiKey();
    expect(invokeMock).toHaveBeenCalledWith("set_ai_key", {
      account: "anthropic",
      key: "sk-legacy",
    });
    expect(
      getStoredState<{ apiKey?: string }>("mdopener-ai")?.state.apiKey,
    ).toBeUndefined();
    useAIStore.getState().toggle();
    expect(localStorage.getItem("mdopener-ai")).not.toContain("sk-legacy");
  });

  it("a legacy key survives changes made before it is migrated", async () => {
    localStorage.setItem(
      "mdopener-ai",
      JSON.stringify({ state: { apiKey: "sk-legacy" } }),
    );
    // Startup work (provider detection, a restored preference) writes first.
    useAIStore.getState().setProvider("ollama", CAPS);
    invokeMock.mockResolvedValue(undefined);
    await useAIStore.getState().loadApiKey();
    expect(useAIStore.getState().apiKey).toBe("sk-legacy");
    expect(invokeMock).toHaveBeenCalledWith("set_ai_key", {
      account: "anthropic",
      key: "sk-legacy",
    });
  });

  it("a key set or removed by the user replaces a legacy key that has not migrated", async () => {
    localStorage.setItem(
      "mdopener-ai",
      JSON.stringify({ state: { apiKey: "sk-legacy" } }),
    );
    invokeMock.mockRejectedValue(new Error("keychain locked"));
    await useAIStore.getState().loadApiKey();
    useAIStore.getState().setApiKey(null);
    expect(localStorage.getItem("mdopener-ai")).not.toContain("sk-legacy");
    // The next launch does not bring the removed key back.
    await useAIStore.getState().loadApiKey();
    expect(useAIStore.getState().apiKey).toBeNull();
  });

  it("loadApiKey reads the keychain when the stored blob is not JSON", async () => {
    localStorage.setItem("mdopener-ai", "{not json");
    invokeMock.mockResolvedValue("sk-from-keychain");
    await useAIStore.getState().loadApiKey();
    expect(useAIStore.getState().apiKey).toBe("sk-from-keychain");
  });

  it("loadApiKey and loadHostedToken leave the store alone when the keychain is unavailable", async () => {
    invokeMock.mockRejectedValue(new Error("no keychain"));
    await expect(useAIStore.getState().loadApiKey()).resolves.toBeUndefined();
    await expect(useAIStore.getState().loadHostedToken()).resolves.toBeUndefined();
    expect(useAIStore.getState().apiKey).toBeNull();
    expect(useAIStore.getState().hostedToken).toBeNull();
  });

  it("an empty keychain does not erase a key entered this session", async () => {
    invokeMock.mockResolvedValue(undefined);
    useAIStore.getState().setApiKey("sk-typed");
    invokeMock.mockResolvedValue(null);
    await useAIStore.getState().loadApiKey();
    expect(useAIStore.getState().apiKey).toBe("sk-typed");
  });

  it("setApiKey keeps the key for this session when the keychain refuses it", async () => {
    invokeMock.mockRejectedValue(new Error("keychain locked"));
    useAIStore.getState().setApiKey("sk-session");
    await Promise.resolve();
    expect(useAIStore.getState().apiKey).toBe("sk-session");
  });

  it("setHostedToken stores and removes the token under its own keychain account", async () => {
    invokeMock.mockResolvedValue(undefined);
    useAIStore.getState().setHostedToken("tok-1");
    expect(useAIStore.getState().hostedToken).toBe("tok-1");
    expect(invokeMock).toHaveBeenCalledWith("set_ai_key", {
      account: "hosted",
      key: "tok-1",
    });
    useAIStore.getState().setHostedToken(null);
    expect(useAIStore.getState().hostedToken).toBeNull();
    expect(invokeMock).toHaveBeenLastCalledWith("delete_ai_key", { account: "hosted" });

    // A refusing keychain is not an unhandled rejection.
    invokeMock.mockRejectedValue(new Error("keychain locked"));
    useAIStore.getState().setHostedToken("tok-2");
    useAIStore.getState().setHostedToken(null);
    await Promise.resolve();
    expect(useAIStore.getState().hostedToken).toBeNull();
  });

  it("neither secret is ever written to localStorage", () => {
    invokeMock.mockResolvedValue(undefined);
    useAIStore.getState().setApiKey("sk-secret-key");
    useAIStore.getState().setHostedToken("tok-secret");
    useAIStore.getState().setPreferredTier(3);
    useAIStore.getState().setLibraryScope(true);
    const raw = localStorage.getItem("mdopener-ai") ?? "";
    expect(raw).not.toContain("sk-secret-key");
    expect(raw).not.toContain("tok-secret");
    // The preferences are what is kept.
    expect(getStoredState("mdopener-ai")?.state).toEqual({
      preferredTier: 3,
      libraryScope: true,
    });
  });

  // ── A generation that fails, is stopped, or is retried ─────────────────

  it("a delta with no reply in progress starts one", () => {
    useAIStore.getState().pushMessage({ role: "user", content: "q" });
    useAIStore.getState().pushMessage({ role: "assistant", content: "old" });
    useAIStore.getState().updateLastAssistantMessage("new");
    const msgs = useAIStore.getState().messages;
    expect(msgs.map((m) => m.content)).toEqual(["q", "old", "new"]);
    expect(msgs[2]).toMatchObject({ role: "assistant", streaming: true });
    expect(msgs[2].id).not.toBe(msgs[1].id);
  });

  it("a failure is attached to the reply in progress, apart from its text", () => {
    const store = useAIStore.getState();
    store.pushMessage({ role: "assistant", content: "earlier answer" });
    store.pushMessage({ role: "user", content: "q" });
    store.pushMessage({ role: "assistant", content: "partial", streaming: true });
    const error = { message: "The model is not reachable.", detail: "ECONNREFUSED" };
    store.failLastAssistantMessage(error as never);
    const msgs = useAIStore.getState().messages;
    expect(msgs[2].error).toEqual(error);
    // The text sent back to the model on the next turn is untouched.
    expect(msgs[2].content).toBe("partial");
    expect(msgs[0].error).toBeUndefined();
  });

  it("Stop marks the reply in progress and no finished one", () => {
    const store = useAIStore.getState();
    store.pushMessage({ role: "assistant", content: "finished" });
    store.pushMessage({ role: "assistant", content: "half", streaming: true });
    store.stopLastAssistantMessage();
    const msgs = useAIStore.getState().messages;
    expect(msgs[1].stopped).toBe(true);
    expect(msgs[1].content).toBe("half");
    expect(msgs[0].stopped).toBeUndefined();
  });

  it("with no reply in progress, finishing, failing and stopping change nothing", () => {
    const store = useAIStore.getState();
    store.pushMessage({ role: "user", content: "q" });
    store.pushMessage({ role: "assistant", content: "a" });
    const before = useAIStore.getState().messages;
    store.finalizeLastAssistantMessage();
    store.failLastAssistantMessage({ message: "x" } as never);
    store.stopLastAssistantMessage();
    expect(useAIStore.getState().messages).toEqual(before);
  });

  it("a retry replaces a failed reply and nothing else", () => {
    const store = useAIStore.getState();
    store.pushMessage({ role: "user", content: "q" });
    store.pushMessage({ role: "assistant", content: "a" });
    // The last message is a good answer: kept.
    store.dropFailedAssistantMessage();
    expect(useAIStore.getState().messages).toHaveLength(2);

    store.pushMessage({ role: "user", content: "q2" });
    // The last message is the user's: kept.
    store.dropFailedAssistantMessage();
    expect(useAIStore.getState().messages).toHaveLength(3);

    store.pushMessage({ role: "assistant", content: "", streaming: true });
    store.failLastAssistantMessage({ message: "Rate limited." } as never);
    store.finalizeLastAssistantMessage();
    store.dropFailedAssistantMessage();
    expect(useAIStore.getState().messages.map((m) => m.content)).toEqual([
      "q",
      "a",
      "q2",
    ]);

    // An empty transcript is left alone.
    store.clearMessages();
    store.dropFailedAssistantMessage();
    expect(useAIStore.getState().messages).toEqual([]);
  });

  // ── Preferences ────────────────────────────────────────────────────────

  it("setPreferredTier persists the tier preference", () => {
    useAIStore.getState().setPreferredTier(2);
    expect(useAIStore.getState().preferredTier).toBe(2);
  });

  it("setLibraryScope toggles the grounding flag", () => {
    expect(useAIStore.getState().libraryScope).toBe(false);
    useAIStore.getState().setLibraryScope(true);
    expect(useAIStore.getState().libraryScope).toBe(true);
  });
});
