/**
 * remark-split-text.ts — the traversal every inline-marker remark plugin
 * shares: visit `text` nodes that carry `marker`, split each on `re` matches
 * into the literal slices between matches and the nodes `build` turns a match
 * into, and splice the replacement into the parent's children.
 *
 * `build` answers the nodes a match becomes — `null` leaves the match as
 * part of the surrounding text (the next gap slice covers it), and `[]`
 * deletes it (how remark-comments drops `%%…%%`).
 *
 * The plugin keeps its own `g` regex per tree: a stateful `lastIndex` is
 * never shared across concurrent renders (see remark-highlights).
 */

import type { PhrasingContent, Root, Text } from "mdast";
import { visit } from "unist-util-visit";

export function splitTextOnMatches<N extends PhrasingContent>(
  /** Substring a text node must contain to be worth scanning. */
  marker: string,
  /** Parent `type`s whose text stays literal (code, links, images). */
  skipParents: readonly string[],
  re: RegExp,
  build: (m: RegExpExecArray) => (Text | N)[] | null,
): (tree: Root) => void {
  return (tree: Root) => {
    visit(tree, "text", (node: Text, index, parent) => {
      if (index == null || !parent || !node.value.includes(marker)) return;
      if (skipParents.includes(parent.type)) return;

      const replacement: (Text | N)[] = [];
      let last = 0;
      re.lastIndex = 0;
      let m: RegExpExecArray | null = re.exec(node.value);
      while (m !== null) {
        const nodes = build(m);
        if (nodes !== null) {
          const start = m.index;
          if (start > last) {
            replacement.push({
              type: "text",
              value: node.value.slice(last, start),
            });
          }
          replacement.push(...nodes);
          last = start + m[0].length;
        }
        m = re.exec(node.value);
      }

      if (last === 0) return;
      if (last < node.value.length) {
        replacement.push({ type: "text", value: node.value.slice(last) });
      }
      // An empty replacement (matches consumed but produced no nodes, e.g. a
      // node that is one whole comment) removes the text node; otherwise the
      // slices and new nodes take its place — and none of them re-match `re`,
      // so the visitor continues after them.
      parent.children.splice(index, 1, ...replacement);
      return index + replacement.length;
    });
  };
}
