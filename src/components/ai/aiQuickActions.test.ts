/**
 * The sidebar's quick-action row: one tab stop that the arrow keys move,
 * actions that wait while an answer is running or the page is empty, and a
 * Retry that runs the same action again (once per click) after a failure.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

const run = vi.hoisted(() => ({ fn: vi.fn() }));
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
    runSelectionAction: run.fn,
  };
});

import { useAIStore } from "../../store/aiStore";
import { useDocumentStore } from "../../store/documentStore";
import { AISidebar } from "./AISidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("AI sidebar quick actions", () => {
  let host: HTMLDivElement;
  let root: Root;

  const buttons = () => [
    ...host.querySelectorAll<HTMLButtonElement>(".ai-quick-actions .ai-quick-btn"),
  ];

  async function mount(content: string) {
    useDocumentStore.setState({ content, diskContent: content, isDirty: false });
    useAIStore.setState({ open: true, messages: [], busy: false, providerId: "fake" });
    await act(async () => root.render(createElement(AISidebar)));
  }

  beforeEach(() => {
    run.fn.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("is disabled, with the reason in each tooltip, when the page is empty", async () => {
    await mount("");
    expect(buttons().length).toBeGreaterThan(1);
    for (const b of buttons()) {
      expect(b.disabled).toBe(true);
      expect(b.title).toContain("no text to work on");
    }
  });

  it("keeps one tab stop and moves it with the arrow keys, wrapping at the ends", async () => {
    await mount("Some text to work on.");
    const tabStops = () => buttons().filter((b) => b.tabIndex === 0);
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0]).toBe(buttons()[0]);

    const press = async (from: HTMLElement, key: string) => {
      await act(async () => {
        from.focus();
        from.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    };
    await press(buttons()[0], "ArrowRight");
    expect(document.activeElement).toBe(buttons()[1]);
    expect(tabStops()).toEqual([buttons()[1]]);

    await press(buttons()[0], "ArrowLeft");
    expect(document.activeElement).toBe(buttons().at(-1));
    expect(tabStops()).toEqual([buttons().at(-1)]);
  });

  it("Retry runs the failed action again, with the same text, once per click", async () => {
    run.fn.mockRejectedValue(new Error("Ollama request failed: error sending request"));
    await mount("Some text to work on.");
    await act(async () => buttons()[0].click());
    expect(run.fn).toHaveBeenCalledTimes(1);

    const retry = () =>
      host.querySelector<HTMLButtonElement>(
        "button[aria-label='Retry failed AI generation']",
      );
    expect(retry()).not.toBeNull();
    await act(async () => retry()?.click());
    expect(run.fn).toHaveBeenCalledTimes(2);
    expect(run.fn.mock.calls[1][1]).toEqual(run.fn.mock.calls[0][1]);
    // The question is in the chat once, whatever the retries.
    expect(
      useAIStore.getState().messages.filter((m) => m.role === "user"),
    ).toHaveLength(1);
  });

  it("dismissing the retry offer removes it without running anything", async () => {
    run.fn.mockRejectedValue(new Error("Ollama request failed: error sending request"));
    await mount("Some text to work on.");
    await act(async () => buttons()[0].click());
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>("button[aria-label='Dismiss retry']")
        ?.click(),
    );
    expect(
      host.querySelector("button[aria-label='Retry failed AI generation']"),
    ).toBeNull();
    expect(run.fn).toHaveBeenCalledTimes(1);
  });
});
