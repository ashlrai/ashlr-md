/**
 * Footnote hover preview in the read view. A GFM footnote reference renders
 * through the real Renderer pipeline as a FootnoteRef; hovering or focusing
 * it shows its definition in a floating card (without the "back to text"
 * arrow), and leaving or blurring it hides the card.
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

import { anchorElement } from "../../lib/docLinks";
import { FootnoteRef } from "./FootnoteRef";
import { Renderer } from "./Renderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = `# Notes

Water boils at 100 degrees.[^boil] Ice melts at 0.[^melt]

[^boil]: At sea level, with **standard** pressure.
[^melt]: Also at sea level.
`;

/** The hover delay FootnoteRef waits before showing its card. */
const DELAY_MS = 180;

describe("FootnoteRef hover preview", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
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

  function refs(): HTMLAnchorElement[] {
    return [...host.querySelectorAll<HTMLAnchorElement>("a.footnote-ref-link")];
  }

  function card(): HTMLElement | null {
    return document.body.querySelector<HTMLElement>(".footnote-hover-card");
  }

  // React derives onMouseEnter / onMouseLeave from mouseover / mouseout.
  function hover(el: Element) {
    act(() => {
      el.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }),
      );
    });
  }
  function unhover(el: Element) {
    act(() => {
      el.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
      );
    });
  }
  function wait(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  it("renders each footnote reference as a link that reaches its definition", () => {
    const links = refs();
    expect(links).toHaveLength(2);
    const texts = links.map(
      (a) => anchorElement(a.getAttribute("href")?.slice(1) ?? "")?.textContent ?? "",
    );
    expect(texts[0]).toContain("standard pressure");
    expect(texts[1]).toContain("Also at sea level.");
  });

  it("shows the definition after the hover delay, without the back-reference arrow", () => {
    const [boil] = refs();
    if (!boil) throw new Error("no footnote ref");
    hover(boil);
    expect(card()).toBeNull(); // not before the delay
    wait(DELAY_MS);
    const shown = card();
    expect(shown).not.toBeNull();
    expect(shown?.getAttribute("role")).toBe("tooltip");
    expect(shown?.textContent).toContain("At sea level, with standard pressure.");
    expect(shown?.querySelector("strong")?.textContent).toBe("standard");
    expect(shown?.querySelector('a[href^="#user-content-fnref"]')).toBeNull();
    // The definition in the document keeps its arrow.
    const def = anchorElement(boil.getAttribute("href")?.slice(1) ?? "");
    expect(def?.querySelector('a[href^="#user-content-fnref"]')).not.toBeNull();
    // Portaled to <body>, not nested inside the inline link.
    expect(boil.querySelector(".footnote-hover-card")).toBeNull();
  });

  it("shows the definition of the footnote being hovered", () => {
    const [, melt] = refs();
    if (!melt) throw new Error("no footnote ref");
    hover(melt);
    wait(DELAY_MS);
    expect(card()?.textContent).toContain("Also at sea level.");
    expect(card()?.textContent).not.toContain("standard pressure");
  });

  it("hides the card when the pointer leaves", () => {
    const [boil] = refs();
    if (!boil) throw new Error("no footnote ref");
    hover(boil);
    wait(DELAY_MS);
    expect(card()).not.toBeNull();
    unhover(boil);
    expect(card()).toBeNull();
  });

  it("never shows the card when the pointer leaves before the delay", () => {
    const [boil] = refs();
    if (!boil) throw new Error("no footnote ref");
    hover(boil);
    wait(DELAY_MS - 50);
    unhover(boil);
    wait(DELAY_MS);
    expect(card()).toBeNull();
  });

  it("previews on keyboard focus and hides on blur", () => {
    const [boil] = refs();
    if (!boil) throw new Error("no footnote ref");
    act(() => boil.focus());
    wait(DELAY_MS);
    expect(card()?.textContent).toContain("standard pressure");
    act(() => boil.blur());
    expect(card()).toBeNull();
  });

  it("keeps the card on screen near the right edge", () => {
    const [boil] = refs();
    if (!boil) throw new Error("no footnote ref");
    const width = window.innerWidth;
    vi.spyOn(boil, "getBoundingClientRect").mockReturnValue({
      left: width - 10,
      right: width,
      top: 100,
      bottom: 120,
      width: 10,
      height: 20,
      x: width - 10,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect);
    hover(boil);
    wait(DELAY_MS);
    const style = card()?.style;
    expect(style?.position).toBe("fixed");
    expect(Number.parseFloat(style?.left ?? "")).toBeLessThanOrEqual(width - 360);
    expect(Number.parseFloat(style?.top ?? "")).toBe(126);
  });
});

describe("FootnoteRef inside an embedded note", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("previews the embed's own definition, not the host's with the same number", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Host and embed both number their first footnote 1, so both definitions
    // carry the same (doubly prefixed) id.
    document.body.innerHTML = `
      <ol><li id="user-content-user-content-fn-1"><p>Host note.</p></li></ol>
      <div class="wikiembed">
        <span id="mount"></span>
        <ol><li id="user-content-user-content-fn-1"><p>Embedded note.</p></li></ol>
      </div>`;
    const mount = document.getElementById("mount") as HTMLElement;
    const root = createRoot(mount);
    act(() => {
      root.render(
        createElement(
          FootnoteRef,
          { href: "#user-content-fn-1" } as { href: string; children: string },
          "1",
        ),
      );
    });
    const link = mount.querySelector("a") as HTMLAnchorElement;
    act(() => {
      link.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }),
      );
    });
    act(() => {
      vi.advanceTimersByTime(DELAY_MS);
    });
    const shown = document.body.querySelector(".footnote-hover-card");
    expect(shown?.textContent).toBe("Embedded note.");
    act(() => root.unmount());
  });

  it("shows nothing for a reference with no definition", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const root = createRoot(mount);
    act(() => {
      root.render(
        createElement(
          FootnoteRef,
          { href: "#user-content-fn-x" } as { href: string; children: string },
          "1",
        ),
      );
    });
    const link = mount.querySelector("a") as HTMLAnchorElement;
    act(() => {
      link.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }),
      );
    });
    act(() => {
      vi.advanceTimersByTime(DELAY_MS);
    });
    expect(document.body.querySelector(".footnote-hover-card")).toBeNull();
    act(() => root.unmount());
  });
});
