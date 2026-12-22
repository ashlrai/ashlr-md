/**
 * remark-lazy-autolinks.ts: run remark-gfm's literal-autolink transform only
 * on a source that can hold a literal autolink.
 *
 * remark-gfm turns `www.example.com`, `https://example.com` and
 * `someone@example.com` in text into links with a transform that walks every
 * text node of the tree (`mdast-util-find-and-replace`, through
 * `unist-util-visit-parents`) and tests two patterns on each. The read view
 * parses a document block by block, and that walk was about a tenth of the
 * time to parse one, almost always to find nothing.
 *
 * Use it after remark-gfm. It wraps the parser to note, per parse, whether
 * the source could hold a literal autolink ({@link mayHoldLiteralAutolink}),
 * and the transform runs only when it could. The tree is the same either way.
 */

import type { Processor } from "unified";

/** The part of an `mdast-util-from-markdown` extension this plugin reads. */
interface FromMarkdownExtension {
  enter?: Record<string, unknown>;
  transforms?: ((tree: unknown) => unknown)[];
}

/**
 * Whether `source` can hold a GFM literal autolink. The transform finds
 * `http://`, `https://` or `www.` (any case) or an `@` in the value of a
 * text node. A text node's value is the source's own characters, except
 * where a character reference (`&#64;`, `&commat;`) decodes to one; a
 * backslash escape (`www\.`, `a\@b`) keeps the letters and the `@`. So a
 * source with no `@`, no `&` and no `http` or `www` holds none.
 */
export function mayHoldLiteralAutolink(source: string): boolean {
  return /[@&]|http|www/i.test(source);
}

/** Remark plugin: skip the literal-autolink transform when it cannot match. */
export function remarkLazyAutolinks(this: Processor) {
  const data = this.data() as { fromMarkdownExtensions?: unknown[] };
  const extensions = (data.fromMarkdownExtensions ?? []).flat(
    Number.POSITIVE_INFINITY,
  ) as FromMarkdownExtension[];
  let possible = true;
  for (const extension of extensions) {
    // The literal-autolink extension is the one that builds its links.
    if (!extension?.enter?.literalAutolink || !extension.transforms) continue;
    extension.transforms = extension.transforms.map(
      (transform) => (tree: unknown) => (possible ? transform(tree) : undefined),
    );
  }
  const parse = this.parser;
  if (!parse) return;
  this.parser = (document, file) => {
    possible = mayHoldLiteralAutolink(document);
    return parse(document, file);
  };
}
