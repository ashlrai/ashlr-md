import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createBuilder, createIdResolver } from "vite";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");

/**
 * rehype-katex and mermaid pinned their own katex 0.16 under the root 0.17,
 * so the startup bundle carried two copies of KaTeX (about 260 KB of the
 * 1.6 MB entry chunk) and mermaid a third, and the read view rendered 0.16
 * HTML under 0.17 CSS. The Bun override covers fresh installs and Vite
 * resolves from the root even when an older install left nested copies.
 */
describe("one KaTeX in the dependency tree", () => {
  it("bun.lock has no nested katex", () => {
    const lock = readFileSync(resolve(root, "bun.lock"), "utf8");
    const copies = [...lock.matchAll(/^\s*"([^"]+)": \["katex@/gm)].map((m) => m[1]);
    expect(copies).toEqual(["katex"]);
  });

  it("bundles the root KaTeX for every consumer", async () => {
    const { config, environments } = await createBuilder({ root });
    const client = environments.client;
    const resolveId = createIdResolver(config);
    const rootKatex = await resolveId(client, "katex");
    expect(rootKatex).toBeDefined();
    const app = createRequire(import.meta.url);
    const remarkMath = createRequire(app.resolve("remark-math"));
    for (const importer of [
      app.resolve("rehype-katex"),
      app.resolve("mermaid"),
      remarkMath.resolve("micromark-extension-math"),
      app.resolve("@milkdown/crepe"),
    ]) {
      expect(await resolveId(client, "katex", importer), importer).toBe(rootKatex);
    }
    expect(client.config.resolve.dedupe).toContain("katex");
  });
});
