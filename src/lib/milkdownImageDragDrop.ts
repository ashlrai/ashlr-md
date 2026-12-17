/**
 * milkdownImageDragDrop.ts — Pure logic for drag-drop image reordering in
 * Milkdown / ProseMirror editors.
 *
 * Exposes:
 *  - {@link extractImageRefs}  — parse `![[...]]` / `![](<url>)` references out
 *                                of a Markdown string.
 *  - {@link reorderImageInMarkdown} — given source Markdown, move the image at
 *                                     `fromIndex` to `toIndex` in document order
 *                                     and return the updated Markdown string.
 *
 * The reorder helpers operate on the raw Markdown string (not on the ProseMirror
 * document), so they are easy to unit-test without a live editor.
 */

import { proseText } from "./outline";
import { clamp } from "./values";

// ── Regex patterns ─────────────────────────────────────────────────────────────

/**
 * Matches Obsidian-style wiki-image embeds: `![[path]]` or `![[path|alt]]`.
 * Capture group 1 = the full embed token. An embed is one line, as Obsidian
 * and the read view read it: an unclosed `![[` used to pair with a `]]`
 * lines later and take the text between as one embed.
 */
const WIKI_IMAGE_RE = /!\[\[([^\]\r\n]+)\]\]/g;

/**
 * Matches standard Markdown images: `![alt](url)` (alt may be empty).
 * Capture group 1 = alt text, capture group 2 = url.
 */
const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)]+)\)/g;

// ── Types ──────────────────────────────────────────────────────────────────────

export interface ImageRef {
  /** The full matched token, e.g. `![[image.png]]` or `![](assets/img.png)`. */
  token: string;
  /** Character offset where the token starts in the source string. */
  offset: number;
  /** Either `"wiki"` or `"standard"`. */
  kind: "wiki" | "standard";
}

// ── Pure helpers ───────────────────────────────────────────────────────────────

/**
 * `markdown` with every character the page does not read as Markdown text
 * replaced by a NUL, line breaks kept, so offsets stay: front matter,
 * fenced and indented code, HTML blocks, code spans and inline math
 * (`$![](a.png)$` is math), by the Outline's rule ({@link proseText}).
 */
function maskNonText(markdown: string): string {
  return proseText(markdown);
}

/**
 * Extract all image references (wiki-embed and standard) from `markdown` in
 * document order. One in front matter, code or an HTML block is none: the
 * page renders no image for it, and it used to be counted, so a drag moved
 * the image after the one dropped and rewrote the code.
 */
export function extractImageRefs(markdown: string): ImageRef[] {
  const refs: ImageRef[] = [];
  const masked = maskNonText(markdown);

  WIKI_IMAGE_RE.lastIndex = 0;
  for (const m of masked.matchAll(WIKI_IMAGE_RE)) {
    if (m[0].includes("\0")) continue;
    refs.push({ token: m[0], offset: m.index ?? 0, kind: "wiki" });
  }

  MD_IMAGE_RE.lastIndex = 0;
  for (const m of masked.matchAll(MD_IMAGE_RE)) {
    if (m[0].includes("\0")) continue;
    refs.push({ token: m[0], offset: m.index ?? 0, kind: "standard" });
  }

  // Sort by position in the document.
  refs.sort((a, b) => a.offset - b.offset);
  return refs;
}

/**
 * Move the image at `fromIndex` (0-based, in document order) to immediately
 * before the image currently at `toIndex`.
 *
 * - If `fromIndex === toIndex` the source is returned unchanged.
 * - Out-of-range indices are clamped and a no-op is returned rather than
 *   throwing, so callers don't have to guard.
 * - The surrounding text (headings, paragraphs, etc.) is preserved; only the
 *   image tokens are relocated.
 *
 * Returns the updated Markdown string.
 */
export function reorderImageInMarkdown(
  markdown: string,
  fromIndex: number,
  toIndex: number,
): string {
  if (fromIndex === toIndex) return markdown;

  const refs = extractImageRefs(markdown);
  if (refs.length < 2) return markdown;

  // Clamp indices.
  const from = clamp(fromIndex, 0, refs.length - 1);
  const to = clamp(toIndex, 0, refs.length - 1);
  if (from === to) return markdown;

  const dragged = refs[from];

  // Build the string with the dragged token removed first.
  const withoutDragged =
    markdown.slice(0, dragged.offset) +
    markdown.slice(dragged.offset + dragged.token.length);

  // Re-parse positions after removal to find the correct insertion point.
  const refsAfterRemoval = extractImageRefs(withoutDragged);

  // The effective toIndex must account for the removal.
  const effectiveTo = from < to ? to - 1 : to;
  const clampedTo = clamp(effectiveTo, 0, refsAfterRemoval.length);

  // A CRLF document keeps its line breaks.
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";

  if (clampedTo >= refsAfterRemoval.length) {
    // Append after the last remaining image ref.
    const last = refsAfterRemoval[refsAfterRemoval.length - 1];
    const insertAt = last.offset + last.token.length;
    return (
      withoutDragged.slice(0, insertAt) +
      eol +
      dragged.token +
      withoutDragged.slice(insertAt)
    );
  }

  const insertAt = refsAfterRemoval[clampedTo].offset;
  return (
    withoutDragged.slice(0, insertAt) +
    dragged.token +
    eol +
    withoutDragged.slice(insertAt)
  );
}
