/**
 * useSettledContent follows the open document's text after a typing pause,
 * and at once for a different document or tab.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDocumentStore } from "../store/documentStore";
import { DOC_TYPE_TYPING_DELAY_MS } from "./docTypeSync";
import { useSettledContent } from "./settledContent";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const seen: string[] = [];

function Probe() {
  seen.push(useSettledContent());
  return null;
}
const latest = () => seen[seen.length - 1];
const set = (patch: Partial<ReturnType<typeof useDocumentStore.getState>>) =>
  act(() => {
    useDocumentStore.setState(patch);
  });

beforeEach(() => {
  vi.useFakeTimers();
  seen.length = 0;
  useDocumentStore.setState({
    content: "one",
    activeId: "a",
    path: "/a.md",
  } as Parameters<typeof useDocumentStore.setState>[0]);
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe("useSettledContent", () => {
  it("starts with the open document's text", () => {
    expect(latest()).toBe("one");
  });

  it("holds the old text while typing, then follows after the pause", () => {
    set({ content: "one two" });
    expect(latest()).toBe("one");
    act(() => vi.advanceTimersByTime(DOC_TYPE_TYPING_DELAY_MS - 1));
    expect(latest()).toBe("one");
    act(() => vi.advanceTimersByTime(1));
    expect(latest()).toBe("one two");
  });

  it("restarts the pause on every keystroke", () => {
    set({ content: "a" });
    act(() => vi.advanceTimersByTime(DOC_TYPE_TYPING_DELAY_MS - 10));
    set({ content: "ab" });
    act(() => vi.advanceTimersByTime(DOC_TYPE_TYPING_DELAY_MS - 10));
    expect(latest()).toBe("one");
    act(() => vi.advanceTimersByTime(10));
    expect(latest()).toBe("ab");
  });

  it("shows another tab's text at once, never the previous document's", () => {
    set({ content: "other", activeId: "b", path: "/b.md" });
    expect(latest()).toBe("other");
    expect(seen).not.toContain("one other");
  });

  it("shows the new document's text at once when only the path changes", () => {
    set({ content: "renamed", path: "/c.md" });
    expect(latest()).toBe("renamed");
  });
});
