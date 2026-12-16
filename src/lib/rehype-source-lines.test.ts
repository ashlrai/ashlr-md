/** rehypeSourceLines tags each top-level block with the line it starts on. */
import type { Element, Root } from "hast";
import { describe, expect, it } from "vitest";
import { rehypeSourceLines } from "./rehype-source-lines";

const el = (tagName: string, line?: number, children: Element[] = []): Element => ({
  type: "element",
  tagName,
  properties: {},
  children,
  position: line
    ? { start: { line, column: 1, offset: 0 }, end: { line, column: 2, offset: 1 } }
    : undefined,
});

describe("rehypeSourceLines", () => {
  it("sets the start line on each top-level element", () => {
    const tree: Root = { type: "root", children: [el("h1", 1), el("p", 3)] };
    rehypeSourceLines()(tree);
    expect((tree.children[0] as Element).properties.dataSourceLine).toBe(1);
    expect((tree.children[1] as Element).properties.dataSourceLine).toBe(3);
  });

  it("skips text nodes and elements without a position", () => {
    const noPos = el("p");
    const tree: Root = {
      type: "root",
      children: [{ type: "text", value: "\n" }, noPos],
    };
    rehypeSourceLines()(tree);
    expect(noPos.properties.dataSourceLine).toBeUndefined();
  });

  it("does not tag nested elements", () => {
    const inner = el("li", 4);
    const tree: Root = { type: "root", children: [el("ul", 4, [inner])] };
    rehypeSourceLines()(tree);
    expect(inner.properties.dataSourceLine).toBeUndefined();
  });
});
