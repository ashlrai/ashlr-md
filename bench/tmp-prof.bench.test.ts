// TEMPORARY measurement file — deleted after the perf job. Not a repo test.
import { expect, it } from "vitest";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { unified } from "unified";
import remarkComments from "../src/lib/remark-comments";
import remarkHighlights from "../src/lib/remark-highlights";
import remarkWikilinks from "../src/lib/remark-wikilinks";
import remarkMath from "remark-math";
import remarkCallouts from "../src/lib/remark-callouts";
import remarkBlockIds from "../src/lib/remark-block-ids";
import remarkRehype from "remark-rehype";
import { rehypeRawDom } from "../src/lib/rehype-raw-dom";
import rehypeSanitize from "rehype-sanitize";
import { rehypeTaskLines } from "../src/lib/rehype-task-lines";
import { rehypeSourceLines } from "../src/lib/rehype-source-lines";
import { SANITIZE_SCHEMA } from "../src/lib/sanitizeSchema";
import { parseMarkdown } from "../src/render/pipeline";
import { IncrementalMarkdown } from "../src/render/incremental";
import { largeDocument } from "./document";

const t = (f: () => unknown) => {
  f();
  const runs: number[] = [];
  for (let n = 0; n < 5; n++) {
    const start = performance.now();
    f();
    runs.push(performance.now() - start);
  }
  return Math.min(...runs);
};

it("cold-parse stage costs", () => {
  const source = largeDocument();
  expect(source.length).toBeGreaterThan(100_000);

  // 1. Full parseMarkdown (the app's whole-document path).
  const full = t(() => parseMarkdown(source));

  // 2. Bare remark-parse only.
  const parseOnly = t(() => unified().use(remarkParse).parse(source));

  // 3. parse + each plugin added one at a time.
  const steps: [string, number][] = [];
  const chain = (plugins: unknown[][]) => {
    const run = unified().use(remarkParse);
    for (const p of plugins) run.use(p[0], p[1]);
    return () => run.runSync(run.parse(source), { value: source });
  };
  const plugins: unknown[][] = [
    [remarkFrontmatter], [remarkGfm], [remarkComments], [remarkHighlights],
    [remarkWikilinks], [remarkMath], [remarkCallouts], [remarkBlockIds],
  ];
  const names = ["frontmatter", "gfm", "comments", "highlights", "wikilinks", "math", "callouts", "blockIds"];
  let prev = t(() => unified().use(remarkParse).parse(source));
  steps.push(["parse only", prev]);
  for (const [i, p] of plugins.entries()) {
    const run = unified().use(remarkParse).use(p[0] as never);
    const now = t(() => run.runSync(run.parse(source), { value: source }));
    steps.push([`+${names[i] ?? "plugin"}`, now]);
    prev = now;
  }
  // 4. The rehype side: full remark chain -> rehype -> raw-dom -> sanitize -> task/source lines.
  const remarkChain = chain([
    [remarkFrontmatter], [remarkGfm], [remarkComments], [remarkHighlights],
    [remarkWikilinks], [remarkMath], [remarkCallouts], [remarkBlockIds],
  ]);
  const remarkDone = t(remarkChain);
  const toHast = unified()
    .use(remarkParse).use(remarkFrontmatter).use(remarkGfm).use(remarkComments)
    .use(remarkHighlights).use(remarkWikilinks).use(remarkMath).use(remarkCallouts)
    .use(remarkBlockIds).use(remarkRehype, { allowDangerousHtml: true });
  const rehypeTime = t(() => toHast.runSync(toHast.parse(source), { value: source }));
  const sanitized = unified()
    .use(remarkParse).use(remarkFrontmatter).use(remarkGfm).use(remarkComments)
    .use(remarkHighlights).use(remarkWikilinks).use(remarkMath).use(remarkCallouts)
    .use(remarkBlockIds).use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRawDom).use(rehypeSanitize, SANITIZE_SCHEMA);
  const sanitizeTime = t(() => sanitized.runSync(sanitized.parse(source), { value: source }));

  // 5. IncrementalMarkdown cold render (parse + headings + jsx conversion).
  const engine = new IncrementalMarkdown();
  const coldRender = t(() => engine.render(source));

  // 6. Whole-document detection triggers.
  console.log(JSON.stringify({
    fullParseMs: +full.toFixed(1),
    parseOnlyMs: +parseOnly.toFixed(1),
    steps: steps.map(([n, v]) => [n, +v.toFixed(1)]),
    remarkFullMs: +remarkDone.toFixed(1),
    rehypeSideMs: +rehypeTime.toFixed(1),
    plusRawSanitizeMs: +sanitizeTime.toFixed(1),
    incrementalColdRenderMs: +coldRender.toFixed(1),
  }, null, 1));
});
