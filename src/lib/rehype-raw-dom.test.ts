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
    // The plugin was never run on the tree this compared: it passed whatever
    // the plugin did.
    const processor = unified()
      .use(remarkParse)
      .use(remarkRehype, { allowDangerousHtml: true });
    const plain = "# plain\n\ntext *only* ![i](a.png)\n\n- [x](y.md)\n";
    const tree = processor.runSync(processor.parse(plain)) as Root;
    const before = JSON.stringify(tree);
    rehypeRawDom()(tree);
    expect(JSON.stringify(tree)).toBe(before);
    expect(JSON.stringify(rawFixed(plain))).toBe(before);
  });

  it("decodes entities in raw HTML the way the platform parser does", () => {
    const tree = rawFixed("<p>caf&eacute; &amp; co</p>\n");
    expect(text(tree)).toContain("café & co");
  });

  it("keeps Markdown text between split tags as text, not HTML", () => {
    // The text is serialized for the reparse: a `<` or `&` in it must come
    // back as the character, never as a tag or a decoded reference.
    const tree = rawFixed("<b>1 \\< 2, \\<i\\>, &amp;amp; and `<u>`</b> a < b\n");
    expect(elements(tree, "i")).toEqual([]);
    expect(elements(tree, "u")).toEqual([]);
    const [b] = elements(tree, "b");
    expect(text(b)).toBe("1 < 2, <i>, &amp; and <u>");
    expect(text(tree)).toBe("1 < 2, <i>, &amp; and <u> a < b");
  });

  it("keeps a Markdown link or image inside split tags as its own node", () => {
    const processor = unified()
      .use(remarkParse)
      .use(remarkRehype, { allowDangerousHtml: true });
    const source =
      '<span>see [a "q" & b](x.md?a=1&b=2 "ti\\"tle") ![alt](a.png)  \nnext</span>\n';
    const tree = processor.runSync(processor.parse(source)) as Root;
    const [link] = elements(tree, "a");
    const [img] = elements(tree, "img");
    const before = { link: { ...link.properties }, img: { ...img.properties } };
    rehypeRawDom()(tree);
    const [span] = elements(tree, "span");
    // The same nodes, inside the span the raw tags made, untouched.
    expect(elements(span, "a")).toEqual([link]);
    expect(elements(span, "a")[0]).toBe(link);
    expect(elements(span, "img")[0]).toBe(img);
    expect(link.properties).toEqual(before.link);
    expect(link.properties).toMatchObject({ href: "x.md?a=1&b=2", title: 'ti"tle' });
    expect(img.properties).toEqual(before.img);
    expect(link.position?.start.line).toBe(1);
    expect(text(link)).toBe('a "q" & b');
    expect(elements(span, "br")).toHaveLength(1);
    expect(text(span)).toBe('see a "q" & b \nnext');
  });

  it("gives each element the line of its own tag, past text that only looks like tags", () => {
    const tree = rawFixed(
      [
        "<div title='a > b' data-x=\"</div><p>\">", // 1
        "<!-- <p>not one</p> -->", // 2
        "<p>one</p>", // 3
        "<br/>", // 4
        "1 < 2 <p>two</p>", // 5
        "</div>", // 6
        "",
      ].join("\n"),
    );
    const [div] = elements(tree, "div");
    expect(div.position?.start).toMatchObject({ line: 1, column: 1, offset: 0 });
    expect(div.properties.title).toBe("a > b");
    expect(div.properties.dataX).toBe("</div><p>");
    const ps = elements(div, "p");
    expect(ps.map((p) => text(p))).toEqual(["one", "two"]);
    expect(ps.map((p) => p.position?.start.line)).toEqual([3, 5]);
    expect(ps[1].position?.start.column).toBe(7);
    expect(elements(div, "br")[0].position?.start.line).toBe(4);
  });

  it("does not count a tag written inside a script or style as an element", () => {
    const tree = rawFixed(
      "<div>\n<style>\np > a::before { content: '<p>' }\n</style>\n<p>real</p>\n</div>\n",
    );
    const ps = elements(tree, "p");
    expect(ps.map((p) => text(p))).toEqual(["real"]);
    expect(ps[0].position?.start.line).toBe(5);
    expect(text(elements(tree, "style")[0])).toContain("content: '<p>'");
  });

  it("parses a closed block alone: a stray end tag swallows nothing", () => {
    const tree = rawFixed(
      "<div>box</div></p></section>\n\nafter *this*\n\n<br>\n\nend\n",
    );
    const top = tree.children.filter((c): c is Element => c.type === "element");
    expect(top.map((c) => c.tagName)).toEqual(["div", "p", "br", "p"]);
    expect(text(top[0])).toBe("box");
    expect(top[1].position?.start.line).toBe(3);
    expect(top[3].position?.start.line).toBe(7);
  });

  it("lets an element left open take in what follows, at any depth", () => {
    const tree = rawFixed("- <details><summary>More</summary>\n\n  inside\n\n- next\n");
    const [first, second] = elements(tree, "li");
    const [details] = elements(first, "details");
    expect(text(elements(details, "summary")[0])).toBe("More");
    expect(text(details)).toContain("inside");
    // The item's own end closes it: the next item is not swallowed.
    expect(text(details)).not.toContain("next");
    expect(text(second)).toContain("next");
    expect(second.position?.start.line).toBe(5);
  });

  it("writes a tree by hand the same way: comments, doctypes and raw-text elements", () => {
    const script: Element = {
      type: "element",
      tagName: "script",
      properties: {},
      children: [{ type: "text", value: "if (a < b && c) { d('</i>') }" }],
    };
    const kept: Element = {
      type: "element",
      tagName: "a",
      properties: { href: 'x?a=1&b="2"', className: ["one", "two"], download: true },
      children: [{ type: "text", value: "link" }],
      position: {
        start: { line: 9, column: 1, offset: 90 },
        end: { line: 9, column: 5, offset: 94 },
      },
    };
    const tree: Root = {
      type: "root",
      children: [
        { type: "raw", value: "<section>" },
        { type: "doctype" },
        { type: "comment", value: " the document's own " },
        kept,
        script,
        { type: "raw", value: "</section>" },
      ],
    };
    rehypeRawDom()(tree);
    expect(tree.children.map((c) => c.type)).toEqual(["element"]);
    const [section] = elements(tree, "section");
    expect(section.children).toEqual([kept, script]);
    expect(section.children[0]).toBe(kept);
    expect(kept.properties).toMatchObject({
      href: 'x?a=1&b="2"',
      className: ["one", "two"],
    });
    expect(kept.position?.start.line).toBe(9);
    // A script's text is written as it is, not as HTML character data.
    expect(text(script)).toBe("if (a < b && c) { d('</i>') }");
    // A raw node with no position still makes elements, at the top.
    expect(section.position?.start).toMatchObject({ line: 1, column: 1, offset: 0 });
  });

  it("writes a bare attribute as parse5 did: true for an HTML boolean, else empty", () => {
    const tree: Root = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "details",
          properties: { open: true, dataFold: true, hidden: false, title: "t" },
          children: [],
        },
      ],
    };
    rehypeRawDom()(tree);
    expect(elements(tree, "details")[0].properties).toEqual({
      open: true,
      dataFold: "",
      hidden: false,
      title: "t",
    });
    const raw = rawFixed('<input type="checkbox" checked disabled data-on>\n');
    expect(elements(raw, "input")[0].properties).toMatchObject({
      type: "checkbox",
      checked: true,
      disabled: true,
      dataOn: "",
    });
  });

  it("gives the same tree on every run, whatever the run's markers", () => {
    const source =
      "# T <kbd>k</kbd>\n\n<div>\n\n> a <b>b\n\n- c</b> <!-- note -->\n\n</div>\n";
    const strip = (tree: Root) => JSON.stringify(tree).replace(/[\uE000\uE001]/g, "!");
    const first = strip(rawFixed(source));
    expect(strip(rawFixed(source))).toBe(first);
    // No marker reaches the tree.
    expect(first).not.toContain("!");
    expect(JSON.stringify(rawFixed(source))).not.toMatch(/"type":"(raw|comment)"/);
  });

  it("does nothing where there is no DOM to parse with", () => {
    const processor = unified()
      .use(remarkParse)
      .use(remarkRehype, { allowDangerousHtml: true });
    const tree = processor.runSync(processor.parse("a <em>b</em>\n")) as Root;
    const before = JSON.stringify(tree);
    const g = globalThis as { document?: Document };
    const doc = g.document as Document;
    delete g.document;
    try {
      expect(() => rehypeRawDom()(tree)).not.toThrow();
    } finally {
      g.document = doc;
    }
    expect(JSON.stringify(tree)).toBe(before);
  });
});
