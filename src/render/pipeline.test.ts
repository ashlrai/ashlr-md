import type { Element, Root } from "hast";
import { toString as hastText } from "hast-util-to-string";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./pipeline";

/** Every element in `tree` with tag `tag`. */
function elements(tree: Root, tag: string): Element[] {
  const out: Element[] = [];
  visit(tree, "element", (n) => {
    if (n.tagName === tag) out.push(n);
  });
  return out;
}

describe("parseMarkdown: the read view's untrusted-input policy", () => {
  it("drops script elements and event-handler attributes from raw HTML", () => {
    const tree = parseMarkdown(
      '<script>alert(1)</script>\n\n<img src="x.png" onerror="alert(1)">\n',
    );
    expect(elements(tree, "script")).toHaveLength(0);
    const [img] = elements(tree, "img");
    expect(img.properties).not.toHaveProperty("onError");
    expect(img.properties).not.toHaveProperty("onerror");
  });

  it("neutralises javascript: and data: link targets", () => {
    const tree = parseMarkdown(
      "[a](javascript:alert(1)) [b](data:text/html;base64,AAAA) [c](https://example.com)",
    );
    const hrefs = elements(tree, "a").map((a) => String(a.properties.href ?? ""));
    expect(hrefs.some((h) => /^(javascript|data):/i.test(h))).toBe(false);
    expect(hrefs).toContain("https://example.com");
  });

  it("applies the URL policy to image sources too", () => {
    const tree = parseMarkdown("![a](javascript:alert(1)) ![b](pic.png)");
    const srcs = elements(tree, "img").map((n) => String(n.properties.src ?? ""));
    expect(srcs.some((s) => /^javascript:/i.test(s))).toBe(false);
    expect(srcs).toContain("pic.png");
  });

  it("keeps relative links and mailto links", () => {
    const tree = parseMarkdown("[n](notes/plan.md#Goals) [m](mailto:a@b.co)");
    const hrefs = elements(tree, "a").map((a) => a.properties.href);
    expect(hrefs).toEqual(["notes/plan.md#Goals", "mailto:a@b.co"]);
  });

  it("parses GFM tables, strikethrough and task lists", () => {
    const tree = parseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n\n~~x~~\n\n- [ ] t\n");
    expect(elements(tree, "table")).toHaveLength(1);
    expect(elements(tree, "del")).toHaveLength(1);
    expect(elements(tree, "input")).toHaveLength(1);
  });

  it("gives the same tree shape for the same source twice", () => {
    const src = "# T\n\n- [x] a\n- [ ] b\n\ntext ^id1\n";
    const a = parseMarkdown(src);
    const b = parseMarkdown(src);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it("returns an empty root for an empty document", () => {
    expect(parseMarkdown("").children).toEqual([]);
  });

  it("keeps heading text intact", () => {
    const [h] = elements(parseMarkdown("## Hello *world*"), "h2");
    expect(hastText(h)).toBe("Hello world");
  });
});
