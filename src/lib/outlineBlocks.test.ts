import { describe, expect, it } from "vitest";
import { parseHeadings } from "./outline";

// What the Outline panel and #anchors show for documents with HTML blocks,
// character references and escapes in headings: a heading is what the
// rendered page shows, and nothing hidden inside raw HTML is listed.

const texts = (md: string) => parseHeadings(md).map((h) => h.text);

describe("headings and HTML blocks", () => {
  it.each([
    ["a comment", "<!--\n# hidden\n-->\n# Shown"],
    ["a processing instruction", "<?php\n# hidden\n?>\n# Shown"],
    ["a declaration", "<!DOCTYPE html\n# hidden\n>\n# Shown"],
    ["a CDATA section", "<![CDATA[\n# hidden\n]]>\n# Shown"],
    ["a raw-text element", "<script>\n# hidden\n</script>\n# Shown"],
    ["a style element", "<style>\n# hidden\n</style>\n# Shown"],
  ])("lists nothing inside %s", (_name, md) => {
    expect(texts(md)).toEqual(["Shown"]);
  });

  it("lists the heading after an HTML block that ends at a blank line", () => {
    expect(texts("<div>\n# hidden\n\n# Shown")).toEqual(["Shown"]);
  });

  it("lists everything after a comment that is never closed as hidden", () => {
    expect(texts("<!--\n# hidden\n# also hidden")).toEqual([]);
  });
});

describe("headings with references and escapes", () => {
  it("decodes numeric and named character references like the page does", () => {
    expect(texts("# A &amp; B &#35; C &#x41;")).toEqual(["A & B # C A"]);
  });

  it("shows an out-of-range numeric reference as the replacement character", () => {
    expect(texts("# x &#0; y")).toEqual(["x � y"]);
    expect(texts("# x &#99999999; y")).toEqual(["x &#99999999; y"]);
  });

  it("leaves an unknown reference as written", () => {
    expect(texts("# x &nosuchthing; y")).toEqual(["x &nosuchthing; y"]);
  });

  it("drops the backslash of an escaped punctuation mark only", () => {
    expect(texts("# 1\\. a \\# b \\q")).toEqual(["1. a # b \\q"]);
  });
});

describe("headings with links and autolinks", () => {
  it("shows an email autolink's address and a link's text", () => {
    expect(texts("# Mail <me@example.com> now")).toEqual(["Mail me@example.com now"]);
    expect(texts('# See [the docs](https://x.test "t") now')).toEqual([
      "See the docs now",
    ]);
  });

  it("keeps an angle-bracket pair that is not an autolink as text", () => {
    expect(texts("# a <not an email@> b")).toHaveLength(1);
  });

  it("does not take a trailing punctuation mark into a bare URL", () => {
    expect(texts("# Visit https://example.com/a. Next")).toEqual([
      "Visit https://example.com/a. Next",
    ]);
  });
});

describe("link reference definitions are not headings or text", () => {
  it("hides a definition with a title on the next line", () => {
    expect(texts('[a]: /url\n  "title"\n\n# H')).toEqual(["H"]);
  });

  it("hides a definition with an angle-bracket destination", () => {
    expect(texts("[a]: </my url> 'x'\n\n# H")).toEqual(["H"]);
  });

  it("keeps a line that only looks like a definition as a heading's neighbour", () => {
    expect(texts('[a]: /url "unterminated\n# H')).toEqual(["H"]);
  });
});
