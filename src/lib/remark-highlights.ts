/**
 * remark-highlights.ts
 *
 * Remark plugin that transforms Obsidian-style `==highlight==` syntax into
 * `<mark class="highlight">` elements.
 *
 * Rules:
 *   - `==text==` → <mark class="highlight">text</mark>
 *   - Content must be non-empty and not purely whitespace.
 *   - `====` (empty or whitespace-only delimiters) is left as plain text.
 *   - Text nodes inside `inlineCode` (or any code parent) are never touched.
 *
 * Modeled on remark-wikilinks: operates on `text` nodes, splices replacement
 * nodes into the parent's children array, and skips code contexts.
 */

import type { Data, Parent, PhrasingContent } from "mdast";
import { splitTextOnMatches } from "./remark-split-text";

export type HighlightProperties = {
  className: string[];
};

export interface HighlightNode extends Parent {
  type: "highlight";
  data: Data & {
    hName: "mark";
    hProperties: HighlightProperties;
  };
  children: PhrasingContent[];
}

declare module "mdast" {
  interface PhrasingContentMap {
    highlight: HighlightNode;
  }
  interface RootContentMap {
    highlight: HighlightNode;
  }
}

/** Remark plugin: converts ==text== into <mark class="highlight"> nodes. */
export function remarkHighlights() {
  // Tempered-token match (`(?!==)` per char) so content can't contain `==` and
  // there's no catastrophic backtracking on `=`-heavy input. Built per-tree so
  // the stateful `g` regex is never shared across concurrent renders.
  const HIGHLIGHT_RE = /==(?:(?!==)[\s\S])+?==/g;

  // Markers inside code contexts stay literal (the shared skip list).
  return splitTextOnMatches<HighlightNode>(
    "==",
    ["code", "inlineCode"],
    HIGHLIGHT_RE,
    (m) => {
      const full = m[0];
      const inner = full.slice(2, -2);
      if (inner.trim() === "") {
        // Whitespace-only (e.g. `==   ==`) is not a highlight — keep it literal.
        return [{ type: "text", value: full }];
      }
      return [
        {
          type: "highlight",
          data: {
            hName: "mark",
            hProperties: { className: ["highlight"] },
          },
          children: [{ type: "text", value: inner }],
        },
      ];
    },
  );
}
