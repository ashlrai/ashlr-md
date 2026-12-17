/**
 * Link hover previews in the read view, mounted through the real Renderer:
 * hovering a link for the delay shows a card (an external link names its
 * host; a Markdown link shows the start of the file a click opens), leaving
 * hides it, and links that have nothing to preview show nothing.
 * LinkPreviewPopover.test.ts covers the lib/linkPreview resolution rules;
 * this file pins what the reader sees. Only Tauri IPC is stubbed.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn<(cmd: string, args?: Record<string, unknown>) => unknown>();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invokeMock(cmd, args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { invalidateLinkPreviewCache } from "../lib/linkPreview";
import { useDocumentStore } from "../store/documentStore";
import { useRemoteImagesStore } from "../store/remoteImagesStore";
import { useSettingsStore } from "../store/settingsStore";
import { Renderer } from "./viewer/Renderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = `# Plan

See [the spec](spec.md), [the site](https://example.com/docs/page),
[a heading](#plan) and [mail](mailto:a@example.com).
`;

const SPEC = `# Spec

The spec opens with this paragraph.
![diagram](https://img.example.com/d.png) ![local](assets/x.png)

Later text that is not previewed.
`;

const HOVER_DELAY_MS = 500;

describe("LinkPreviewPopover in the read view", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    invalidateLinkPreviewCache();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "read_markdown_file" && args?.path === "/docs/spec.md") {
        return { content: SPEC };
      }
      throw new Error(`unexpected ${cmd}`);
    });
    useDocumentStore.setState({ path: "/docs/plan.md", content: DOC });
    useSettingsStore.setState({ loadRemoteImages: false });
    useRemoteImagesStore.setState({ allowed: {} });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(createElement(Renderer, { content: DOC }));
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  function link(text: string): HTMLAnchorElement {
    const a = [...host.querySelectorAll("a")].find((x) => x.textContent === text);
    if (!a) throw new Error(`no link "${text}"`);
    return a;
  }

  function card(): HTMLElement | null {
    return document.body.querySelector<HTMLElement>(".link-preview-card");
  }

  // React derives onMouseEnter / onMouseLeave from mouseover / mouseout.
  async function hover(el: Element) {
    await act(async () => {
      el.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }),
      );
    });
  }
  async function unhover(el: Element) {
    await act(async () => {
      el.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
      );
    });
  }
  async function wait(ms: number) {
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
    // Let the async preview resolution settle.
    await act(async () => {});
  }

  it("names the host of an external link after the hover delay, without fetching it", async () => {
    await hover(link("the site"));
    await wait(HOVER_DELAY_MS - 1);
    expect(card()).toBeNull();
    await wait(1);
    expect(card()?.getAttribute("role")).toBe("tooltip");
    expect(card()?.textContent).toBe("External link: example.com");
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("shows the start of the linked Markdown file, resolved next to the open document", async () => {
    await hover(link("the spec"));
    await wait(HOVER_DELAY_MS);
    expect(invokeMock).toHaveBeenCalledWith("read_markdown_file", {
      path: "/docs/spec.md",
    });
    const shown = card();
    expect(shown?.querySelector("h1")?.textContent).toBe("Spec");
    expect(shown?.textContent).toContain("The spec opens with this paragraph.");
    expect(shown?.textContent).not.toContain("Later text");
  });

  it("does not load images in a preview while remote images are blocked", async () => {
    await hover(link("the spec"));
    await wait(HOVER_DELAY_MS);
    const shown = card();
    expect(shown?.querySelector("img")).toBeNull();
    const alts = [...(shown?.querySelectorAll(".link-preview-card__image") ?? [])].map(
      (s) => s.textContent,
    );
    expect(alts).toEqual(["diagram", "local"]);
  });

  it("loads a web image in a preview once the open document's remote images are allowed", async () => {
    act(() => useRemoteImagesStore.getState().allow("/docs/plan.md"));
    await hover(link("the spec"));
    await wait(HOVER_DELAY_MS);
    const imgs = [...(card()?.querySelectorAll("img") ?? [])];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([
      "https://img.example.com/d.png",
    ]);
    // A local image is still its alt text: its path is relative to spec.md.
    expect(card()?.querySelector(".link-preview-card__image")?.textContent).toBe(
      "local",
    );
  });

  it("hides the card when the pointer leaves", async () => {
    const site = link("the site");
    await hover(site);
    await wait(HOVER_DELAY_MS);
    expect(card()).not.toBeNull();
    await unhover(site);
    expect(card()).toBeNull();
  });

  it("never shows a card when the pointer leaves before the delay", async () => {
    const site = link("the site");
    await hover(site);
    await wait(HOVER_DELAY_MS - 100);
    await unhover(site);
    await wait(HOVER_DELAY_MS);
    expect(card()).toBeNull();
  });

  it("does not show a card that finishes loading after the pointer left", async () => {
    // The file read is slow: it answers only after the pointer has gone.
    let answer: (v: { content: string }) => void = () => {};
    invokeMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const spec = link("the spec");
    await hover(spec);
    await wait(HOVER_DELAY_MS);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    await unhover(spec);
    await act(async () => {
      answer({ content: SPEC });
    });
    expect(card()).toBeNull();
  });

  it("shows nothing for in-page anchors, mail links or a file that cannot be read", async () => {
    for (const text of ["a heading", "mail"]) {
      await hover(link(text));
      await wait(HOVER_DELAY_MS);
      expect(card()).toBeNull();
      await unhover(link(text));
    }
    invokeMock.mockImplementation(async () => {
      throw new Error("not found");
    });
    await hover(link("the spec"));
    await wait(HOVER_DELAY_MS);
    expect(card()).toBeNull();
  });

  it("previews on keyboard focus and hides on blur", async () => {
    const site = link("the site");
    await act(async () => site.focus());
    await wait(HOVER_DELAY_MS);
    expect(card()?.textContent).toBe("External link: example.com");
    await act(async () => site.blur());
    expect(card()).toBeNull();
  });

  it("opens above a link near the bottom of the window, and stays inside it", async () => {
    const site = link("the site");
    const h = window.innerHeight;
    const w = window.innerWidth;
    vi.spyOn(site, "getBoundingClientRect").mockReturnValue({
      left: w - 20,
      right: w,
      top: h - 30,
      bottom: h - 10,
      width: 20,
      height: 20,
      x: w - 20,
      y: h - 30,
      toJSON: () => ({}),
    } as DOMRect);
    await hover(site);
    await wait(HOVER_DELAY_MS);
    const style = card()?.style;
    expect(style?.position).toBe("fixed");
    expect(Number.parseFloat(style?.top ?? "")).toBe(h - 30 - 210);
    expect(Number.parseFloat(style?.left ?? "")).toBe(w - 300 - 8);
  });
});
