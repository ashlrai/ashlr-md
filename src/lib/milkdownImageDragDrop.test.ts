/**
 * milkdownImageDragDrop.test.ts — unit + integration tests for the
 * Milkdown drag-drop image reorder helpers.
 *
 * Covers:
 *   - extractImageRefs(): detection of wiki-embed and standard Markdown images
 *   - reorderImageInMarkdown(): move, boundary, no-op, and corruption-guard cases
 */

import { describe, expect, it } from "vitest";
import { extractImageRefs, reorderImageInMarkdown } from "./milkdownImageDragDrop";

// ── extractImageRefs ──────────────────────────────────────────────────────────

describe("extractImageRefs", () => {
  it("finds a single standard Markdown image", () => {
    const refs = extractImageRefs("Hello ![](img.png) world");
    expect(refs).toHaveLength(1);
    expect(refs[0].token).toBe("![](img.png)");
    expect(refs[0].kind).toBe("standard");
  });

  it("finds a single wiki-embed image", () => {
    const refs = extractImageRefs("![[photo.png]]");
    expect(refs).toHaveLength(1);
    expect(refs[0].kind).toBe("wiki");
    expect(refs[0].token).toBe("![[photo.png]]");
  });

  it("returns refs in document order for mixed content", () => {
    const md = "![[first.png]]\n\nSome text\n\n![](second.png)";
    const refs = extractImageRefs(md);
    expect(refs).toHaveLength(2);
    expect(refs[0].token).toBe("![[first.png]]");
    expect(refs[1].token).toBe("![](second.png)");
  });

  it("returns an empty array when there are no images", () => {
    expect(extractImageRefs("# Heading\n\nJust text.")).toHaveLength(0);
  });

  it("correctly records the offset of each image", () => {
    const md = "abc ![](a.png) def ![](b.png)";
    const refs = extractImageRefs(md);
    expect(refs[0].offset).toBe(md.indexOf("![](a.png)"));
    expect(refs[1].offset).toBe(md.indexOf("![](b.png)"));
  });

  it("reads a wiki embed on one line, as Obsidian does", () => {
    const md = "![[open\ntext\n![[b.png]]";
    const refs = extractImageRefs(md);
    expect(refs.map((r) => r.token)).toEqual(["![[b.png]]"]);
    expect(refs[0].offset).toBe(md.indexOf("![[b.png]]"));
  });
});

// ── reorderImageInMarkdown ────────────────────────────────────────────────────

describe("reorderImageInMarkdown", () => {
  const twoImages = "![](a.png)\n\nSome text\n\n![](b.png)";
  const threeImages = "![](a.png)\n![](b.png)\n![](c.png)";

  it("swaps first and second image by moving index 1 before index 0", () => {
    // Moving the second image (b) to before the first (a) produces: b … a.
    const result = reorderImageInMarkdown(twoImages, 1, 0);
    const refs = extractImageRefs(result);
    expect(refs[0].token).toBe("![](b.png)");
    expect(refs[1].token).toBe("![](a.png)");
  });

  it("moves the last image to the first position", () => {
    const result = reorderImageInMarkdown(threeImages, 2, 0);
    const refs = extractImageRefs(result);
    expect(refs[0].token).toBe("![](c.png)");
    expect(refs[1].token).toBe("![](a.png)");
    expect(refs[2].token).toBe("![](b.png)");
  });

  it("returns the source unchanged when fromIndex === toIndex", () => {
    expect(reorderImageInMarkdown(twoImages, 0, 0)).toBe(twoImages);
  });

  it("returns the source unchanged when there is only one image", () => {
    const md = "![](only.png)";
    expect(reorderImageInMarkdown(md, 0, 1)).toBe(md);
  });

  it("does not corrupt non-image text content", () => {
    const md = "# Title\n\n![](a.png)\n\nParagraph.\n\n![](b.png)\n\nFooter.";
    const result = reorderImageInMarkdown(md, 0, 1);
    expect(result).toContain("# Title");
    expect(result).toContain("Paragraph.");
    expect(result).toContain("Footer.");
  });

  it("clamps an out-of-range fromIndex (above) and returns source unchanged", () => {
    // fromIndex 99 clamps to last (1); toIndex 1 equals clamped from → no-op.
    const result = reorderImageInMarkdown(twoImages, 99, 1);
    // No corruption: both images still present.
    const refs = extractImageRefs(result);
    expect(refs).toHaveLength(2);
  });

  it("preserves all image tokens after reorder (no token lost or duplicated)", () => {
    const result = reorderImageInMarkdown(threeImages, 1, 0);
    const refs = extractImageRefs(result);
    expect(refs).toHaveLength(3);
    const tokens = refs.map((r) => r.token).sort();
    expect(tokens).toEqual(["![](a.png)", "![](b.png)", "![](c.png)"].sort());
  });

  it("handles wiki-embed images alongside standard images (swap: move index 1 before 0)", () => {
    const md = "![[wiki.png]]\n\n![](std.png)";
    // Move std (index 1) before wiki (index 0) → std comes first.
    const result = reorderImageInMarkdown(md, 1, 0);
    const refs = extractImageRefs(result);
    expect(refs[0].token).toBe("![](std.png)");
    expect(refs[1].token).toBe("![[wiki.png]]");
  });
});

describe("image refs read as the page reads them", () => {
  it("leaves out images in code, code spans and HTML blocks", () => {
    // The page renders no image for them, so the rendered images' indices
    // used to point one image off and a drag rewrote the code sample.
    const md = [
      "![](a.png)",
      "",
      "```md",
      "![](code.png)",
      "```",
      "",
      "`![[span.png]]` and ![[b.png]]",
      "",
      "    ![](indented.png)",
      "",
      "<div>",
      "![](html.png)",
      "</div>",
      "",
      "![](c.png)",
    ].join("\n");
    expect(extractImageRefs(md).map((r) => r.token)).toEqual([
      "![](a.png)",
      "![[b.png]]",
      "![](c.png)",
    ]);
    const moved = reorderImageInMarkdown(md, 2, 0);
    expect(moved).toContain("```md\n![](code.png)\n```");
    expect(extractImageRefs(moved).map((r) => r.token)).toEqual([
      "![](c.png)",
      "![](a.png)",
      "![[b.png]]",
    ]);
  });

  it("leaves out images in inline math", () => {
    // remark-math renders `$...$` as math, with no image in it.
    const md = "Math $![](m.png)$ and ![](a.png)\n\n![](b.png)\n";
    expect(extractImageRefs(md).map((r) => r.token)).toEqual([
      "![](a.png)",
      "![](b.png)",
    ]);
  });

  it("keeps CRLF line breaks", () => {
    const md = "![](a.png)\r\n\r\n![](b.png)\r\n";
    const moved = reorderImageInMarkdown(md, 1, 0);
    expect(moved).toBe("![](b.png)\r\n![](a.png)\r\n\r\n\r\n");
    expect(moved.replace(/\r\n/g, "")).not.toContain("\n");
  });
});
