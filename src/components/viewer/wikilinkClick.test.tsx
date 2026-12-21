/**
 * What a click on a wikilink does: open the note it resolved to, say so in a
 * toast when that fails (the page stays in view), scroll to a `[[#Heading]]`
 * of the same document, and say so when that heading is not there.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { invalidateWikilinkCache } from "../../lib/wikilink";
import { useDocumentStore } from "../../store/documentStore";
import { useToastStore } from "../../store/toastStore";
import { Wikilink } from "./Wikilink";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("clicking a wikilink", () => {
  let host: HTMLDivElement;
  let root: Root;
  const openPath = vi.fn();
  const scrolled: string[] = [];

  beforeEach(() => {
    invalidateWikilinkCache();
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string, args?: { targets?: string[] }) =>
      cmd === "resolve_wikilinks"
        ? (args?.targets ?? []).map((t) => (t === "ghost" ? null : "/v/plan.md"))
        : undefined,
    );
    openPath.mockReset().mockResolvedValue(null);
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    useToastStore.getState().clear();
    useDocumentStore.setState({ path: "/v/a.md", openPath });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function render(target: string, alias?: string, inDoc = false) {
    const link = createElement(Wikilink, { target, alias });
    await act(async () => {
      root.render(
        inDoc
          ? createElement(
              "div",
              { className: "markdown-body" },
              createElement("h2", { id: "setup" }, "Setup"),
              link,
            )
          : link,
      );
    });
  }
  const button = () => host.querySelector<HTMLButtonElement>("button.wikilink")!;
  const click = () => act(async () => button().click());
  const toasts = () => useToastStore.getState().toasts.map((t) => [t.kind, t.message]);

  it("shows the alias when there is one, else the link as written", async () => {
    await render("plan", "the plan");
    expect(button().textContent).toBe("the plan");
    await render("plan");
    expect(button().textContent).toBe("plan");
  });

  it("opens the resolved note, keeping the page in view if it fails", async () => {
    await render("plan");
    await click();
    expect(openPath).toHaveBeenCalledWith("/v/plan.md", { keepViewOnError: true });
    expect(toasts()).toEqual([]);
  });

  it("says the note could not be opened, when the open reports an error", async () => {
    openPath.mockResolvedValue("No such file");
    await render("plan#Setup");
    await click();
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0][0]).toBe("error");
    expect(toasts()[0][1]).toMatch(/Could not open the link to plan\.md/);
  });

  it("says so too when opening throws", async () => {
    openPath.mockRejectedValue(new Error("boom"));
    await render("plan");
    await click();
    expect(toasts()[0][0]).toBe("error");
    expect(toasts()[0][1]).toMatch(/Could not open the link to plan\.md/);
  });

  it("does nothing for a note that does not exist", async () => {
    await render("ghost");
    expect(button().disabled).toBe(true);
    expect(button().classList.contains("wikilink--broken")).toBe(true);
    await click();
    expect(openPath).not.toHaveBeenCalled();
  });

  it("scrolls to a heading of its own document for [[#Heading]]", async () => {
    await render("#Setup", undefined, true);
    expect(button().textContent).toBe("#Setup");
    await click();
    expect(scrolled).toEqual(["setup"]);
    expect(openPath).not.toHaveBeenCalled();
    expect(toasts()).toEqual([]);
  });

  it("says when [[#Heading]] names nothing in the document", async () => {
    await render("#Nowhere", "jump", true);
    await click();
    expect(scrolled).toEqual([]);
    expect(toasts()).toEqual([
      ["info", "No heading or block “Nowhere” in this document."],
    ]);
  });
});
