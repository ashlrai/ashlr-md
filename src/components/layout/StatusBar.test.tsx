/**
 * The status bar under every document: how long it is, how far its checklist
 * has got, whether it is saved, and the theme. A one-word note used to read
 * "1 words", and a canvas with one card "1 nodes".
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { useDocumentStore } from "../../store/documentStore";
import { useSettingsStore } from "../../store/settingsStore";
import { StatusBar } from "./StatusBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
const documentAtStart = useDocumentStore.getState();
const themeAtStart = useSettingsStore.getState().theme;

/** The bar's items, left to right, for a document in this state. */
async function items(
  doc: { path: string | null; content?: string; isDirty?: boolean },
  theme: "paper" | "sepia" | "midnight" = "paper",
): Promise<string[]> {
  await act(async () => {
    useSettingsStore.setState({ theme });
    useDocumentStore.setState({ content: "", isDirty: false, ...doc });
    root.render(createElement(StatusBar));
  });
  return [...host.querySelectorAll(".status-item")].map((el) => el.textContent ?? "");
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDocumentStore.setState(documentAtStart, true);
  useSettingsStore.setState({ theme: themeAtStart });
});

describe("status bar", () => {
  it("shows only the theme when no document is open", async () => {
    expect(await items({ path: null }, "sepia")).toEqual(["Sepia"]);
  });

  it("shows length, reading time, saved state and theme for a document", async () => {
    const content = `# Title\n\n${"word ".repeat(450)}\n`;
    expect(await items({ path: "/notes/a.md", content }, "midnight")).toEqual([
      "451 words",
      "3 min read",
      "Saved",
      "Midnight",
    ]);
  });

  it("groups the digits of a long document's word count", async () => {
    const [words] = await items({ path: "/a.md", content: "w ".repeat(12345) });
    expect(words).toBe(`${(12345).toLocaleString()} words`);
  });

  it("says 1 word, not 1 words", async () => {
    const [words, read] = await items({ path: "/a.md", content: "Hello\n" });
    expect(words).toBe("1 word");
    expect(read).toBe("1 min read");
  });

  it("reads 0 words for an empty document", async () => {
    expect(await items({ path: "/a.md", content: "" })).toEqual([
      "0 words",
      "0 min read",
      "Saved",
      "Paper",
    ]);
  });

  it("leaves frontmatter and code out of the word count", async () => {
    const content =
      "---\ntitle: A long title here\n---\n\nTwo words\n\n```sh\necho not counted\n```\n";
    expect((await items({ path: "/a.md", content }))[0]).toBe("2 words");
  });

  it("shows checklist progress only when the document has tasks", async () => {
    const content = "# Plan\n\n- [x] one\n- [ ] two\n- [X] three\n";
    const withTasks = await items({ path: "/plan.md", content });
    expect(withTasks).toContain("2 / 3 tasks");
    const without = await items({ path: "/plan.md", content: "# Plan\n\n- one\n" });
    expect(without.some((t) => t.includes("tasks"))).toBe(false);
  });

  it("says 1 task when the checklist has one item", async () => {
    const bar = await items({ path: "/plan.md", content: "- [ ] only\n" });
    expect(bar).toContain("0 / 1 task");
  });

  it("says how to save while there are unsaved changes", async () => {
    const bar = await items({ path: "/a.md", content: "Edited\n", isDirty: true });
    expect(bar.at(-2)).toMatch(/^Unsaved \((⌘S|Ctrl\+S) to save\)$/);
    expect(bar).not.toContain("Saved");
  });

  it("counts a canvas's cards and connections instead of words", async () => {
    const canvas = JSON.stringify({
      nodes: [
        { id: "a", type: "text", text: "One", x: 0, y: 0, width: 100, height: 60 },
        { id: "b", type: "text", text: "Two", x: 200, y: 0, width: 100, height: 60 },
      ],
      edges: [{ id: "e", fromNode: "a", toNode: "b" }],
    });
    expect(await items({ path: "/board.CANVAS", content: canvas })).toEqual([
      "Canvas · 2 nodes · 1 edge",
      "Saved",
      "Paper",
    ]);
  });

  it("says 1 node for a canvas with one card", async () => {
    const canvas = JSON.stringify({
      nodes: [
        { id: "a", type: "text", text: "One", x: 0, y: 0, width: 100, height: 60 },
      ],
      edges: [],
    });
    expect((await items({ path: "/board.canvas", content: canvas }))[0]).toBe(
      "Canvas · 1 node · 0 edges",
    );
  });

  it("still says Canvas for a canvas file that does not parse", async () => {
    expect((await items({ path: "/board.canvas", content: "{ not json" }))[0]).toBe(
      "Canvas",
    );
  });
});
