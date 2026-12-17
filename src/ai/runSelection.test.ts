/**
 * runSelectionTurn: one sidebar chat turn as the selection popover and the
 * external-change banner run it. Behavior: the reply streams into one
 * assistant message; a Stop marks it stopped, a provider failure records the
 * described error on it; busy and the abort controller are always cleared.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { useAIStore } from "../store/aiStore";
import { runSelectionTurn } from "./runSelection";
import type { AIMessage, AIProvider } from "./types";

const MESSAGES: AIMessage[] = [{ role: "user", content: "tighten this" }];

function providerOf(
  generate: (
    messages: AIMessage[],
    opts?: { signal?: AbortSignal },
  ) => AsyncIterable<string>,
): AIProvider {
  return { generate } as unknown as AIProvider;
}

function lastMessage() {
  return useAIStore.getState().messages.at(-1);
}

beforeEach(() => {
  useAIStore.setState({ messages: [], busy: false, abortController: null });
});

describe("runSelectionTurn", () => {
  it("streams the reply into a single finished assistant message", async () => {
    let seen: AIMessage[] = [];
    let busyWhileStreaming: boolean | null = null;
    const provider = providerOf(async function* (messages) {
      seen = messages;
      yield "Hello";
      busyWhileStreaming = useAIStore.getState().busy;
      yield ", world";
    });

    await runSelectionTurn(provider, MESSAGES);

    expect(seen).toEqual(MESSAGES);
    expect(busyWhileStreaming).toBe(true);
    const { messages, busy, abortController } = useAIStore.getState();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: "assistant",
      content: "Hello, world",
      streaming: false,
    });
    expect(messages[0].error).toBeUndefined();
    expect(messages[0].stopped).toBeUndefined();
    expect(busy).toBe(false);
    expect(abortController).toBeNull();
  });

  it("registers an abort controller the Stop button can fire, and marks the turn stopped", async () => {
    const provider = providerOf(async function* (_m, opts) {
      yield "partial";
      useAIStore.getState().abortController?.abort();
      if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      yield "never";
    });

    await runSelectionTurn(provider, MESSAGES);

    const msg = lastMessage();
    expect(msg).toMatchObject({ content: "partial", stopped: true, streaming: false });
    expect(msg?.error).toBeUndefined();
    expect(useAIStore.getState().busy).toBe(false);
    expect(useAIStore.getState().abortController).toBeNull();
  });

  it("records a provider failure on the message and never throws", async () => {
    const provider = providerOf(async function* () {
      yield "half";
      throw new Error("Anthropic error 401 Unauthorized: {}");
    });

    await expect(runSelectionTurn(provider, MESSAGES)).resolves.toBeUndefined();

    const msg = lastMessage();
    expect(msg?.content).toBe("half");
    expect(msg?.stopped).toBeUndefined();
    expect(msg?.streaming).toBe(false);
    expect(msg?.error?.message).toBeTruthy();
    expect(msg?.error?.detail).toContain("401");
    expect(useAIStore.getState().busy).toBe(false);
    expect(useAIStore.getState().abortController).toBeNull();
  });

  it("appends to an existing conversation instead of replacing it", async () => {
    useAIStore.getState().pushMessage({ role: "user", content: "earlier" });
    await runSelectionTurn(
      providerOf(async function* () {
        yield "ok";
      }),
      MESSAGES,
    );
    const { messages } = useAIStore.getState();
    expect(messages.map((m) => m.content)).toEqual(["earlier", "ok"]);
  });
});
