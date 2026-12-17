import type { Text } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { type HighlightNode, remarkHighlights } from "./remark-highlights";

function transform(md: string) {
  const processor = unified().use(remarkParse).use(remarkHighlights);
  return processor.runSync(processor.parse(md));
}

function collectHighlights(md: string): HighlightNode[] {
  const out: HighlightNode[] = [];
  visit(transform(md), "highlight", (n) => {
    out.push(n);
  });
  return out;
}

describe("remarkHighlights", () => {
  it("converts ==x== into a highlight node", () => {
    const nodes = collectHighlights("Some ==highlighted== text");
    expect(nodes).toHaveLength(1);
    expect(nodes[0].data.hName).toBe("mark");
    expect(nodes[0].data.hProperties.className).toContain("highlight");
    expect(nodes[0].children).toEqual([{ type: "text", value: "highlighted" }]);
  });

  it("preserves surrounding text", () => {
    const tree = transform("before ==mid== after");
    const texts: Text[] = [];
    visit(tree, "text", (n) => {
      texts.push(n);
    });
    const values = texts.map((t) => t.value);
    expect(values).toContain("before ");
    expect(values).toContain(" after");
  });

  it("handles multiple highlights in one paragraph", () => {
    const nodes = collectHighlights("==a== and ==b== and ==c==");
    expect(nodes).toHaveLength(3);
    expect(nodes[0].children).toEqual([{ type: "text", value: "a" }]);
    expect(nodes[1].children).toEqual([{ type: "text", value: "b" }]);
    expect(nodes[2].children).toEqual([{ type: "text", value: "c" }]);
  });

  it("does NOT transform == inside inline code", () => {
    // inlineCode content lives on node.value, never as text children — the
    // plugin never visits it. Confirm the inlineCode value is untouched.
    const inlineCodes: { value: string }[] = [];
    visit(transform("use `==literal==` syntax"), "inlineCode", (n) => {
      inlineCodes.push(n);
    });
    expect(inlineCodes).toHaveLength(1);
    expect(inlineCodes[0].value).toBe("==literal==");
    // And no highlight nodes were produced.
    expect(collectHighlights("use `==literal==` syntax")).toHaveLength(0);
  });

  it("does NOT transform empty ====", () => {
    const nodes = collectHighlights("nothing ====here");
    expect(nodes).toHaveLength(0);
  });

  it("does NOT transform ==   == (whitespace only)", () => {
    const nodes = collectHighlights("==   ==");
    expect(nodes).toHaveLength(0);
  });

  it("leaves ordinary prose untouched", () => {
    expect(collectHighlights("just some prose")).toHaveLength(0);
  });
});
