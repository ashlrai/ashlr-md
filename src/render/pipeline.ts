import type { Element, Root } from "hast";
import { urlAttributes } from "html-url-attributes";
import { defaultUrlTransform } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { loadMath, mathRuntime } from "../lib/math";
import { rehypeRawDom } from "../lib/rehype-raw-dom";
import { rehypeSourceLines } from "../lib/rehype-source-lines";
import { rehypeTaskLines } from "../lib/rehype-task-lines";
import { remarkBlockIds } from "../lib/remark-block-ids";
import { remarkCallouts } from "../lib/remark-callouts";
import { remarkComments } from "../lib/remark-comments";
import { remarkHighlights } from "../lib/remark-highlights";
import { remarkLazyAutolinks } from "../lib/remark-lazy-autolinks";
import { remarkWikilinks } from "../lib/remark-wikilinks";
import { SANITIZE_SCHEMA } from "../lib/sanitizeSchema";
import { walk } from "../lib/walk";

// Same order as the read view: untrusted HTML must be sanitized BEFORE KaTeX,
// which is added last once it is loaded (see ../lib/math).
// Slugs are assigned across all chunks later so duplicate headings stay unique.
function buildProcessor() {
  return unified()
    .use(remarkParse)
    .use(remarkFrontmatter)
    .use(remarkGfm)
    .use(remarkLazyAutolinks)
    .use(remarkComments)
    .use(remarkHighlights)
    .use(remarkWikilinks)
    .use(remarkMath)
    .use(remarkCallouts)
    .use(remarkBlockIds)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRawDom)
    .use(rehypeSanitize, SANITIZE_SCHEMA)
    .use(rehypeTaskLines)
    .use(rehypeSourceLines);
}

const processor = buildProcessor();

// The same pipeline with KaTeX last, built once KaTeX is loaded. Built anew,
// not as a copy (`processor()`): a copy of a processor that has parsed keeps
// its syntax extensions and registers them again, so every parse with KaTeX
// tried each GFM, math and front-matter construct twice and ran remark-gfm's
// transforms twice.
let mathProcessor: typeof processor | undefined;

// The classes rehype-katex renders.
const MATH_CLASSES = ["language-math", "math-display", "math-inline"];

// Looked up by property name; a Map so keys like `constructor` never match.
const URL_ATTRIBUTES = new Map(Object.entries(urlAttributes));

const unrendered = new WeakSet<Root>();

/**
 * True when `tree` was parsed before KaTeX loaded and holds math, which it
 * shows as TeX source. Parse the source again once KaTeX is loaded.
 */
export function mathUnrendered(tree: Root): boolean {
  return unrendered.has(tree);
}

export function parseMarkdown(source: string): Root {
  const math = mathRuntime();
  if (math) mathProcessor ??= buildProcessor().use(math.rehypeKatex);
  const run = (math && mathProcessor) || processor;
  const tree = run.runSync(run.parse(source), { value: source });
  // Preserve react-markdown's default URL policy in addition to the sanitizer.
  walk(tree, "element", (node: Element) => {
    const classes = node.properties.className;
    if (
      !math &&
      Array.isArray(classes) &&
      MATH_CLASSES.some((name) => classes.includes(name))
    ) {
      unrendered.add(tree);
    }
    // Walk the element's own properties (usually none or one) rather than
    // every URL attribute name for every element.
    for (const key in node.properties) {
      const tags = URL_ATTRIBUTES.get(key);
      if (tags !== undefined && (tags === null || tags.includes(node.tagName))) {
        node.properties[key] = defaultUrlTransform(String(node.properties[key] || ""));
      }
    }
  });
  if (unrendered.has(tree)) void loadMath();
  return tree;
}
