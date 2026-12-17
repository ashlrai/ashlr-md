import type { Blockquote, Root, Text } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { walk } from "./walk";

const SOURCE = [
  "# Title with *emphasis* and `code`",
  "",
  "A paragraph with **strong *nested* text** and a [link](https://example.com).",
  "",
  "> quoted",
  ">",
  "> > nested quote",
  "",
  "- one",
  "  - [ ] two",
  "",
  "| a | b |",
  "|---|---|",
  "| c | d |",
].join("\n");

function tree(): Root {
  const processor = unified().use(remarkParse).use(remarkGfm);
  return processor.runSync(processor.parse(SOURCE)) as Root;
}

type Seen = [string, number | undefined, string | undefined];

describe("walk", () => {
  it.each([
    "text",
    "paragraph",
    "blockquote",
    "listItem",
    "tableCell",
    "root",
    "none",
  ])("visits %s nodes as unist-util-visit does", (type) => {
    const expected: Seen[] = [];
    visit(tree(), type, (node, index, parent) => {
      // walk never offers the tree itself, which has no parent to splice.
      if (parent) expected.push([JSON.stringify(node), index, parent.type]);
    });
    const seen: Seen[] = [];
    walk(tree(), type, (node, index, parent: { type: string }) => {
      seen.push([JSON.stringify(node), index, parent.type]);
    });
    expect(seen).toEqual(expected);
    if (type === "root" || type === "none") expect(seen).toHaveLength(0);
    else expect(seen.length).toBeGreaterThan(0);
  });

  it("goes on from the index a visitor returns, as unist-util-visit does", () => {
    // Replace each text node by two, skip both, and drop every blockquote.
    const edit = (run: typeof walk) => {
      const root = tree();
      const values: string[] = [];
      run(root, "text", (node: Text, index, parent: Root) => {
        values.push(node.value);
        parent.children.splice(
          index,
          1,
          { type: "text", value: "<" } as never,
          { type: "text", value: `${node.value}>` } as never,
        );
        return index + 2;
      });
      run(root, "blockquote", (_node, index, parent: Root) => {
        parent.children.splice(index, 1);
        return index;
      });
      return { root, values };
    };
    const reference = edit(((root, type, visitor) =>
      visit(root as Root, type, (node, index, parent) =>
        visitor(node as never, index as number, parent as never),
      )) as typeof walk);
    const walked = edit(walk);
    expect(walked.values).toEqual(reference.values);
    expect(walked.values.length).toBeGreaterThan(5);
    expect(walked.root).toEqual(reference.root);
  });

  it("walks the children of a node its visitor moved past", () => {
    const root = tree();
    const seen: string[] = [];
    walk(root, "blockquote", (node: Blockquote, index) => {
      seen.push(`${index}:${node.children.length}`);
      return index + 1;
    });
    // The outer quote and the one nested in it.
    expect(seen).toHaveLength(2);
  });
});
