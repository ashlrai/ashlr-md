/**
 * remark-wikilinks.ts
 *
 * Remark plugin for Obsidian-style internal links and embeds:
 *   [[target]]            → internal link (rendered by Wikilink.tsx)
 *   [[target|alias]]      → internal link with display text
 *   [[target#heading]]    → link carrying a heading fragment
 *   [[#heading]]          → link to a heading (or `^block`) of this document
 *   ![[target]]           → transclusion / embed (rendered by WikiEmbed.tsx)
 *
 * Modeled on remark-callouts: it rewrites text nodes into custom inline nodes
 * whose `data.hName` / `data.hProperties` make rehype emit a tagged element that
 * Renderer.tsx intercepts. The `data-*` props are allowlisted in the sanitize
 * schema (see lib/sanitizeSchema.ts).
 */

import type { Data, Parent, PhrasingContent, Root, Text } from "mdast";
import { visit } from "unist-util-visit";

export type WikilinkProperties = {
  className: string[];
  dataWikitarget: string;
  dataWikialias: string;
};

export interface WikilinkNode extends Parent {
  type: "wikilink";
  data: Data & {
    hName: "a";
    hProperties: WikilinkProperties;
  };
  children: PhrasingContent[];
}

export type WikiembedProperties = {
  className: string[];
  dataEmbedTarget: string;
  dataEmbedSize?: string;
};

export interface WikiembedNode extends Parent {
  type: "wikiembed";
  data: Data & {
    hName: "div";
    hProperties: WikiembedProperties;
  };
  children: PhrasingContent[];
}

declare module "mdast" {
  interface PhrasingContentMap {
    wikilink: WikilinkNode;
    wikiembed: WikiembedNode;
  }
  interface RootContentMap {
    wikilink: WikilinkNode;
    wikiembed: WikiembedNode;
  }
}

// bang? + [[ target (no ] | #) (#heading)? (|alias)? ]], on one line. A
// paragraph's text node holds its soft line breaks, so an unclosed `[[`
// used to pair with a `]]` lines later; Obsidian and mdopener-mcp's
// `export_metadata` end a link on its own line.
// The target may be empty before a heading: `[[#Heading]]` and `[[#^block]]`
// link to this document (an embed of one is left as text).
const WIKILINK_RE = /(!)?\[\[([^\]|#\r\n]*)(?:#([^\]|\r\n]+))?(?:\|([^\]\r\n]+))?\]\]/g;

export function remarkWikilinks() {
  return (tree: Root) => {
    visit(tree, "text", (node: Text, index, parent) => {
      if (index == null || !parent || !node.value.includes("[[")) return;
      // Only rewrite plain prose text — never inside a link label, image, or
      // code, where splicing siblings would corrupt the surrounding node.
      if (
        [
          "link",
          "linkReference",
          "image",
          "imageReference",
          "code",
          "inlineCode",
        ].includes(parent.type)
      ) {
        return;
      }

      const replacement: (Text | WikilinkNode | WikiembedNode)[] = [];
      let last = 0;
      WIKILINK_RE.lastIndex = 0;
      let m: RegExpExecArray | null = WIKILINK_RE.exec(node.value);
      while (m !== null) {
        const [full, bang, target, heading, alias] = m;
        const start = m.index;
        // `[[]]`, `[[|x]]` and `![[#Heading]]` name no note: left as text.
        if (target.trim() === "" && (bang === "!" || !heading)) {
          m = WIKILINK_RE.exec(node.value);
          continue;
        }
        if (start > last) {
          replacement.push({ type: "text", value: node.value.slice(last, start) });
        }
        const fullTarget = heading ? `${target}#${heading}` : target;
        // A link into this document shows the heading alone, as Obsidian does.
        const label =
          alias ??
          (heading ? (target.trim() ? `${target} › ${heading}` : heading) : target);

        if (bang === "!") {
          // For embeds the `|alias` slot is Obsidian's size hint (e.g.
          // `![[img.png|300]]` or `|300x200`). Pass it through for images.
          const embedProps: WikiembedProperties = {
            className: ["wikiembed"],
            dataEmbedTarget: fullTarget,
          };
          if (alias) embedProps.dataEmbedSize = alias;
          replacement.push({
            type: "wikiembed",
            data: { hName: "div", hProperties: embedProps },
            children: [],
          });
        } else {
          replacement.push({
            type: "wikilink",
            data: {
              hName: "a",
              hProperties: {
                className: ["wikilink"],
                dataWikitarget: fullTarget,
                dataWikialias: label,
              },
            },
            children: [{ type: "text", value: label }],
          });
        }
        last = start + full.length;
        m = WIKILINK_RE.exec(node.value);
      }

      if (replacement.length === 0) return;
      if (last < node.value.length) {
        replacement.push({ type: "text", value: node.value.slice(last) });
      }
      parent.children.splice(index, 1, ...replacement);
      // Continue after the inserted nodes (their text slices have no "[[").
      return index + replacement.length;
    });
  };
}
