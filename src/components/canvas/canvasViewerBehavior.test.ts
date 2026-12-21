/**
 * What a user sees and can do in the canvas viewer: link cards (a `.canvas`
 * file is untrusted, so only web and mail URLs become links), edges drawn
 * between cards with Obsidian's default arrowhead, zoom buttons and wheel
 * zoom that keep their anchor still and stay in range, and an honest message
 * for an unreadable file or a partly malformed one.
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

import { CanvasViewer } from "./CanvasViewer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const link = (id: string, url: string, x = 0) => ({
  id,
  type: "link",
  url,
  x,
  y: 0,
  width: 100,
  height: 50,
});

let host: HTMLDivElement;
let root: Root;

async function show(canvas: unknown) {
  const content = typeof canvas === "string" ? canvas : JSON.stringify(canvas);
  await act(async () => root.render(createElement(CanvasViewer, { content })));
}

const q = <T extends Element>(sel: string) => host.querySelector<T>(sel);
const world = () => q<HTMLElement>(".canvas-world")?.style.transform ?? "";
const scale = () => Number(/scale\(([\d.]+)\)/.exec(world())?.[1]);
const label = () => q(".canvas-zoom-label")?.textContent;
const click = (name: string) =>
  act(() => {
    host
      .querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("canvas link cards", () => {
  it("open web and mail URLs in a new, isolated window", async () => {
    await show({
      nodes: [
        link("a", "https://example.com/x"),
        link("b", "HTTP://EXAMPLE.COM", 150),
        link("c", "  mailto:me@example.com", 300),
      ],
      edges: [],
    });
    const anchors = [...host.querySelectorAll("a")];
    expect(anchors.map((a) => a.getAttribute("href"))).toEqual([
      "https://example.com/x",
      "HTTP://EXAMPLE.COM",
      "  mailto:me@example.com",
    ]);
    for (const a of anchors) {
      expect(a.target).toBe("_blank");
      expect(a.rel).toContain("noopener");
    }
  });

  it("show any other scheme as plain text, never a live link", async () => {
    const bad = [
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "file:///etc/passwd",
      "",
    ];
    await show({
      nodes: bad.map((u, i) => link(`n${i}`, u, i * 150)),
      edges: [],
    });
    expect(host.querySelectorAll("a")).toHaveLength(0);
    const muted = [...host.querySelectorAll(".canvas-node__muted")].map(
      (n) => n.textContent,
    );
    expect(muted).toEqual(bad);
  });
});

describe("canvas edges", () => {
  const two = (edge: Record<string, unknown>) => ({
    nodes: [link("a", "https://a.test", 0), link("b", "https://b.test", 300)],
    edges: [{ id: "e", fromNode: "a", toNode: "b", ...edge }],
  });

  it("run between the cards, arrow at the destination by default", async () => {
    await show(two({ label: "depends on" }));
    const line = q("line");
    expect(line).not.toBeNull();
    expect(line?.getAttribute("marker-end")).toMatch(/^url\(#canvas-arrow-/);
    expect(line?.hasAttribute("marker-start")).toBe(false);
    expect(q("text")?.textContent).toBe("depends on");
  });

  it("honour toEnd none and fromEnd arrow", async () => {
    await show(two({ toEnd: "none", fromEnd: "arrow" }));
    const line = q("line");
    expect(line?.hasAttribute("marker-end")).toBe(false);
    expect(line?.getAttribute("marker-start")).toMatch(/^url\(#canvas-arrow-/);
  });

  it("are not drawn for an edge that points at a missing card", async () => {
    await show({
      nodes: [link("a", "https://a.test")],
      edges: [{ id: "e", fromNode: "a", toNode: "gone" }],
    });
    expect(q("svg.canvas-edges")).toBeNull();
    expect(q(".canvas-notice")?.textContent).toContain("1 edge to a missing node");
  });

  it("keep their arrowhead ids distinct across two canvases on screen", async () => {
    const other = document.createElement("div");
    document.body.appendChild(other);
    const root2 = createRoot(other);
    const content = JSON.stringify(two({}));
    await act(async () => {
      root.render(createElement(CanvasViewer, { content }));
      root2.render(createElement(CanvasViewer, { content }));
    });
    const id = (el: Element) => el.querySelector("marker")?.id;
    expect(id(host)).toBeTruthy();
    expect(id(host)).not.toBe(id(other));
    act(() => root2.unmount());
    other.remove();
  });
});

describe("canvas zoom", () => {
  const one = { nodes: [link("a", "https://a.test")], edges: [] };

  it("starts at 100% and steps by 20% with the buttons", async () => {
    await show(one);
    expect(label()).toBe("100%");
    // Happy-dom has no layout, so the viewer's container is 0 px and the
    // zoom anchor is its top-left corner.
    click("Zoom in");
    expect(label()).toBe("120%");
    click("Zoom out");
    click("Zoom out");
    expect(label()).toBe("83%");
  });

  it("never leaves the 5% to 200% range", async () => {
    await show(one);
    for (let i = 0; i < 20; i++) click("Zoom in");
    expect(label()).toBe("200%");
    for (let i = 0; i < 40; i++) click("Zoom out");
    expect(label()).toBe("5%");
    expect(scale()).toBeCloseTo(0.05);
  });

  it("zooms with the wheel, in on scroll up and out on scroll down", async () => {
    await show(one);
    const surface = q<HTMLElement>(".canvas-surface");
    const wheel = (deltaY: number) =>
      act(() => {
        surface?.dispatchEvent(
          new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }),
        );
      });
    wheel(-100);
    expect(scale()).toBeGreaterThan(1);
    wheel(200);
    expect(scale()).toBeLessThan(1.15);
    for (let i = 0; i < 40; i++) wheel(-500);
    expect(scale()).toBe(2);
  });
});

describe("canvas that cannot be shown", () => {
  it("says it could not read a file that is not JSON", async () => {
    await show("not json");
    expect(q(".canvas-viewer--error")?.textContent).toMatch(
      /^Couldn't read this canvas: /,
    );
    expect(q(".canvas-toolbar")).toBeNull();
  });

  it("shows the good cards and says what was dropped", async () => {
    await show({
      nodes: [link("a", "https://a.test"), { id: "bad", type: "link" }],
      edges: [],
    });
    expect(host.querySelectorAll("[data-canvas-node]")).toHaveLength(1);
    expect(q(".canvas-notice")?.textContent).toContain("1 node malformed");
  });
});
