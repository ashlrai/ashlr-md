import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IncrementalMarkdown } from "../render/incremental";
import { mathRuntime, mathSettled } from "./math";
import { parseHeadings } from "./outline";

const html = (view: IncrementalMarkdown, source: string) =>
  renderToStaticMarkup(createElement(Fragment, null, view.render(source)));

const prose = "# Title\n\nNo formula here, only a price of 5 dollars.\n";
const inline = "# Energy $E=mc^2$\n\nInline $x+1$ math.\n";
// A ```math fence holds no `$`, so it is parsed in chunks like plain prose.
const fenced = `${"A paragraph of prose.\n\n".repeat(80)}\`\`\`math\nx+1\n\`\`\`\n`;

// One test: each step depends on KaTeX being loaded, or not, by the step before.
describe("KaTeX loads when a document first holds math", () => {
  it("shows TeX source first, then renders once KaTeX has loaded", async () => {
    const plain = new IncrementalMarkdown();
    const plainOutput = plain.render(prose);
    expect(parseHeadings(prose).map((h) => h.slug)).toEqual(["title"]);
    // Neither the page nor the Outline asked for KaTeX.
    await mathSettled();
    expect(mathRuntime()).toBeUndefined();

    const view = new IncrementalMarkdown();
    const chunked = new IncrementalMarkdown();
    expect(html(view, inline)).toContain('<code class="language-math">x+1</code>');
    expect(html(chunked, fenced)).toContain('<code class="language-math">x+1');
    expect(chunked.stats.wholeDocument).toBe(false);
    const chunks = chunked.stats.parsedChunks;
    expect(chunks).toBeGreaterThan(1);
    expect(parseHeadings(inline).map((h) => h.slug)).toEqual(["energy-emc2"]);

    // Rendering the math asked for KaTeX, and an export waits for it.
    await mathSettled();
    expect(mathRuntime()).toBeDefined();

    // The same views, given the same source, now render the math.
    const rendered = html(view, inline);
    expect(rendered).toContain('class="katex"');
    expect(rendered).not.toContain("language-math");
    expect(rendered).toBe(html(new IncrementalMarkdown(), inline));
    expect(html(chunked, fenced)).toBe(html(new IncrementalMarkdown(), fenced));
    // Only the chunk that holds the formula was parsed again.
    expect(chunked.stats.parsedChunks).toBe(1);
    expect(chunked.stats.reusedChunks).toBe(chunks - 1);
    expect(parseHeadings(inline).map((h) => h.slug)).toEqual(["energy-emc2emc2emc2"]);

    // A document with no math is not parsed again.
    expect(plain.render(prose)).toBe(plainOutput);
  });
});

describe("KaTeX stays out of the startup chunk", () => {
  it("is imported only by lib/math.ts, dynamically", () => {
    const src = resolve(__dirname, "..");
    const files = (readdirSync(src, { recursive: true }) as string[]).filter(
      (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file),
    );
    // `katex.min.css?raw` (the export and copy paths) is a string, not KaTeX.
    const users = files.filter((file) =>
      /(?:from|import)\s*\(?\s*"(?:rehype-)?katex(?:\/[^"?]*)?"/.test(
        readFileSync(join(src, file), "utf8"),
      ),
    );
    expect(users).toEqual([join("lib", "math.ts")]);
    const math = readFileSync(join(src, "lib", "math.ts"), "utf8");
    expect(math).not.toMatch(/^import\s[^;]*"(?:rehype-)?katex/m);
  });
});
