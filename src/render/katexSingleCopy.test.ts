import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");

/**
 * rehype-katex and mermaid pinned their own katex 0.16 under the root 0.17,
 * so the startup bundle carried two copies of KaTeX (about 260 KB of the
 * 1.6 MB entry chunk) and mermaid a third, and the read view rendered 0.16
 * HTML under 0.17 CSS. The `overrides` entry in package.json keeps one copy.
 */
describe("one KaTeX in the dependency tree", () => {
  it("bun.lock has no nested katex", () => {
    const lock = readFileSync(resolve(root, "bun.lock"), "utf8");
    const copies = [...lock.matchAll(/^\s*"([^"]+)": \["katex@/gm)].map((m) => m[1]);
    expect(copies).toEqual(["katex"]);
  });

  it("the packages that use katex get the root copy", () => {
    for (const user of ["rehype-katex", "mermaid", "micromark-extension-math"]) {
      expect(
        existsSync(resolve(root, "node_modules", user, "node_modules/katex")),
      ).toBe(false);
    }
  });
});
