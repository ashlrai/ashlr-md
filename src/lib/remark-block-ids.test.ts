import type { Element, Root } from "hast";
import { toString as hastText } from "hast-util-to-string";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../render/pipeline";

/** Elements with an id, as [tag, id, text]. The sanitizer prefixes ids. */
function anchored(tree: Root): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = [];
  visit(tree, "element", (n: Element) => {
    const id = n.properties.id;
    if (typeof id === "string" && id.includes("^")) {
      out.push([n.tagName, id.replace(/^user-content-/, ""), hastText(n).trim()]);
    }
  });
  return out;
}

describe("Obsidian ^block ids", () => {
  it("anchors a paragraph and hides the marker", () => {
    expect(anchored(parseMarkdown("Some text ^abc12\n"))).toEqual([
      ["p", "^abc12", "Some text"],
    ]);
  });

  it("anchors the list item when the id ends an item's text", () => {
    expect(anchored(parseMarkdown("- one ^i1\n- two\n"))).toEqual([
      ["li", "^i1", "one"],
    ]);
  });

  it("names the block before a paragraph that is only an id", () => {
    const got = anchored(parseMarkdown("> quoted\n\n^q1\n"));
    expect(got).toEqual([["blockquote", "^q1", "quoted"]]);
  });

  it("leaves a lone id with no block before it as text", () => {
    expect(anchored(parseMarkdown("^only\n"))).toEqual([]);
  });

  it("ignores a caret that is not a trailing id", () => {
    expect(anchored(parseMarkdown("x^2 and 2^3 mid\n"))).toEqual([]);
    expect(anchored(parseMarkdown("not an id^abc\n"))).toEqual([]);
  });

  it("does not take ids from code blocks", () => {
    expect(anchored(parseMarkdown("```\ntext ^abc\n```\n"))).toEqual([]);
  });
});
