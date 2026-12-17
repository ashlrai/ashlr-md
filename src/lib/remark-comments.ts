/**
 * remark-comments.ts
 *
 * Remark plugin that strips Obsidian-style inline comments (`%%text%%`) from
 * the rendered output. Obsidian hides these in Reading View; this plugin
 * replicates that behaviour by removing the delimiters and their content.
 *
 * Scope:
 *   - Inline only: `%%comment%%` within a single text node is removed.
 *   - Block / multi-line comments (where `%%` spans paragraph boundaries) are
 *     out of scope and are left as-is.
 *   - Text nodes inside `inlineCode` (or `code`) are never touched.
 *
 * Modeled on remark-wikilinks / remark-highlights: operates on `text` nodes
 * and splices replacement nodes (or removes spans) in the parent's children.
 */

import { splitTextOnMatches } from "./remark-split-text";

/** Remark plugin: removes %%comment%% spans from visible text. */
export function remarkComments() {
  // Tempered-token match (`(?!%%)` per char) so content can't contain `%%` and
  // there's no catastrophic backtracking on `%`-heavy input. Built per-tree so
  // the stateful `g` regex is never shared across concurrent renders.
  const COMMENT_RE = /%%(?:(?!%%)[\s\S])+%%/g;

  // `%%…%%` inside code stays literal; a match becomes no nodes — the comment
  // content is dropped, and the shared splice keeps only the text around it.
  return splitTextOnMatches("%%", ["code", "inlineCode"], COMMENT_RE, () => []);
}
