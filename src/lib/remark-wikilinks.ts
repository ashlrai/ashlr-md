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

import type { Data, Parent, PhrasingContent } from "mdast";
import { splitTextOnMatches } from "./remark-split-text";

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
  // Only plain prose text is rewritten — never inside a link label, image, or
  // code, where splicing siblings would corrupt the surrounding node.
  return splitTextOnMatches<WikilinkNode | WikiembedNode>(
    "[[",
    ["link", "linkReference", "image", "imageReference", "code", "inlineCode"],
    WIKILINK_RE,
    (m) => {
      const [, bang, target, heading, alias] = m;
      // `[[]]`, `[[|x]]` and `![[#Heading]]` name no note: left as text.
      if (target.trim() === "" && (bang === "!" || !heading)) return null;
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
        return [
          {
            type: "wikiembed",
            data: { hName: "div", hProperties: embedProps },
            children: [],
          },
        ];
      }
      return [
        {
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
        },
      ];
    },
  );
}
