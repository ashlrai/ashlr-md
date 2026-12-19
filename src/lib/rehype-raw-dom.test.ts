import type { Element, Root } from "hast";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { rehypeRawDom } from "./rehype-raw-dom";

/** Run the mdast→hast conversion and the DOM raw pass, return the tree. */
function rawFixed(markdown: string): Root {
  const processor = unified()
    .use(remarkParse)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRawDom);
  return processor.runSync(processor.parse(markdown)) as Root;
}

/** Every element in `tree` with tag `tag`. */
function elements(tree: Root | Element, tag: string): Element[] {
  const out: Element[] = [];
  visit(tree, "element", (n) => {
    if (n.tagName === tag) out.push(n);
  });
  return out;
}

/** The tree's text content, concatenated in order. */
function text(tree: Root | Element): string {
  let out = "";
  visit(tree, "text", (n) => {
    out += n.value;
  });
  return out;
}

describe("rehypeRawDom", () => {
  it("keeps the tree acyclic when the document contains marker-shaped comments", () => {
    // A document comment shaped like an internal marker must not select an
    // original element: reusing the enclosing blockquote for the nested one
    // would make it its own descendant.
    for (const n of [0, 1, 2, 3]) {
      const tree = rawFixed(
        `<div>\n\n> <!--\uE000${n}--><blockquote>boom</blockquote>\n\n</div>\n`,
      );
      const seen = new Set<unknown>();
      visit(tree, (node) => {
        expect(seen.has(node)).toBe(false);
        seen.add(node);
      });
      expect(text(tree)).toContain("boom");
    }
  });

  it("restores each original element at most once", () => {
    const tree = rawFixed(
      "<div>\n\n> a <!--\uE0001--><blockquote>b</blockquote>\n\n</div>\n",
    );
    const quotes = elements(tree, "blockquote");
    expect(new Set(quotes).size).toBe(quotes.length);
  });

  it("keeps marker comments out of split raw-text elements", () => {
    // `<style>` content is raw text, so a marker serialized inside it is not
    // parsed as a comment and must not leak into the element's text.
    for (const tag of ["style", "textarea", "title"]) {
      const tree = rawFixed(`# a <${tag}>x</${tag}> b\n`);
      const [element] = elements(tree, tag);
      expect(element).toBeDefined();
      expect(text(element)).toBe("x");
      expect(text(tree)).toBe("a x b");
    }
  });

  it("stitches split inline tags with the text between them", () => {
    const tree = rawFixed("a <em>b</em> c\n");
    const [em] = elements(tree, "em");
    expect(em).toBeDefined();
    expect(text(tree)).toBe("a b c");
    expect(em.children).toEqual([{ type: "text", value: "b" }]);
  });

  it("parses a self-contained block of raw HTML", () => {
    const tree = rawFixed('intro\n\n<div class="x"><p>inside</p></div>\n');
    const [div] = elements(tree, "div");
    expect(div).toBeDefined();
    expect(div.properties.className).toEqual(["x"]);
    expect(elements(tree, "p").map((p) => text(p))).toContain("inside");
  });

  it("lets an unclosed div swallow the paragraphs after it, like parse5", () => {
    const tree = rawFixed("<div>\n\ninside\n\n</div>\n\nafter\n");
    const [div] = elements(tree, "div");
    expect(div).toBeDefined();
    // The paragraph is inside the div — a per-raw-node parse would leave it
    // outside, a visibly different document.
    expect(div.children.some((c) => c.type === "element" && c.tagName === "p")).toBe(
      true,
    );
    expect(text(tree)).toBe("\ninside\n\nafter");
  });

  it("keeps position and properties of elements that survive the reparse", () => {
    const tree = rawFixed("# Title\n\nline with <em>raw</em> tag\n");
    const [h1] = elements(tree, "h1");
    expect(h1.position?.start.line).toBe(1);
    const [em] = elements(tree, "em");
    // The raw-born element gets the position of the `<em>` raw node it opened
    // with — the answer parse5's location tracking gave. The paragraph sits
    // on line 3 (heading, blank line, then it).
    expect(em.position?.start.line).toBe(3);
    expect(em.position?.start.column).toBeGreaterThan(1);
  });

  it("gives a raw-born top-level element its block's line for data-source-line", () => {
    const tree = rawFixed('first\n\n<h2 id="fixed">Named</h2>\n');
    const [h2] = elements(tree, "h2");
    expect(h2.position?.start.line).toBe(3);
  });

  it("tracks lines inside a multi-line raw block like parse5 did", () => {
    // Adjacent raw lines form ONE mdast html node; each element born of it
    // still gets the line its own tag begins on.
    const tree = rawFixed(
      'x\n\n<h2 id="fixed">Named</h2>\n<div>box</div>\n<img src="x.png">\n',
    );
    expect(elements(tree, "h2")[0].position?.start.line).toBe(3);
    expect(elements(tree, "div")[0].position?.start.line).toBe(4);
    expect(elements(tree, "img")[0].position?.start.line).toBe(5);
  });

  it("stitches raw HTML nested inside a blockquote before a top-level raw", () => {
    const tree = rawFixed('> <div class="q">quoted</div>\n\n<div>\n\nafter\n');
    const [quote] = elements(tree, "blockquote");
    const quoted = elements(quote, "div")[0];
    expect(quoted.properties.className).toEqual(["q"]);
    expect(text(quoted)).toBe("quoted");
    // The unclosed top-level div still swallows the paragraph after it.
    const top = tree.children.filter(
      (c): c is Element => c.type === "element" && c.tagName === "div",
    );
    expect(text(top[0])).toContain("after");
  });

  it("keeps a task list's li positions next to raw HTML", () => {
    const tree = rawFixed("x <em>y</em>\n\n- [ ] task\n");
    const [li] = elements(tree, "li");
    expect(li.position?.start.line).toBe(3);
  });

  it("makes raw content inert: script and handlers remain ordinary elements for the sanitizer", () => {
    const tree = rawFixed(
      '<script>alert(1)</script>\n\n<img src="x.png" onerror="a()">\n',
    );
    const [script] = elements(tree, "script");
    expect(script).toBeDefined();
    const [img] = elements(tree, "img");
    expect(img.properties.onerror ?? img.properties.onError).toBeDefined();
  });

  it("leaves a tree without raw nodes untouched", () => {
    const processor = unified()
      .use(remarkParse)
      .use(remarkRehype, { allowDangerousHtml: true });
    const tree = processor.runSync(processor.parse("# plain\n\ntext only\n")) as Root;
    const before = JSON.stringify(tree);
    rawFixed("# plain\n\ntext only\n");
    expect(JSON.stringify(tree)).toBe(before);
  });

  it("decodes entities in raw HTML the way the platform parser does", () => {
    const tree = rawFixed("<p>caf&eacute; &amp; co</p>\n");
    expect(text(tree)).toContain("café & co");
  });
});
