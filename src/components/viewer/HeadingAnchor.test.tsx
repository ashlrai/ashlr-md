/**
 * The "#" button beside a heading copies a link to it: a `mdopener://` deep
 * link when the document is a file (the form deep_link.rs opens at that
 * heading), or a plain `#slug` when it has not been saved anywhere.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { useDocumentStore } from "../../store/documentStore";
import { useToastStore } from "../../store/toastStore";
import { Renderer } from "./Renderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
let write: MockInstance<(text: string) => Promise<void>>;

/** Render `content` as the document at `path`; return its heading buttons. */
async function anchors(path: string | null, content: string) {
  await act(async () => {
    useDocumentStore.setState({ path });
    root.render(createElement(Renderer, { content }));
  });
  return [...host.querySelectorAll<HTMLButtonElement>(".heading-anchor")];
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDocumentStore.setState({ path: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a heading's copy-link button", () => {
  it("is on every heading and says what it does", async () => {
    const all = await anchors("/a.md", "# One\n\n## Two\n\nText.\n\n### Three\n");
    expect(all.length).toBe(3);
    expect(all[0].getAttribute("aria-label")).toBe("Copy link to this heading");
  });

  it("copies a deep link to the file at that heading", async () => {
    const [, goals] = await anchors("/notes/a.md", "# Title\n\n## Goals\n");
    await act(async () => goals.click());
    expect(write).toHaveBeenCalledWith(
      "mdopener://open?path=%2Fnotes%2Fa.md&heading=goals",
    );
  });

  it("escapes a path and heading the link could not carry as written", async () => {
    const [button] = await anchors("/My Notes/q&a #1.md", "# Café menu & prices\n");
    await act(async () => button.click());
    const link = new URL(write.mock.calls[0][0]);
    expect(link.protocol).toBe("mdopener:");
    expect(link.searchParams.get("path")).toBe("/My Notes/q&a #1.md");
    expect(link.searchParams.get("heading")).toBe("café-menu--prices");
    expect(link.hash).toBe("");
  });

  it("tells two headings with the same text apart", async () => {
    const [first, second] = await anchors("/a.md", "## Notes\n\n## Notes\n");
    await act(async () => first.click());
    await act(async () => second.click());
    expect(
      write.mock.calls.map((c) => new URL(c[0]).searchParams.get("heading")),
    ).toEqual(["notes", "notes-1"]);
  });

  it("copies a plain fragment for a document that is not a file yet", async () => {
    const [button] = await anchors(null, "# Draft heading\n");
    await act(async () => button.click());
    expect(write).toHaveBeenCalledWith("#draft-heading");
  });

  it("shows a tick for a moment after copying", async () => {
    const [button] = await anchors("/a.md", "# Title\n");
    vi.useFakeTimers();
    await act(async () => button.click());
    expect(button.textContent).toBe("✓");
    expect(button.title).toBe("Copied!");
    await act(async () => vi.advanceTimersByTime(1500));
    expect(button.textContent).toBe("#");
    expect(button.title).toBe("Copy link to this heading");
  });

  it("shows no tick when the clipboard refuses, and says why", async () => {
    useToastStore.setState({ toasts: [] });
    write.mockRejectedValue(new Error("clipboard is busy"));
    const [button] = await anchors("/a.md", "# Title\n");
    await act(async () => button.click());
    expect(button.textContent).toBe("#");
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
      "Couldn't copy to the clipboard: clipboard is busy. Select the text and copy it yourself.",
    ]);
  });
});
