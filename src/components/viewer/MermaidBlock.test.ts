/**
 * A diagram still rendering is marked, so an export waits for it (and keeps
 * its source if it never comes): it was an empty block, exported as such.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

let draw: (svg: string) => void = () => {};
const mermaidRender = vi.hoisted(() => vi.fn());
vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: mermaidRender,
  },
}));
mermaidRender.mockImplementation(
  () =>
    new Promise<{ svg: string }>((resolve) => {
      draw = (svg) => resolve({ svg });
    }),
);

import { MermaidBlock } from "./MermaidBlock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("MermaidBlock", () => {
  let root: Root;
  const host = document.createElement("div");

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("is marked as loading, with its source, until the diagram is drawn", async () => {
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root.render(createElement(MermaidBlock, { code: "graph TD; A-->B" })),
    );
    const loading = host.querySelector(".mermaid-block--loading");
    expect(loading?.getAttribute("data-code")).toBe("graph TD; A-->B");
    // Both libraries load on demand: wait until the render has really started.
    await vi.waitFor(() => expect(mermaidRender).toHaveBeenCalled());
    await act(async () => {
      draw(
        '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"></rect></svg>',
      );
      // mermaid and dompurify both load on demand: poll for the drawn diagram.
      for (let i = 0; i < 200 && host.querySelector(".mermaid-block--loading"); i++)
        await new Promise((r) => setTimeout(r, 5));
    });
    expect(host.querySelector(".mermaid-block--loading")).toBeNull();
    expect(host.querySelector(".mermaid-block rect")).not.toBeNull();
  });

  it("shows the failure and a fix hint when the diagram cannot be drawn", async () => {
    // Mermaid's own message can stop at "Parse error on line 2"; the block
    // adds the step that fixes it.
    const mermaid = (await import("mermaid")).default;
    vi.mocked(mermaid.render).mockRejectedValueOnce(new Error("Parse error on line 2"));
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () =>
      root.render(createElement(MermaidBlock, { code: "graph TD; A-->" })),
    );
    await act(async () => {
      // mermaid and dompurify both load on demand: poll for the drawn diagram.
      for (let i = 0; i < 200 && host.querySelector(".mermaid-block--loading"); i++)
        await new Promise((r) => setTimeout(r, 5));
    });
    const error = host.querySelector(".mermaid-error");
    expect(error?.textContent).toContain("Parse error on line 2");
    expect(error?.textContent).toContain("Check the mermaid code block's syntax");
  });
});
