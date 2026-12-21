/**
 * Chatting in the AI sidebar: Enter sends and Shift+Enter or an IME Enter
 * does not, the model gets the open document and the earlier turns, the reply
 * streams into one assistant bubble, and the setup panel saves a trimmed key
 * and clears the field.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

type Msg = { role: string; content: string };
const mode = vi.hoisted(() => ({ provider: "fake" as "fake" | "noop" }));
const run = vi.hoisted(() =>
  vi.fn<(m: Msg[], onDelta: (d: string) => void) => Promise<void>>(),
);
vi.mock("../../ai/registry", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../ai/registry")>();
  const make = (id: string) => ({
    id,
    capabilities: { tier: 1, modelName: id },
    isAvailable: async () => true,
    async *generate() {},
  });
  const current = () => make(mode.provider === "noop" ? real.NOOP_PROVIDER_ID : "fake");
  return {
    ...real,
    detectProvider: vi.fn(async () => current()),
    getCachedProvider: () => current(),
    runSelectionAction: (_p: unknown, m: Msg[], onDelta: (d: string) => void) =>
      run(m, onDelta),
  };
});

import { useAIStore } from "../../store/aiStore";
import { useDocumentStore } from "../../store/documentStore";
import { AISidebar } from "./AISidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const input = () => host.querySelector<HTMLTextAreaElement>("textarea.ai-input")!;

async function type(el: HTMLTextAreaElement | HTMLInputElement, text: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function enter(init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(async () => {
    input().dispatchEvent(e);
  });
  return e;
}

const bubbles = () =>
  useAIStore.getState().messages.map((m) => [m.role, m.content] as const);

beforeEach(async () => {
  mode.provider = "fake";
  run.mockReset();
  useDocumentStore.setState({ content: "# Plan\n\nShip it." });
  useAIStore.setState({
    open: true,
    messages: [],
    busy: false,
    apiKey: null,
    libraryScope: false,
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("sending a chat message", () => {
  beforeEach(async () => {
    await act(async () => root.render(createElement(AISidebar)));
  });

  it("Enter sends it, streams the reply into one bubble and clears the box", async () => {
    run.mockImplementation(async (_m, onDelta) => {
      onDelta("Looks ");
      onDelta("good.");
    });
    await type(input(), "  Review this  ");
    const e = await enter();

    expect(e.defaultPrevented).toBe(true);
    expect(bubbles()).toEqual([
      ["user", "Review this"],
      ["assistant", "Looks good."],
    ]);
    expect(useAIStore.getState().busy).toBe(false);
    expect(input().value).toBe("");
  });

  it("gives the model the open document, then the conversation", async () => {
    run.mockResolvedValue(undefined);
    await type(input(), "What is left?");
    await enter();
    const [system, ...turns] = run.mock.calls[0][0];
    expect(system.role).toBe("system");
    expect(system.content).toContain("# Plan\n\nShip it.");
    expect(turns).toEqual([{ role: "user", content: "What is left?" }]);
  });

  it("tells the model when no document is open", async () => {
    useDocumentStore.setState({ content: "" });
    run.mockResolvedValue(undefined);
    await type(input(), "hi");
    await enter();
    expect(run.mock.calls[0][0][0].content).toContain("No document is currently open");
  });

  it("sends only the last 20 turns of a long conversation", async () => {
    useAIStore.setState({
      messages: Array.from({ length: 30 }, (_, i) => ({
        id: `m${i}`,
        role: i % 2 ? ("assistant" as const) : ("user" as const),
        content: `turn ${i}`,
        timestamp: i,
      })),
    });
    run.mockResolvedValue(undefined);
    await type(input(), "latest");
    await enter();
    const turns = run.mock.calls[0][0].slice(1);
    expect(turns).toHaveLength(20);
    expect(turns.at(-1)).toEqual({ role: "user", content: "latest" });
    expect(turns[0].content).toBe("turn 11");
  });

  it("Shift+Enter adds a line instead of sending", async () => {
    await type(input(), "line one");
    const e = await enter({ shiftKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(input().value).toBe("line one");
  });

  it("an Enter that commits an IME composition does not send", async () => {
    await type(input(), "にほん");
    await enter({ isComposing: true });
    await enter({ keyCode: 229 });
    expect(run).not.toHaveBeenCalled();
    expect(bubbles()).toEqual([]);
  });

  it("a blank message sends nothing", async () => {
    await type(input(), "   ");
    await enter();
    expect(run).not.toHaveBeenCalled();
    expect(bubbles()).toEqual([]);
  });
});

describe("saving an API key from the setup panel", () => {
  beforeEach(async () => {
    mode.provider = "noop";
    await act(async () => root.render(createElement(AISidebar)));
  });

  const field = () => host.querySelector<HTMLInputElement>("input.ai-key-input")!;
  const save = () => host.querySelector<HTMLButtonElement>("button.ai-key-submit")!;

  it("keeps Save disabled until there is something to save", async () => {
    expect(save().disabled).toBe(true);
    await type(field(), "   ");
    expect(save().disabled).toBe(true);
    await type(field(), "sk-ant-abc");
    expect(save().disabled).toBe(false);
  });

  it("stores the trimmed key and empties the field", async () => {
    await type(field(), "  sk-ant-abc  ");
    await act(async () => {
      field().form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(useAIStore.getState().apiKey).toBe("sk-ant-abc");
    // The panel is replaced once a provider is found, or the field is empty.
    expect(
      host.querySelector<HTMLInputElement>("input.ai-key-input")?.value ?? "",
    ).toBe("");
  });
});
