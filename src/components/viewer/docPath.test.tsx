/**
 * useDocPath: relative links resolve from the document that holds them. An
 * embed supplies its own file's path; outside an embed the open document's
 * path is used (including "no path" for an unsaved document).
 */
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useDocumentStore } from "../../store/documentStore";
import { DocPathContext, useDocPath } from "./docPath";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
  return createElement("span", { "data-path": String(useDocPath()) });
}

describe("useDocPath", () => {
  let host: HTMLDivElement;
  let root: Root;

  const read = (node: ReactNode): string | null => {
    act(() => root.render(node));
    return host.querySelector("span")?.getAttribute("data-path") ?? null;
  };

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    useDocumentStore.setState({ path: "/notes/host.md" });
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  it("is the open document's path outside an embed", () => {
    expect(read(createElement(Probe))).toBe("/notes/host.md");
  });

  it("is the embedded file's path inside an embed", () => {
    const tree = createElement(
      DocPathContext.Provider,
      { value: "/notes/sub/embedded.md" },
      createElement(Probe),
    );
    expect(read(tree)).toBe("/notes/sub/embedded.md");
  });

  it("stays null for an embed with no path rather than falling back to the host", () => {
    const tree = createElement(
      DocPathContext.Provider,
      { value: null },
      createElement(Probe),
    );
    expect(read(tree)).toBe("null");
  });

  it("follows the open document when it changes", () => {
    expect(read(createElement(Probe))).toBe("/notes/host.md");
    act(() => useDocumentStore.setState({ path: "/other.md" }));
    expect(host.querySelector("span")?.getAttribute("data-path")).toBe("/other.md");
  });
});
