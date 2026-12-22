import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import type { Processor } from "unified";
import { unified } from "unified";
import { describe, expect, it, vi } from "vitest";
import { mayHoldLiteralAutolink, remarkLazyAutolinks } from "./remark-lazy-autolinks";

function tree(source: string, lazy: boolean) {
  const processor = unified().use(remarkParse).use(remarkGfm);
  if (lazy) processor.use(remarkLazyAutolinks);
  return processor.runSync(processor.parse(source));
}

describe("mayHoldLiteralAutolink", () => {
  it("is false only for a source with no @, &, http or www", () => {
    expect(mayHoldLiteralAutolink("# Plain\n\nSome *prose* and `code`.\n")).toBe(false);
    for (const source of [
      "www.example.com",
      "WWW.EXAMPLE.COM",
      "https://example.com",
      "Http://example.com",
      "me@example.com",
      "me&#64;example.com",
      "&#x68;ttps://example.com",
      "www\\.example.com",
    ]) {
      expect(mayHoldLiteralAutolink(source), source).toBe(true);
    }
  });
});

describe("remarkLazyAutolinks", () => {
  // Spellings only the transform links (micromark's own tokenizer links a
  // plain `www.x.org` or `a@b.co`, so those would pass without it): each
  // alone, so a gate that misses one of `@`, `&`, `http`, `www` fails here.
  const linkedByTheTransform = [
    "me&#64;example.com",
    "me&commat;example.com",
    "&#x68;ttps://example.com",
    "&#x77;ww.example.com",
    "www\\.example.com",
    "me\\@example.com",
    "http\\://example.com",
    "_me@example.com_",
  ];

  it("links what remark-gfm alone links, in the same tree", () => {
    for (const source of linkedByTheTransform) {
      const expected = tree(source, false);
      expect(JSON.stringify(expected), source).toContain('"type":"link"');
      expect(tree(source, true), source).toEqual(expected);
    }
    for (const source of [
      "Plain prose with no link in it.\n",
      "See www.example.com and https://example.com/a?b=c, or me@example.com.\n",
      "In a link: [www.example.com](https://example.com) and `www.example.com`\n",
      "- [ ] task at a@b.co\n\n| a | b |\n| - | - |\n| www.x.org | c |\n",
      "Not links: www, http, @, wwwexample, a@b\n",
    ]) {
      expect(tree(source, true), source).toEqual(tree(source, false));
    }
  });

  it("skips the transform for a source that cannot hold a literal autolink", () => {
    const transform = vi.fn();
    // A stand-in for remark-gfm's literal-autolink extension.
    function fakeGfm(this: Processor) {
      const data = this.data() as { fromMarkdownExtensions?: unknown[] };
      data.fromMarkdownExtensions = [
        [{ enter: { literalAutolink: () => {} }, transforms: [transform] }],
      ];
    }
    const processor = unified().use(remarkParse).use(fakeGfm).use(remarkLazyAutolinks);
    processor.parse("Plain prose.\n");
    expect(transform).not.toHaveBeenCalled();
    processor.parse("See www.example.com\n");
    expect(transform).toHaveBeenCalledTimes(1);
    processor.parse("More plain prose.\n");
    expect(transform).toHaveBeenCalledTimes(1);
  });
});
