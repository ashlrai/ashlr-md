/**
 * Typing in a document with the AI sidebar open must not redo the sidebar's
 * chat work. The sidebar read the whole document from the store, so every
 * keystroke re-rendered it and re-ran the markdown renderer on every message
 * of the chat (a 30 message chat: 30 renders per keystroke).
 */
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../ai/registry", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../ai/registry")>();
  const fake = {
    id: "fake",
    capabilities: { tier: 1, modelName: "fake" },
    isAvailable: async () => true,
    async *generate() {},
  };
  return {
    ...real,
    detectProvider: vi.fn().mockResolvedValue(fake),
    getCachedProvider: () => fake,
  };
});

const rendered = vi.hoisted(() => ({ calls: 0 }));
vi.mock("./chatMarkdown", async (importOriginal) => {
  const real = await importOriginal<typeof import("./chatMarkdown")>();
  return {
    ...real,
    renderChatMarkdown: (...args: Parameters<typeof real.renderChatMarkdown>) => {
      rendered.calls++;
      return real.renderChatMarkdown(...args);
    },
  };
});

import { useAIStore } from "../../store/aiStore";
import { useDocumentStore } from "../../store/documentStore";
import { AISidebar } from "./AISidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("AI sidebar while the document is edited", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const messages = Array.from({ length: 30 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? ("user" as const) : ("assistant" as const),
      content: `Answer **${i}** with \`code\` and a [link](https://example.com).`,
      timestamp: i,
    }));
    useAIStore.setState({ open: true, messages, busy: false, providerId: "fake" });
    useDocumentStore.setState({ content: "# Title\n\nText" });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    useAIStore.setState({ open: false, messages: [] });
  });

  it("renders no chat message again for an edit", async () => {
    await act(async () => {
      root.render(createElement(Fragment, null, createElement(AISidebar)));
    });
    expect(host.querySelectorAll(".ai-msg").length).toBe(30);
    rendered.calls = 0;
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        useDocumentStore.setState({ content: `# Title\n\nText ${"x".repeat(i + 1)}` });
      });
    }
    expect(rendered.calls).toBe(0);
  });

  it("still tracks whether the document has text and is over the context cap", async () => {
    useDocumentStore.setState({ content: "   " });
    await act(async () => {
      root.render(createElement(AISidebar));
    });
    const blocked = () =>
      host.querySelector<HTMLButtonElement>("button[title*='no text to work on']");
    expect(blocked()).not.toBeNull();
    await act(async () => {
      useDocumentStore.setState({ content: "x".repeat(200000) });
    });
    expect(host.textContent).toContain("The AI sees only the first");
    expect(blocked()).toBeNull();
  });
});
