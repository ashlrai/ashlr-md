/**
 * The Outline's contract with the page: an entry's slug is the id the read
 * view gives that heading, so clicking the entry scrolls to it. The ids here
 * come from the app's own render path, not from expected strings, so the
 * hand-written reader in outline.ts is held to what micromark, rehype-raw,
 * the sanitizer, KaTeX and rehype-slug really produce.
 */
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { IncrementalMarkdown } from "../render/incremental";
import { loadMath } from "./math";
import { parseHeadings } from "./outline";

// The page takes a math heading's id from KaTeX's output once it is loaded.
beforeAll(loadMath);

/** The id of every heading the read view renders for `source`, in order. */
function pageIds(source: string): string[] {
  const html = renderToStaticMarkup(
    createElement(Fragment, null, new IncrementalMarkdown().render(source)),
  );
  return Array.from(html.matchAll(/<h[1-6]\b[^>]*?\sid="([^"]*)"/g), (m) => m[1]);
}

const outlineSlugs = (source: string) => parseHeadings(source).map((h) => h.slug);

describe("Outline slugs are the page's heading ids", () => {
  // One top-level ATX heading per line: the Outline lists every heading the
  // page renders, with the same id.
  it.each([
    // Emphasis beside an emoji. micromark classifies UTF-16 code units, so
    // half a surrogate pair is a letter to it and `😀_a_` is no emphasis.
    // The Outline read the emoji as a symbol and dropped the `_`s, so the
    // entry's slug matched no heading and clicking it did nothing.
    ["emoji beside _", "# 😀_a_😀\n# a 😀_b_ c\n# _c_😀\n# 😀__d__😀 x\n# 👍🏽_e_ f\n"],
    ["emoji beside * and ~", "# 😀*a*😀\n# 😀~b~😀 ~~c~~😀\n# *😀 d* e\n# 😀**f**😀\n"],
    ["symbols in the BMP", "# ©_a_ ™_b_\n# €_c_€\n"],
    [
      "literal autolinks",
      "# see www.example.com/a_b now\n# go https://x.org/a(b)c.\n# go https://x.org/a?b=1&amp; end\n# www.a_b.c.d x\n# www.a.b_c.d x\n# (www.x.org) y\n# xhttps://x.org y\n# www.x.org/a](b) y\n# http://. y\n# www. y\n# HTTPS://X.ORG y\n",
    ],
    [
      "inline HTML",
      '# a <span class="x" data-a=\'b\' c=d e>t</span> b\n# a <br/> b\n# a </b > c\n# a <?php x ?> b\n# a <!DOCTYPE html> b\n# a <![CDATA[x]]> b\n# a <!--> b\n# a <!---> b\n# a <b c= > d\n# a <b c="x> d\n# a <b c d\n# a <1b> c\n# a <b =x> c\n# H<sub>2</sub>O\n# <kbd>K</kbd> key\n# a <style>x</style> b\n',
    ],
    [
      "math KaTeX renders, refuses, and renders as an error",
      "# $\\alpha+\\beta$ sum\n# $x_1^2$ $\\sqrt{2}$\n# $a \\lt b \\& c$\n# $\\frac{$ x\n# $\\unknowncmd$ x\n# $\\begin{foo}$\n# $x^$ y\n# $\"$ $'$ $<$ $>$ $&$\n# $~$ x\n# \\$a$ b$\n# `$a$` $b`c`$\n",
    ],
    [
      "links, images and references",
      '# [x](<a b> "t") y\n# [x](a(b)c) y\n# [x]( y\n# ![alt *e*](u) z\n# [![i](u)](v) z\n# [a [b] c](u)\n# [ß][SS]\n# [a][r] b\n# [a\n\n[ss]: /u\n[r]: /u "t\nmore"\n',
    ],
    [
      "character references and escapes",
      "# &nbsp;a&#0;b&#xD800;c&#1114112;d\n# &notanentity; &amp &#; x\n# a \\#\n# `` a ` b `` c\n# a # b ##\n",
    ],
    [
      "Obsidian text",
      "# ==hi== %%c%% [[Note|Label]] ![[embed]]\n# [[Note#Sec]] x\n# a ^block\n# a==b==c == d\n",
    ],
    [
      "repeated and non-ASCII text",
      "# Dup\n# Dup\n# Dup-1\n# 日本語 タイトル\n# Ünïcödé É\n",
    ],
  ])("%s", (_name, source) => {
    const ids = pageIds(source);
    expect(ids.length).toBeGreaterThan(0);
    expect(outlineSlugs(source)).toEqual(ids);
  });

  // A heading the Outline leaves out (in a quote or list item, a setext
  // heading, one inside a footnote) still takes an id on the page, so the
  // listed heading after it must carry the page's deduplicated id.
  it.each([
    ["after a setext heading", "Dup\n===\n\n# Dup\n", ["dup-1"]],
    ["after a quoted heading", "> # Dup\n\n# Dup\n", ["dup-1"]],
    ["after a heading in a list item", "- a\n\n  # Dup\n\n# Dup\n", ["dup-1"]],
    ["after a heading in a callout", "> [!NOTE]\n> # Dup\n\n# Dup\n", ["dup-1"]],
    ["before a heading in a footnote", "a[^1]\n\n[^1]: # Dup\n\n# Dup\n", ["dup"]],
    [
      "beside the footnotes heading",
      "# Footnotes\n\na[^1]\n\n[^1]: n\n",
      ["footnotes"],
    ],
    [
      "after code, comments and front matter",
      "---\ntitle: x\n---\n```\n# no\n```\n<!-- c\n# no\n-->\n# yes\n",
      ["yes"],
    ],
  ])("%s", (_name, source, listed) => {
    expect(outlineSlugs(source)).toEqual(listed);
    // Each listed slug is a heading on the page, in the same order.
    const ids = pageIds(source);
    let at = -1;
    for (const slug of listed) {
      at = ids.indexOf(slug, at + 1);
      expect(at, `page ids ${JSON.stringify(ids)} hold ${slug}`).toBeGreaterThan(-1);
    }
  });
});
