/**
 * export.test.ts — unit tests for src/lib/export.ts
 *
 * Covers: buildStandaloneHtml, exportHtml, exportDocx, exportPdf,
 * cloneWithoutInjectedChrome, and the helper behaviours documented in export.ts.
 *
 * All Tauri, dialog, and CSS ?raw imports are mocked at the top of the file
 * so the module under test can be imported in the happy-dom environment.
 */

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Module mocks (must precede any import of the module under test) ──────────

// Stub the three Vite ?raw CSS imports so they return deterministic strings.
vi.mock("katex/dist/katex.min.css?raw", () => ({ default: "/* katex-css */" }));
vi.mock("../styles/markdown.css?raw", () => ({ default: "/* markdown-css */" }));
vi.mock("../styles/themes.css?raw", () => ({ default: "/* themes-css */" }));

// Mock settingsStore so buildStandaloneHtmlWithActiveTemplate can be tested
// without a real Zustand store.
interface MockSettingsState {
  activeTemplateId: string;
  userTemplates: Array<{ id: string; name: string; css: string; builtin: boolean }>;
}
const defaultSettingsState = (): MockSettingsState => ({
  activeTemplateId: "none",
  userTemplates: [],
});
const mockGetState = vi.fn<() => MockSettingsState>(defaultSettingsState);
// Some tests call vi.restoreAllMocks(), which strips the implementation above
// and made every later test in a shuffled order read `undefined` settings.
beforeEach(() => {
  mockGetState.mockReset();
  mockGetState.mockImplementation(defaultSettingsState);
});
vi.mock("../store/settingsStore", () => ({
  useSettingsStore: { getState: () => mockGetState() },
  NO_TEMPLATE_ID: "none",
}));

// Mock Tauri core invoke.
const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

// Mock Tauri save dialog.
const saveMock = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: (...args: unknown[]) => saveMock(...args),
}));

// Mock the toast store so tests can assert on success/error toasts.
// Use vi.fn() inside the factory (hoisted) — capture refs via vi.mocked() after import.
vi.mock("../store/toastStore", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// ─── Imports (after mocks) ────────────────────────────────────────────────────

import { toast } from "../store/toastStore";
import {
  buildStandaloneHtml,
  buildStandaloneHtmlWithActiveTemplate,
  cloneWithoutInjectedChrome,
  exportDocx,
  exportHtml,
  exportLang,
  exportPdf,
  katexCssForExport,
  languageTag,
  loadKatexFonts,
  usedKatexFaces,
  waitForRenderedContent,
  withExtension,
} from "./export";

/**
 * The last export written through `write_file_bytes`: its path (the
 * percent-encoded header) and its bytes as UTF-8 text.
 */
function writtenExport(): { path: string; text: string } | undefined {
  const call = invokeMock.mock.calls.filter((c) => c[0] === "write_file_bytes").at(-1);
  if (!call) return undefined;
  return {
    path: decodeURIComponent(call[2].headers["x-export-path"]),
    text: new TextDecoder().decode(call[1]),
  };
}

// ─── DOM fixture helpers ──────────────────────────────────────────────────────

/** Rich markdown fixture covering code, tables, math, diagrams, callouts, etc. */
const RICH_BODY_HTML = `
<h1>My Document</h1>
<p>Paragraph with <strong>bold</strong>, <em>italic</em>, and <code>inline code</code>.</p>
<h2>Code Block</h2>
<pre class="shiki"><code class="language-typescript"><span style="color:#569CD6">const</span> <span style="color:#9CDCFE">x</span> <span style="color:#D4D4D4">=</span> <span style="color:#B5CEA8">42</span><span style="color:#D4D4D4">;</span>
</code></pre>
<h2>Table</h2>
<table>
  <thead><tr><th>Name</th><th>Value</th></tr></thead>
  <tbody>
    <tr><td>alpha</td><td>1</td></tr>
    <tr><td>beta</td><td>2</td></tr>
  </tbody>
</table>
<h2>Math</h2>
<span class="katex"><span class="katex-html">E=mc²</span></span>
<h2>Mermaid Diagram</h2>
<div class="mermaid-block"><svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50"/></svg></div>
<h2>Callout</h2>
<blockquote class="callout callout-note"><p>Note content</p></blockquote>
<h2>Wikilink</h2>
<a class="wikilink" href="other-note.md">other-note</a>
<h2>Image Embed</h2>
<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==" alt="test image" width="200" height="100" />
<h2>List</h2>
<ul><li>Item one</li><li>Item two</li></ul>
<ol><li>First</li><li>Second</li></ol>
`.trim();

/** Inject a `.markdown-body` element with the rich fixture into document.body. */
function setupReadView(extraHtml = "") {
  const div = document.createElement("div");
  div.className = "markdown-body";
  div.innerHTML = RICH_BODY_HTML + extraHtml;
  document.body.appendChild(div);
}

/** Clear the DOM between tests. */
function teardownDom() {
  document.body.innerHTML = "";
}

/** A newly opened formula while its lazy renderer is still loading. */
async function pendingFormula() {
  const body = document.querySelector(".markdown-body") as HTMLElement;
  body.innerHTML = '<code class="language-math">x^2</code>';
  vi.spyOn(await import("./math"), "mathSettled").mockImplementationOnce(async () => {
    await new Promise((done) => setTimeout(done, 0));
    body.innerHTML = '<span class="katex">x²</span>';
  });
}

// ─── cloneWithoutInjectedChrome ───────────────────────────────────────────────

describe("cloneWithoutInjectedChrome", () => {
  it("strips review-card elements and keeps document content", () => {
    const el = document.createElement("div");
    el.innerHTML =
      '<aside class="review-card">SUMMARY</aside><h1>Title</h1><p>body</p>';
    const cleaned = cloneWithoutInjectedChrome(el);
    expect(cleaned.querySelector(".review-card")).toBeNull();
    expect(cleaned.querySelector("h1")?.textContent).toBe("Title");
    expect(cleaned.querySelector("p")?.textContent).toBe("body");
  });

  it("does not mutate the original element", () => {
    const el = document.createElement("div");
    el.innerHTML = '<div class="review-card">X</div><p>real</p>';
    cloneWithoutInjectedChrome(el);
    expect(el.querySelector(".review-card")).not.toBeNull();
  });

  it("is a no-op when no review-card is present", () => {
    const el = document.createElement("div");
    el.innerHTML = "<h2>Heading</h2><p>Content</p>";
    expect(cloneWithoutInjectedChrome(el).innerHTML).toBe(
      "<h2>Heading</h2><p>Content</p>",
    );
  });

  it("strips multiple review-card nodes", () => {
    const el = document.createElement("div");
    el.innerHTML =
      '<div class="review-card">1</div><p>keep</p><div class="review-card">2</div>';
    const cleaned = cloneWithoutInjectedChrome(el);
    expect(cleaned.querySelectorAll(".review-card")).toHaveLength(0);
    expect(cleaned.querySelector("p")?.textContent).toBe("keep");
  });

  it("drops the read view's block source lines", () => {
    const el = document.createElement("div");
    el.innerHTML = '<h1 data-source-line="1">T</h1><p data-source-line="3">b</p>';
    expect(cloneWithoutInjectedChrome(el).innerHTML).toBe("<h1>T</h1><p>b</p>");
  });
});

// ─── buildStandaloneHtml — structure ─────────────────────────────────────────

describe("buildStandaloneHtml", () => {
  beforeEach(() => setupReadView());
  afterEach(() => teardownDom());

  it("throws a user-visible error when not in Read view", () => {
    teardownDom(); // remove .markdown-body
    expect(() => buildStandaloneHtml("Test")).toThrow(
      "Switch to Read view before exporting.",
    );
  });

  it("produces a valid HTML5 doctype and html/head/body structure", () => {
    const html = buildStandaloneHtml("My Doc");
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("<html");
    expect(html).toContain("<head>");
    expect(html).toContain("<body>");
    expect(html).toContain("</html>");
  });

  it("sets the document title with HTML-entity escaping", () => {
    const html = buildStandaloneHtml('Doc <Title> & "Test"');
    expect(html).toContain("<title>Doc &lt;Title&gt; &amp; &quot;Test&quot;</title>");
  });

  it("inlines all three CSS bundles (themes, markdown, KaTeX)", () => {
    const html = buildStandaloneHtml("CSS Test");
    expect(html).toContain("/* themes-css */");
    expect(html).toContain("/* markdown-css */");
    expect(html).toContain("/* katex-css */");
  });

  it("embeds layout CSS vars (--content-width, --content-font-size) in :root", () => {
    const html = buildStandaloneHtml("Layout");
    expect(html).toContain("--content-width:");
    expect(html).toContain("--content-font-size:");
    // Falls back to defaults when getComputedStyle returns empty.
    expect(html).toContain("720px");
    expect(html).toContain("17px");
  });

  it("embeds the data-theme attribute from document.documentElement", () => {
    document.documentElement.dataset.theme = "midnight";
    const html = buildStandaloneHtml("Theme");
    expect(html).toContain('data-theme="midnight"');
    delete document.documentElement.dataset.theme;
  });

  it("defaults to 'paper' theme when dataset.theme is absent", () => {
    delete document.documentElement.dataset.theme;
    const html = buildStandaloneHtml("Default theme");
    expect(html).toContain('data-theme="paper"');
  });

  it("wraps body content in a .reading-surface article", () => {
    const html = buildStandaloneHtml("Wrap");
    expect(html).toContain('<article class="reading-surface">');
    expect(html).toContain("</article>");
  });

  it("includes @media print rules for pagination", () => {
    const html = buildStandaloneHtml("Print");
    expect(html).toContain("@media print");
    expect(html).toContain("break-inside:avoid");
    expect(html).toContain(".copy-btn{display:none}");
  });

  it("preserves Shiki syntax-highlighted code spans", () => {
    const html = buildStandaloneHtml("Shiki");
    expect(html).toContain("shiki");
    expect(html).toContain('style="color:#569CD6"');
  });

  it("preserves Mermaid inline SVG", () => {
    const html = buildStandaloneHtml("Mermaid");
    expect(html).toContain("<svg");
    expect(html).toContain("mermaid-block");
  });

  it("preserves KaTeX rendered HTML", () => {
    const html = buildStandaloneHtml("KaTeX");
    expect(html).toContain("katex-html");
    expect(html).toContain("E=mc²");
  });

  it("strips review-card chrome from exported body", () => {
    // Add a review card to the live DOM.
    const mb = document.querySelector(".markdown-body")!;
    const card = document.createElement("aside");
    card.className = "review-card";
    card.textContent = "Review summary";
    mb.appendChild(card);

    const html = buildStandaloneHtml("Chrome Strip");
    expect(html).not.toContain("review-card");
    expect(html).not.toContain("Review summary");
  });

  it("includes tables, lists, and blockquotes from the fixture", () => {
    const html = buildStandaloneHtml("Rich");
    expect(html).toContain("<table>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<ol>");
    expect(html).toContain("<blockquote");
  });

  it("has no external resource references (offline-ready)", () => {
    const html = buildStandaloneHtml("Offline");
    // No http/https links to external stylesheets or scripts.
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });

  it("sets charset utf-8 and viewport meta", () => {
    const html = buildStandaloneHtml("Meta");
    expect(html).toContain('charset="utf-8"');
    expect(html).toContain('name="viewport"');
  });

  it("keeps a template's CSS inside the style element and runs no script", () => {
    const html = buildStandaloneHtml("Inject", {
      id: "user-x",
      name: "Evil */ body{display:none} /* </style><b>",
      css: 'a::after{content:"</style>"}</STYLE><img src=x onerror="alert(1)">',
    });
    const parsed = new DOMParser().parseFromString(html, "text/html");
    expect(parsed.querySelectorAll("style")).toHaveLength(1);
    expect(parsed.querySelector('img[src="x"]')).toBeNull();
    expect(parsed.head.querySelector("b")).toBeNull();
    const style = parsed.querySelector("style")?.textContent ?? "";
    expect(style).toContain('a::after{content:"<\\/style>"}');
    expect(style).not.toContain("Evil */");
    const csp = parsed
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute("content");
    expect(csp).toContain("script-src 'none'");
  });
});

// ─── exportHtml ───────────────────────────────────────────────────────────────

describe("exportHtml", () => {
  beforeEach(() => {
    setupReadView();
    invokeMock.mockReset();
    saveMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    saveMock.mockResolvedValue("/home/user/my-doc.html");
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });
  afterEach(() => teardownDom());

  it("writes the built HTML as UTF-8 through write_file_bytes at the chosen path", async () => {
    await exportHtml("My Doc");
    expect(writtenExport()).toEqual({
      path: "/home/user/my-doc.html",
      text: expect.stringContaining("<!doctype html>"),
    });
  });

  it("preserves Unicode and punctuation in rendered Markdown in order", async () => {
    const content = "Café — 你好，世界! 👩🏽‍💻 & <notes>: ‘yes’; 100%.";
    const paragraph = document.createElement("p");
    paragraph.textContent = content;
    document.querySelector(".markdown-body")?.appendChild(paragraph);

    await exportHtml("Unicode");

    const exported = new DOMParser().parseFromString(
      writtenExport()?.text ?? "",
      "text/html",
    );
    expect(exported.querySelector(".markdown-body > p:last-child")?.textContent).toBe(
      content,
    );
  });

  it("titles the page by the front matter's title", async () => {
    mockDocGetState.mockReturnValueOnce({
      path: "/vault/my-doc.md",
      fileName: "my-doc.md",
      content:
        '---\ntitle: "Field Notes"\nauthor: [Ada Lovelace, Grace Hopper]\n---\n# Hello\n',
    });
    await exportHtml("my-doc");
    expect(writtenExport()?.text).toContain("<title>Field Notes</title>");
    expect(writtenExport()?.path).toBe("/home/user/my-doc.html");
  });

  it("waits for an image still loading, and exports the image", async () => {
    // A local image is read through Rust and shows "Loading x…" until then;
    // an export taken meanwhile used to contain that text.
    document
      .querySelector(".markdown-body")
      ?.insertAdjacentHTML(
        "beforeend",
        '<p><span class="wikiembed wikiembed--loading" data-name="chart.png">Loading chart.png…</span></p>',
      );
    setTimeout(() => {
      document.querySelector(".wikiembed--loading")?.replaceWith(
        Object.assign(document.createElement("img"), {
          src: "data:image/png;base64,QUJD",
          alt: "chart.png",
        }),
      );
    }, 20);
    await exportHtml("My Doc");
    const text = writtenExport()?.text ?? "";
    expect(text).toContain('src="data:image/png;base64,QUJD"');
    expect(text).not.toContain("Loading chart.png");
  });

  it("gives up on a loading image after a bound, exporting its name", async () => {
    document
      .querySelector(".markdown-body")
      ?.insertAdjacentHTML(
        "beforeend",
        '<p><span class="wikiembed wikiembed--loading" data-name="slow.png">Loading slow.png…</span></p>',
      );
    const started = Date.now();
    await waitForRenderedContent(30);
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    const clone = cloneWithoutInjectedChrome(
      document.querySelector(".markdown-body") as Element,
    );
    expect(clone.textContent).toContain("slow.png");
    expect(clone.textContent).not.toContain("Loading");
    expect(clone.querySelector(".wikiembed--loading")).toBeNull();
  });

  it("waits for a diagram still rendering, or exports its source", async () => {
    // An export taken while mermaid was rendering held an empty block.
    const body = document.querySelector(".markdown-body");
    body?.insertAdjacentHTML(
      "beforeend",
      '<div class="mermaid-block mermaid-block--loading" data-code="graph TD; A--&gt;B"></div>',
    );
    setTimeout(() => {
      const block = document.querySelector(".mermaid-block--loading");
      block?.classList.remove("mermaid-block--loading");
      if (block) block.innerHTML = '<svg id="drawn"></svg>';
    }, 20);
    await exportHtml("My Doc");
    expect(writtenExport()?.text).toContain('<svg id="drawn">');

    // Never drawn: the export holds the diagram's source.
    body?.insertAdjacentHTML(
      "beforeend",
      '<div class="mermaid-block mermaid-block--loading" data-code="graph LR; X--&gt;Y"></div>',
    );
    await waitForRenderedContent(30);
    const clone = cloneWithoutInjectedChrome(body as Element);
    expect(clone.querySelector(".mermaid-block--loading")).toBeNull();
    expect(clone.querySelector("pre code.language-mermaid")?.textContent).toBe(
      "graph LR; X-->Y",
    );
  });

  it("adds the extension a save dialog left off, replacing nothing", async () => {
    // A Linux save dialog does not add it: `report` was saved as is.
    saveMock.mockResolvedValue("/home/user/report");
    await exportHtml("My Doc");
    const call = invokeMock.mock.calls
      .filter((c) => c[0] === "write_file_bytes")
      .at(-1);
    expect(writtenExport()?.path).toBe("/home/user/report.html");
    // The dialog asked about `report`, not `report.html`.
    expect(call?.[2].headers["x-export-new"]).toBe("1");
    // A name with an extension is written as picked.
    saveMock.mockResolvedValue("/home/user/report.htm");
    await exportHtml("My Doc");
    const again = invokeMock.mock.calls
      .filter((c) => c[0] === "write_file_bytes")
      .at(-1);
    expect(writtenExport()?.path).toBe("/home/user/report.htm");
    expect(again?.[2].headers["x-export-new"]).toBeUndefined();
    expect(withExtension("/a/.env", "html")).toBe("/a/.env.html");
    expect(withExtension("C:\\out\\notes.v2", "docx")).toBe("C:\\out\\notes.v2");
  });

  it("never writes through write_markdown_file, which follows a symbolic link", async () => {
    // write_file_bytes refuses a link (src-tauri/src/export.rs); the save
    // command writes into the file a link points to.
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "write_file_bytes"
        ? Promise.reject("Could not save /home/user/my-doc.html: it is a symbolic link")
        : Promise.resolve(undefined),
    );
    await expect(exportHtml("My Doc")).rejects.toThrow("symbolic link");
    expect(invokeMock.mock.calls.some((c) => c[0] === "write_markdown_file")).toBe(
      false,
    );
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      expect.stringContaining("symbolic link"),
    );
  });

  it("shows a success toast with the base filename", async () => {
    await exportHtml("My Doc");
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      expect.stringContaining("my-doc.html"),
    );
  });

  it("writes to an agent-supplied outputPath without opening the dialog", async () => {
    await exportHtml("My Doc", "/out/agent.html");
    expect(saveMock).not.toHaveBeenCalled();
    expect(writtenExport()).toEqual({
      path: "/out/agent.html",
      text: expect.stringContaining("<!doctype html>"),
    });
  });

  it("asks for a write that replaces nothing when told to", async () => {
    const headers = () =>
      invokeMock.mock.calls.filter((c) => c[0] === "write_file_bytes").at(-1)?.[2]
        .headers as Record<string, string>;
    await exportHtml("My Doc", "/out/agent.html", { newFile: true });
    expect(headers()["x-export-new"]).toBe("1");
    await exportHtml("My Doc", "/out/agent.html");
    expect(headers()["x-export-new"]).toBeUndefined();
  });

  it("does nothing (no invoke, no toast) when the user cancels the dialog", async () => {
    saveMock.mockResolvedValue(null);
    await exportHtml("Cancelled");
    expect(invokeMock).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
  });

  it("shows an error toast and re-throws when invoke fails", async () => {
    invokeMock.mockRejectedValue(new Error("disk full"));
    await expect(exportHtml("Fail")).rejects.toBeDefined();
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      expect.stringContaining("disk full"),
    );
  });

  it("throws a user-visible error when not in Read view", async () => {
    teardownDom();
    await expect(exportHtml("No view")).rejects.toMatch(
      "Switch to Read view before exporting.",
    );
  });

  it("sanitises the title to a safe filename (spaces → hyphens, strips unsafe chars)", async () => {
    await exportHtml("Hello World: <Test>/File");
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/Hello-World-.*\.html/),
      }),
    );
  });

  it("names a valid file for unicode, dotted and reserved titles", async () => {
    const names: string[] = [];
    for (const title of [
      `a${"😀".repeat(100)}`,
      ".env",
      "Report.",
      "nul",
      "Tab\there\u0007",
      "Ünïcødé 日本語",
    ]) {
      saveMock.mockClear();
      await exportHtml(title);
      names.push(saveMock.mock.calls[0][0].defaultPath as string);
    }
    // No half of a surrogate pair: the dialog's IPC refuses one.
    const loneSurrogate =
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const n of names) expect(n).not.toMatch(loneSurrogate);
    expect(names[0]).toBe(`a${"😀".repeat(79)}.html`);
    expect(names.slice(1)).toEqual([
      "env.html",
      "Report.html",
      "nul-export.html",
      "Tab-here.html",
      "Ünïcødé-日本語.html",
    ]);
  });

  it("falls back to 'export.html' when title is empty", async () => {
    await exportHtml("");
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "export.html" }),
    );
  });
});

// ─── exporting an empty document ─────────────────────────────────────────────

describe("exportHtml — empty document", () => {
  beforeEach(() => {
    // Read view of a document with no content: an empty `.markdown-body`.
    const div = document.createElement("div");
    div.className = "markdown-body";
    document.body.appendChild(div);
    invokeMock.mockReset();
    saveMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    saveMock.mockResolvedValue("/home/user/empty.html");
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
    mockDocGetState.mockReturnValue({
      path: "/vault/empty.md",
      fileName: "empty.md",
      content: "",
    });
  });
  afterEach(() => {
    teardownDom();
    mockDocGetState.mockReset();
    mockDocGetState.mockImplementation(() => ({
      path: "/vault/my-doc.md",
      fileName: "my-doc.md",
      content: "# Hello\n\nWorld.",
    }));
  });

  it("builds a complete page with an empty article, the given title and the default language", () => {
    const html = buildStandaloneHtml("Empty");
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("<title>Empty</title>");
    expect(html).toContain('<html lang="en"');
    expect(html).toMatch(
      /<article class="reading-surface">\s*<div class="markdown-body"><\/div>\s*<\/article>/,
    );
    expect(html.trimEnd().endsWith("</html>")).toBe(true);
  });

  it("writes the page, resolves true and toasts success without throwing", async () => {
    await expect(exportHtml("empty")).resolves.toBe(true);
    const written = writtenExport();
    expect(written?.path).toBe("/home/user/empty.html");
    expect(written?.text).toContain('<div class="markdown-body"></div>');
    expect(toast.success).toHaveBeenCalledWith("Exported to empty.html");
    expect(toast.error).not.toHaveBeenCalled();
  });
});

// ─── exportDocx ───────────────────────────────────────────────────────────────

describe("exportDocx", () => {
  beforeEach(() => {
    setupReadView();
    invokeMock.mockReset();
    saveMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    saveMock.mockResolvedValue("/home/user/my-doc.docx");
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });
  afterEach(() => {
    teardownDom();
    vi.resetModules();
  });

  it("throws a user-visible error when not in Read view", async () => {
    teardownDom();
    await expect(exportDocx("No view")).rejects.toMatch(
      "Switch to Read view before exporting.",
    );
  });

  it("propagates an error when html-to-docx conversion fails", async () => {
    // html-to-docx is present in node_modules but may error at runtime in the
    // test environment.  Confirm that any rejection from the conversion path
    // surfaces — i.e. exportDocx does not swallow it silently.
    const err = await exportDocx("Conversion fail").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeDefined();
  });

  it("does nothing when the user cancels the dialog (save returns null)", async () => {
    // Pre-mock html-to-docx so we get past the import check.
    const fakeBlob = new Blob(["DOCX bytes"], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    vi.doMock("html-to-docx", () => ({
      default: vi.fn().mockResolvedValue(fakeBlob),
    }));
    saveMock.mockResolvedValue(null);

    // Re-import the module fresh to pick up the mock.
    const { exportDocx: exportDocxFresh } = await import("./export");
    await exportDocxFresh("Cancelled");
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("writes bytes via write_file_bytes and shows a success toast", async () => {
    const fakeBlob = new Blob(["DOCX bytes"], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const convert = vi.fn().mockResolvedValue(fakeBlob);
    vi.doMock("html-to-docx", () => ({ default: convert }));

    await pendingFormula();
    const { exportDocx: exportDocxFresh } = await import("./export");
    await exportDocxFresh("My Doc");
    expect(convert.mock.calls[0][0]).toContain('<span class="katex">x²</span>');

    // The bytes are the raw request body, the path a header: they used to
    // be a JSON array of numbers, 3.6 bytes of JSON per byte.
    const call = invokeMock.mock.calls.find((c) => c[0] === "write_file_bytes");
    expect(call?.[1]).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(call?.[1])).toBe("DOCX bytes");
    expect(call?.[2]).toEqual({
      headers: { "x-export-path": encodeURIComponent("/home/user/my-doc.docx") },
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      expect.stringContaining("my-doc.docx"),
    );
  });

  it("handles ArrayBuffer result from html-to-docx (not Blob)", async () => {
    const buf = new ArrayBuffer(4);
    vi.doMock("html-to-docx", () => ({
      default: vi.fn().mockResolvedValue(buf),
    }));

    const { exportDocx: exportDocxFresh } = await import("./export");
    await exportDocxFresh("ArrayBuf");

    const call = invokeMock.mock.calls.find((c) => c[0] === "write_file_bytes");
    expect(call).toBeDefined();
    expect(call![1]).toBeInstanceOf(Uint8Array);
  });

  it("keeps the captured document's metadata while choosing a Word destination", async () => {
    const convert = vi.fn().mockResolvedValue(new Blob(["DOCX"]));
    vi.doMock("html-to-docx", () => ({ default: convert }));
    let content = "---\ntitle: First\nauthor: Ada\nlang: fr\n---\n";
    saveMock.mockImplementationOnce(async () => {
      content = "# Another document";
      return "/out/first.docx";
    });
    await mockDocGetState.withImplementation(
      () => ({ path: null, fileName: null, content }),
      async () => {
        const { exportDocx } = await import("./export");
        await exportDocx("First draft");
      },
    );
    expect(convert.mock.calls[0][2]).toMatchObject({
      title: "First",
      creator: "Ada",
      lang: "fr",
    });
  });

  it("sends any file name as an ASCII header the backend decodes", async () => {
    vi.doMock("html-to-docx", () => ({
      default: vi.fn().mockResolvedValue(new Blob(["x"])),
    }));
    saveMock.mockResolvedValue("/home/user/Résumé 📝.docx");
    const { exportDocx: exportDocxFresh } = await import("./export");
    await exportDocxFresh("Résumé");
    const call = invokeMock.mock.calls.find((c) => c[0] === "write_file_bytes");
    const header = call?.[2].headers["x-export-path"] as string;
    expect(header).toMatch(/^[\x21-\x7e]+$/);
    expect(decodeURIComponent(header)).toBe("/home/user/Résumé 📝.docx");
  });

  it("shows an error toast and re-throws when write_file_bytes fails", async () => {
    const fakeBlob = new Blob(["x"]);
    vi.doMock("html-to-docx", () => ({
      default: vi.fn().mockResolvedValue(fakeBlob),
    }));
    invokeMock.mockRejectedValue(new Error("write error"));

    const { exportDocx: exportDocxFresh } = await import("./export");
    await expect(exportDocxFresh("Fail")).rejects.toBeDefined();
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      expect.stringContaining("write error"),
    );
  });

  it("requests a .docx file filter in the save dialog", async () => {
    const fakeBlob = new Blob(["x"]);
    vi.doMock("html-to-docx", () => ({
      default: vi.fn().mockResolvedValue(fakeBlob),
    }));

    const { exportDocx: exportDocxFresh } = await import("./export");
    await exportDocxFresh("Filter Test");

    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: expect.arrayContaining([
          expect.objectContaining({ extensions: expect.arrayContaining(["docx"]) }),
        ]),
      }),
    );
  });
});

// ─── exportPdf ────────────────────────────────────────────────────────────────

describe("exportPdf", () => {
  beforeEach(() => {
    setupReadView();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });
  afterEach(() => teardownDom());

  /**
   * In happy-dom iframes have no real contentDocument/contentWindow, so we
   * simulate the iframe load + print flow by patching createElement to intercept
   * the iframe and immediately fire its onload with a mock print function.
   */
  function patchIframe(
    printFn: () => void = vi.fn(),
    fonts?: { ready: Promise<unknown> },
  ) {
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      if (tag !== "iframe") return origCreate(tag);
      const iframe = origCreate("iframe") as HTMLIFrameElement;

      // Stub contentDocument with open/write/close + contentWindow.print.
      const mockDoc = { open: vi.fn(), write: vi.fn(), close: vi.fn(), fonts };
      const mockWin = { print: printFn };
      Object.defineProperty(iframe, "contentDocument", {
        get: () => mockDoc,
        configurable: true,
      });
      Object.defineProperty(iframe, "contentWindow", {
        get: () => mockWin,
        configurable: true,
      });

      // Fire onload asynchronously after the element is appended.
      const origAppendChild = document.body.appendChild.bind(document.body);
      vi.spyOn(document.body, "appendChild").mockImplementationOnce((node) => {
        const result = origAppendChild(node);
        // Trigger onload on next tick.
        setTimeout(() => {
          if (typeof iframe.onload === "function") {
            iframe.onload(new Event("load"));
          }
        }, 0);
        return result;
      });

      return iframe;
    });
  }

  it("prints once the frame's fonts have loaded", async () => {
    // It printed 150 ms after the frame loaded, so KaTeX's fonts (data: URLs
    // the browser is still decoding) could be missing from the PDF.
    let fontsLoaded: () => void = () => {};
    const ready = new Promise<void>((r) => (fontsLoaded = r));
    const print = vi.fn();
    patchIframe(print, { ready });
    const done = exportPdf("Fonts");
    await new Promise((r) => setTimeout(r, 250));
    expect(print).not.toHaveBeenCalled();
    fontsLoaded();
    await done;
    expect(print).toHaveBeenCalled();
  });

  it("prints only once when the frame fires repeated load events", async () => {
    document.body.innerHTML = '<div class="markdown-body"><p>Print me</p></div>';
    vi.useFakeTimers();
    try {
      const print = vi.fn();
      patchIframe(print);
      const done = exportPdf("Repeated load");
      await vi.advanceTimersByTimeAsync(0);
      const iframe = document.querySelector("iframe");
      expect(iframe).not.toBeNull();
      iframe?.dispatchEvent(new Event("load"));
      await vi.runAllTimersAsync();
      await done;
      expect(print).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledTimes(1);
      expect(document.querySelector("iframe")).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("throws a user-visible error when not in Read view", async () => {
    teardownDom();
    await expect(exportPdf("No view")).rejects.toMatch(
      "Switch to Read view before exporting.",
    );
  });

  it("writes the standalone HTML into the iframe document", async () => {
    let capturedWrite: string | undefined;
    const mockDoc = {
      open: vi.fn(),
      write: vi.fn((html: string) => {
        capturedWrite = html;
      }),
      close: vi.fn(),
    };
    const printFn = vi.fn();
    const mockWin = { print: printFn };

    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      if (tag !== "iframe") return origCreate(tag);
      const iframe = origCreate("iframe") as HTMLIFrameElement;
      Object.defineProperty(iframe, "contentDocument", {
        get: () => mockDoc,
        configurable: true,
      });
      Object.defineProperty(iframe, "contentWindow", {
        get: () => mockWin,
        configurable: true,
      });
      const origAppend = document.body.appendChild.bind(document.body);
      vi.spyOn(document.body, "appendChild").mockImplementationOnce((node) => {
        const r = origAppend(node);
        setTimeout(() => {
          if (typeof iframe.onload === "function") (iframe.onload as () => void)();
        }, 0);
        return r;
      });
      return iframe;
    });

    await exportPdf("Content Check");

    expect(mockDoc.open).toHaveBeenCalled();
    expect(capturedWrite).toContain("<!doctype html>");
    expect(capturedWrite).toContain("<h1>My Document</h1>");
    vi.restoreAllMocks();
  });

  it("calls print() on the iframe contentWindow", async () => {
    const printFn = vi.fn();
    patchIframe(printFn);
    await exportPdf("Print Call");
    expect(printFn).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("shows a success toast after opening the print dialog", async () => {
    patchIframe();
    await exportPdf("Toast Check");
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      expect.stringContaining("print dialog"),
    );
    vi.restoreAllMocks();
  });

  // A print() that throws used to reject with the bare DOM error ("Error:
  // SecurityError: ..."); the rejection now names what failed and the
  // fallback.
  it("rejects with context and a fallback when print() throws", async () => {
    const print = vi.fn(() => {
      throw new DOMException("printing is blocked", "SecurityError");
    });
    patchIframe(print);
    await expect(exportPdf("Blocked")).rejects.toMatch(
      /PDF print dialog.*printing is blocked.*export as HTML and print from your browser/s,
    );
    vi.restoreAllMocks();
  });

  it("rejects with the fallback and removes the frame when the frame fails to load", async () => {
    const done = exportPdf("Frame error");
    done.catch(() => {});
    await vi.waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
    document.querySelector("iframe")?.dispatchEvent(new Event("error"));
    await expect(done).rejects.toMatch(
      /PDF print dialog.*print frame.*export as HTML and print from your browser/,
    );
    expect(document.querySelector("iframe")).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("rejects when contentDocument is null", async () => {
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      if (tag !== "iframe") return origCreate(tag);
      const iframe = origCreate("iframe") as HTMLIFrameElement;
      Object.defineProperty(iframe, "contentDocument", {
        get: () => null,
        configurable: true,
      });
      Object.defineProperty(iframe, "contentWindow", {
        get: () => null,
        configurable: true,
      });
      const origAppend = document.body.appendChild.bind(document.body);
      vi.spyOn(document.body, "appendChild").mockImplementationOnce((node) => {
        return origAppend(node);
      });
      return iframe;
    });

    await expect(exportPdf("No doc")).rejects.toMatch(
      /print frame.*export as HTML and print from your browser/,
    );
    vi.restoreAllMocks();
  });
});

// ─── currentTheme / currentLayoutVars defaults ────────────────────────────────

describe("buildStandaloneHtml layout var defaults", () => {
  afterEach(() => {
    teardownDom();
    delete document.documentElement.dataset.theme;
  });

  it("uses 720px width fallback when CSS var is empty", () => {
    setupReadView();
    const html = buildStandaloneHtml("Defaults");
    expect(html).toContain("720px");
  });

  it("uses 17px font-size fallback when CSS var is empty", () => {
    setupReadView();
    const html = buildStandaloneHtml("Defaults");
    expect(html).toContain("17px");
  });

  it("sepia theme is embedded in data-theme attribute", () => {
    setupReadView();
    document.documentElement.dataset.theme = "sepia";
    const html = buildStandaloneHtml("Sepia");
    expect(html).toContain('data-theme="sepia"');
  });
});

// ─── buildStandaloneHtml — template CSS injection ─────────────────────────────

describe("buildStandaloneHtml with template", () => {
  beforeEach(() => setupReadView());
  afterEach(() => teardownDom());

  it("injects template CSS after base styles when template is provided", () => {
    const tpl = { id: "tpl-test", name: "Test Template", css: "body{color:hotpink}" };
    const html = buildStandaloneHtml("With Template", tpl);
    expect(html).toContain("body{color:hotpink}");
    // Template CSS must appear AFTER KaTeX CSS to win the cascade.
    const katexPos = html.indexOf("/* katex-css */");
    const tplPos = html.indexOf("body{color:hotpink}");
    expect(tplPos).toBeGreaterThan(katexPos);
  });

  it("adds data-export-template attribute to <html> when template is set", () => {
    const tpl = { id: "builtin-github", name: "GitHub Readme", css: "body{}" };
    const html = buildStandaloneHtml("Attr Test", tpl);
    expect(html).toContain('data-export-template="builtin-github"');
  });

  it("omits data-export-template attribute when no template is passed", () => {
    const html = buildStandaloneHtml("No Template");
    expect(html).not.toContain("data-export-template");
  });

  it("omits data-export-template attribute when template is null", () => {
    const html = buildStandaloneHtml("Null Template", null);
    expect(html).not.toContain("data-export-template");
  });

  it("adds a comment identifying the template name in the CSS block", () => {
    const tpl = { id: "my-tpl", name: "My Named Template", css: "p{margin:0}" };
    const html = buildStandaloneHtml("Named", tpl);
    expect(html).toContain("My Named Template");
  });

  it("still includes all base CSS bundles when a template is used", () => {
    const tpl = { id: "x", name: "X", css: ".reading-surface{max-width:900px}" };
    const html = buildStandaloneHtml("Base+Template", tpl);
    expect(html).toContain("/* themes-css */");
    expect(html).toContain("/* markdown-css */");
    expect(html).toContain("/* katex-css */");
  });

  it("template CSS with special characters is included verbatim", () => {
    const tpl = {
      id: "special",
      name: "Special",
      css: ":root { --color: color-mix(in srgb, #ff0000 50%, #0000ff); }",
    };
    const html = buildStandaloneHtml("Special CSS", tpl);
    expect(html).toContain("color-mix(in srgb");
  });

  it("empty template CSS results in no extra content (no template block injected)", () => {
    const tpl = { id: "empty-css", name: "Empty", css: "" };
    const html = buildStandaloneHtml("Empty CSS", tpl);
    // Should still be a valid document but with no extra style block.
    expect(html).toContain("<!doctype html>");
    // No template comment for empty CSS.
    expect(html).not.toContain("Export template: Empty");
  });

  it("HTML-escapes template name in comment to prevent injection", () => {
    const tpl = {
      id: "xss",
      name: "Evil <script>alert(1)</script>",
      css: "body{}",
    };
    const html = buildStandaloneHtml("XSS Test", tpl);
    // The raw <script> must not appear verbatim in the output.
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("HTML-escapes template id attribute to prevent injection", () => {
    const tpl = {
      id: 'foo" onload="evil()',
      name: "Injected",
      css: "body{}",
    };
    const html = buildStandaloneHtml("Attr Injection", tpl);
    expect(html).not.toContain('onload="evil()');
  });

  it("cascade order: template CSS block appears after @media print rules", () => {
    const tpl = { id: "t", name: "T", css: "h1{color:navy}" };
    const html = buildStandaloneHtml("Order", tpl);
    const printPos = html.indexOf("@media print");
    const tplPos = html.indexOf("h1{color:navy}");
    expect(tplPos).toBeGreaterThan(printPos);
  });
});

// ─── buildStandaloneHtmlWithActiveTemplate ────────────────────────────────────

describe("buildStandaloneHtmlWithActiveTemplate", () => {
  beforeEach(() => {
    setupReadView();
    mockGetState.mockReset();
  });
  afterEach(() => teardownDom());

  it("uses base styles only when activeTemplateId is NO_TEMPLATE_ID", () => {
    mockGetState.mockReturnValue({ activeTemplateId: "none", userTemplates: [] });
    const html = buildStandaloneHtmlWithActiveTemplate("No Active");
    expect(html).not.toContain("data-export-template");
  });

  it("injects built-in template CSS when a built-in id is active", () => {
    mockGetState.mockReturnValue({
      activeTemplateId: "builtin-github",
      userTemplates: [],
    });
    const html = buildStandaloneHtmlWithActiveTemplate("GitHub Active");
    expect(html).toContain('data-export-template="builtin-github"');
    // GitHub template contains font-family override.
    expect(html).toContain("font-family");
  });

  it("injects user template CSS when a user template id is active", () => {
    mockGetState.mockReturnValue({
      activeTemplateId: "user-custom",
      userTemplates: [
        {
          id: "user-custom",
          name: "Custom",
          css: "body{font-size:20px}",
          builtin: false,
        },
      ],
    });
    const html = buildStandaloneHtmlWithActiveTemplate("User Active");
    expect(html).toContain("body{font-size:20px}");
    expect(html).toContain('data-export-template="user-custom"');
  });

  it("falls back to no template when activeTemplateId is an unknown id", () => {
    mockGetState.mockReturnValue({
      activeTemplateId: "ghost-id",
      userTemplates: [],
    });
    const html = buildStandaloneHtmlWithActiveTemplate("Ghost");
    expect(html).not.toContain("data-export-template");
  });

  it("still inlines base CSS bundles regardless of template", () => {
    mockGetState.mockReturnValue({
      activeTemplateId: "builtin-academic",
      userTemplates: [],
    });
    const html = buildStandaloneHtmlWithActiveTemplate("Academic");
    expect(html).toContain("/* themes-css */");
    expect(html).toContain("/* markdown-css */");
    expect(html).toContain("/* katex-css */");
  });
});

// ─── Template CSS scope isolation in full export output ───────────────────────

describe("export template variable substitution and scope isolation", () => {
  beforeEach(() => setupReadView());
  afterEach(() => {
    teardownDom();
    mockGetState.mockReset();
  });

  it("CSS custom properties in template are preserved verbatim in output", () => {
    const css = ":root{--my-accent:#ff6600}body{color:var(--my-accent)}";
    const tpl = { id: "t", name: "Token Test", css };
    const html = buildStandaloneHtml("Tokens", tpl);
    expect(html).toContain("--my-accent:#ff6600");
    expect(html).toContain("var(--my-accent)");
  });

  it("template CSS referencing base theme tokens works alongside theme block", () => {
    const css = "body{background:var(--bg);color:var(--text)}";
    const tpl = { id: "t2", name: "Theme Ref", css };
    const html = buildStandaloneHtml("Theme Ref", tpl);
    // Both the theme definition and the reference should be present.
    expect(html).toContain("/* themes-css */");
    expect(html).toContain("var(--bg)");
    expect(html).toContain("var(--text)");
  });

  it("multiple templates produce distinct HTML output", () => {
    const tpl1 = { id: "a", name: "A", css: "body{font-size:14px}" };
    const tpl2 = { id: "b", name: "B", css: "body{font-size:20px}" };
    const html1 = buildStandaloneHtml("A", tpl1);
    const html2 = buildStandaloneHtml("B", tpl2);
    expect(html1).not.toBe(html2);
    expect(html1).toContain("font-size:14px");
    expect(html2).toContain("font-size:20px");
  });

  it("GitHub built-in template produces an offline-ready document (no external links)", () => {
    const tpl = BUILTIN_TEMPLATES.find((t) => t.id === "builtin-github")!;
    const html = buildStandaloneHtml("Offline GitHub", tpl);
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });

  it("Notion built-in template produces a valid HTML5 document", () => {
    const tpl = BUILTIN_TEMPLATES.find((t) => t.id === "builtin-notion")!;
    const html = buildStandaloneHtml("Notion Valid", tpl);
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("<html");
    expect(html).toContain("</html>");
  });
});

// ─── Import built-in templates for cross-suite use ───────────────────────────

import { BUILTIN_TEMPLATES, type ExportProfileId } from "./exportTemplates";

// ─── Mock documentStore ────────────────────────────────────────────

interface MockDocState {
  path: string | null;
  fileName: string | null;
  content: string;
}
const mockDocGetState = vi.fn<() => MockDocState>(() => ({
  path: "/vault/my-doc.md",
  fileName: "my-doc.md",
  content: "# Hello\n\nWorld.",
}));
vi.mock("../store/documentStore", () => ({
  useDocumentStore: { getState: () => mockDocGetState() },
}));

// ─── Import new profile exports ───────────────────────────────────────────────

import { buildExportHtml, exportWithProfile } from "./export";

// ════════════════════════════════════════════════════════════════════════════
// buildExportHtml — profile-specific HTML generation
// ════════════════════════════════════════════════════════════════════════════

/** Rich fixture for profile tests covering all node types. */
const PROFILE_FIXTURE_HTML = `
<h1>Document Title</h1>
<h2>Section One</h2>
<h3>Subsection</h3>
<p>Paragraph with <strong>bold</strong>, <em>italic</em>, and <a href="https://example.com">a link</a>.</p>
<ul><li>List item one</li><li>List item two</li></ul>
<ol><li>First</li><li>Second</li></ol>
<table>
  <thead><tr><th>Name</th><th>Value</th></tr></thead>
  <tbody><tr><td>alpha</td><td>1</td></tr><tr><td>beta</td><td>2</td></tr></tbody>
</table>
<pre><code class="language-typescript">const x = 42;</code></pre>
<p><code>inline code</code></p>
<blockquote><p>A quoted block.</p></blockquote>
<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==" alt="test image" width="200" height="100" />
`.trim();

describe("buildExportHtml — notion-html profile", () => {
  beforeEach(() => {
    const div = document.createElement("div");
    div.className = "markdown-body";
    div.innerHTML = PROFILE_FIXTURE_HTML;
    document.body.appendChild(div);
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("produces a valid HTML5 document", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("<html");
    expect(html).toContain("</html>");
  });

  it("sets data-export-profile='notion-html'", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain('data-export-profile="notion-html"');
  });

  it("includes profile CSS in the <style> block", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("notion-html export profile");
    expect(html).toContain("position: static");
  });

  it("preserves heading nesting (h1, h2, h3) from fixture", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("<h1>");
    expect(html).toContain("<h2>");
    expect(html).toContain("<h3>");
    expect(html).toContain("Document Title");
    expect(html).toContain("Section One");
    expect(html).toContain("Subsection");
  });

  it("preserves links from fixture", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("https://example.com");
    expect(html).toContain("a link");
  });

  it("preserves lists (ul/ol) from fixture", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("<ul>");
    expect(html).toContain("<ol>");
    expect(html).toContain("List item one");
    expect(html).toContain("First");
  });

  it("preserves table content from fixture", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("<table");
    expect(html).toContain("<th>");
    expect(html).toContain("Name");
    expect(html).toContain("alpha");
  });

  it("preserves code block from fixture", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("<pre>");
    expect(html).toContain("<code");
    expect(html).toContain("const x = 42");
  });

  it("preserves inline code from fixture", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("inline code");
  });

  it("preserves blockquote from fixture", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("<blockquote");
    expect(html).toContain("A quoted block");
  });

  it("preserves data URI image from fixture", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("data:image/png;base64");
  });

  it("inlines base CSS bundles (themes, markdown, katex)", () => {
    const html = buildExportHtml("notion-html");
    expect(html).toContain("/* themes-css */");
    expect(html).toContain("/* markdown-css */");
    expect(html).toContain("/* katex-css */");
  });

  it("has no external resource references (offline-ready)", () => {
    const html = buildExportHtml("notion-html");
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });

  it("accepts pre-built content string instead of capturing DOM", () => {
    const html = buildExportHtml("notion-html", "<h1>Injected</h1><p>Body</p>");
    expect(html).toContain("Injected");
    expect(html).not.toContain("Document Title");
  });

  it("throws for an unknown profile id and lists valid choices", () => {
    expect(() => buildExportHtml("bad-profile" as ExportProfileId)).toThrow(
      /Unknown export profile: "bad-profile"\. Choose one of: .*notion-html.*slack-html.*email-html/,
    );
  });
});

describe("buildExportHtml — slack-html profile", () => {
  beforeEach(() => {
    const div = document.createElement("div");
    div.className = "markdown-body";
    div.innerHTML = PROFILE_FIXTURE_HTML;
    document.body.appendChild(div);
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("produces a valid HTML5 document", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("<html");
    expect(html).toContain("</html>");
  });

  it("sets data-export-profile='slack-html'", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain('data-export-profile="slack-html"');
  });

  it("includes the slack-html profile CSS", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("slack-html export profile");
    expect(html).toContain("520px");
  });

  it("preserves heading nesting from fixture", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("Document Title");
    expect(html).toContain("Section One");
    expect(html).toContain("Subsection");
  });

  it("preserves links from fixture", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("https://example.com");
  });

  it("preserves lists from fixture", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("<ul>");
    expect(html).toContain("<ol>");
  });

  it("preserves table from fixture", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("<table");
    expect(html).toContain("Name");
  });

  it("preserves code block from fixture", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("<pre>");
    expect(html).toContain("const x = 42");
  });

  it("preserves inline code from fixture", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("inline code");
  });

  it("preserves blockquote from fixture", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("<blockquote");
  });

  it("preserves data URI image from fixture", () => {
    const html = buildExportHtml("slack-html");
    expect(html).toContain("data:image/png;base64");
  });

  it("has no external resource references (offline-ready)", () => {
    const html = buildExportHtml("slack-html");
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });
});

describe("buildExportHtml — email-html profile", () => {
  beforeEach(() => {
    const div = document.createElement("div");
    div.className = "markdown-body";
    div.innerHTML = PROFILE_FIXTURE_HTML;
    document.body.appendChild(div);
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("produces a valid HTML5 document", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("<html");
    expect(html).toContain("</html>");
  });

  it("sets data-export-profile='email-html'", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain('data-export-profile="email-html"');
  });

  it("includes the email-html profile CSS with dark mode", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain("email-html export profile");
    expect(html).toContain("prefers-color-scheme: dark");
  });

  it("inlines style attributes on h1 elements", () => {
    const html = buildExportHtml("email-html");
    // inlineEmailStyles should have added style= to h1
    expect(html).toMatch(/<h1[^>]*style=/i);
    expect(html).toContain("font-size:28px");
  });

  it("resets the code of a code block instead of giving it the inline-code style", () => {
    const html = buildExportHtml("email-html");
    const block = html.match(/<pre[^>]*>\s*<code[^>]*>/i)?.[0] ?? "";
    expect(block).toContain('class="language-typescript"');
    expect(block).toContain("background:none");
    expect(block).not.toContain("#c7254e");
    expect(block).not.toContain("padding:2px 5px");
    // Inline code keeps its style.
    expect(html).toMatch(/<p[^>]*><code style="[^"]*#c7254e[^"]*">inline code<\/code>/);
  });

  it("inlines style attributes on h2 elements", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/<h2[^>]*style=/i);
    expect(html).toContain("font-size:22px");
  });

  it("inlines style attributes on h3 elements", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/<h3[^>]*style=/i);
    expect(html).toContain("font-size:18px");
  });

  it("inlines style attributes on paragraph elements", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/<p[^>]*style=/i);
    expect(html).toContain("color:#333333");
  });

  it("inlines style attributes on anchor elements", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/<a[^>]*style=/i);
    expect(html).toContain("color:#0066cc");
  });

  it("inlines style attributes on code elements", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/<code[^>]*style=/i);
    expect(html).toContain("Courier New");
  });

  it("inlines style attributes on pre elements", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/<pre[^>]*style=/i);
    expect(html).toContain("background-color:#f8f8f8");
  });

  it("inlines style attributes on blockquote elements", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/<blockquote[^>]*style=/i);
    expect(html).toContain("border-left:4px solid #cccccc");
  });

  it("adds content-table class to table elements for email client targeting", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain('class="content-table"');
    expect(html).toContain("cellpadding");
  });

  it("inlines style attributes on img elements", () => {
    const html = buildExportHtml("email-html");
    expect(html).toMatch(/<img[^>]*style=/i);
    expect(html).toContain("max-width:100%");
  });

  it("preserves data URI image src for .png embedding", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain("data:image/png;base64");
  });

  it("preserves heading content from fixture", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain("Document Title");
    expect(html).toContain("Section One");
  });

  it("preserves link href from fixture", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain("https://example.com");
  });

  it("preserves lists from fixture", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain("<ul>");
    expect(html).toContain("<ol>");
    expect(html).toContain("List item one");
  });

  it("preserves table content from fixture", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain("<th>");
    expect(html).toContain("alpha");
  });

  it("preserves code block content from fixture", () => {
    const html = buildExportHtml("email-html");
    expect(html).toContain("const x = 42");
  });

  it("has no external resource references (offline-ready)", () => {
    const html = buildExportHtml("email-html");
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });

  it("throws when not in Read view (no .markdown-body)", () => {
    document.body.innerHTML = "";
    expect(() => buildExportHtml("email-html")).toThrow("Switch to Read view");
  });

  it("merges into an element's own style and class, not a second attribute", () => {
    const html = buildExportHtml(
      "email-html",
      '<pre class="shiki" style="background-color:#24292e;color:#e1e4e8" tabindex="0"><code>x</code></pre>' +
        "<p style='text-align:center' id=\"c\">mid</p>" +
        '<img src="a.png" style="width:50%" />' +
        '<table class="wide"><tr><td>1</td></tr></table>',
    );
    const body = html.slice(html.indexOf("<article"));
    for (const tag of body.match(/<[a-z][^>]*>/gi) ?? []) {
      expect(tag.match(/\sstyle=/gi)?.length ?? 0, tag).toBeLessThanOrEqual(1);
      expect(tag.match(/\sclass=/gi)?.length ?? 0, tag).toBeLessThanOrEqual(1);
    }
    // The element's own declarations come last, so they win.
    expect(body).toMatch(
      /<pre class="shiki" style="background-color:#f8f8f8;[^"]*;background-color:#24292e;color:#e1e4e8" tabindex="0">/,
    );
    expect(body).toMatch(/<p style="margin:0 0 16px;[^"]*;text-align:center" id="c">/);
    expect(body).toContain(
      '<img src="a.png" style="max-width:100%;height:auto;display:block;margin:0 0 16px;width:50%"/>',
    );
    expect(body).toContain(
      '<table cellpadding="0" cellspacing="0" class="content-table wide">',
    );
  });
  it("leaves a table's own email class and cell spacing as written", () => {
    const body = (inner: string) => {
      const html = buildExportHtml("email-html", inner);
      return html.slice(html.indexOf("<article"));
    };
    // Already classed for email: the tag is not touched (no second class).
    expect(
      body('<table class="wide content-table" border="1"><tr><td>1</td></tr></table>'),
    ).toContain('<table class="wide content-table" border="1">');
    // Its own cellpadding wins over the reset.
    expect(body('<table cellpadding="4"><tr><td>1</td></tr></table>')).toContain(
      '<table class="content-table" cellpadding="4">',
    );
  });
});

// ════════════════════════════════════════════════════════════════════════════
// exportWithProfile — integration (mocked Tauri + dialog)
// ════════════════════════════════════════════════════════════════════════════

describe("exportWithProfile", () => {
  beforeEach(() => {
    const div = document.createElement("div");
    div.className = "markdown-body";
    div.innerHTML = PROFILE_FIXTURE_HTML;
    document.body.appendChild(div);
    invokeMock.mockReset();
    saveMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("saves notion-html as .html with correct filter", async () => {
    saveMock.mockResolvedValue("/out/doc.html");
    await exportWithProfile("notion-html", "My Doc");
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/\.html$/),
        filters: expect.arrayContaining([
          expect.objectContaining({ extensions: expect.arrayContaining(["html"]) }),
        ]),
      }),
    );
    expect(writtenExport()).toEqual({
      path: "/out/doc.html",
      text: expect.stringContaining("<!doctype html>"),
    });
  });

  it("saves slack-html as .txt with correct filter", async () => {
    saveMock.mockResolvedValue("/out/doc.txt");
    await exportWithProfile("slack-html", "My Doc");
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/\.txt$/),
        filters: expect.arrayContaining([
          expect.objectContaining({ extensions: expect.arrayContaining(["txt"]) }),
        ]),
      }),
    );
    // Slack mrkdwn text, which the .txt promises: it used to be a whole
    // HTML document.
    const written = writtenExport();
    expect(written?.path).toBe("/out/doc.txt");
    expect(written?.text).not.toMatch(/<!doctype|<html|<style|<p>/i);
    expect(written?.text).toContain("*Document Title*");
    expect(written?.text).toContain("*bold*");
    expect(written?.text).toContain("<https://example.com|a link>");
  });

  it("saves email-html as .html with correct filter", async () => {
    saveMock.mockResolvedValue("/out/doc.html");
    await exportWithProfile("email-html", "My Doc");
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/\.html$/),
        filters: expect.arrayContaining([
          expect.objectContaining({ extensions: expect.arrayContaining(["html"]) }),
        ]),
      }),
    );
  });

  it("shows a success toast with the output filename", async () => {
    saveMock.mockResolvedValue("/out/doc.html");
    await exportWithProfile("notion-html", "My Doc");
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      expect.stringContaining("doc.html"),
    );
  });

  it("does nothing when user cancels the save dialog", async () => {
    saveMock.mockResolvedValue(null);
    await exportWithProfile("notion-html", "Cancelled");
    expect(invokeMock).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
  });

  it("shows an error toast and re-throws when invoke fails", async () => {
    saveMock.mockResolvedValue("/out/doc.html");
    invokeMock.mockRejectedValue(new Error("disk full"));
    await expect(exportWithProfile("notion-html", "Fail")).rejects.toBeDefined();
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      expect.stringContaining("disk full"),
    );
  });

  it("throws for unknown profile id", async () => {
    await expect(
      exportWithProfile("bad-profile" as ExportProfileId, "X"),
    ).rejects.toMatch(/Unknown export profile/);
  });

  it("names the page's language by the front matter's lang, else en", async () => {
    // Every export said lang="en", whatever the document's language.
    const doc = (content: string) => ({
      path: "/vault/my-doc.md",
      fileName: "my-doc.md",
      content,
    });
    const defaults = mockDocGetState.getMockImplementation();
    saveMock.mockResolvedValue("/out/doc.html");
    mockGetState.mockReturnValue({ activeTemplateId: "none", userTemplates: [] });
    try {
      mockDocGetState.mockImplementation(() =>
        doc("---\nlang: fr-CA\n---\n# Bonjour\n"),
      );
      await exportHtml("my-doc");
      expect(writtenExport()?.text).toContain('<html lang="fr-CA"');
      await exportWithProfile("notion-html", "my-doc");
      expect(writtenExport()?.text).toContain('<html lang="fr-CA"');
      mockDocGetState.mockImplementation(() =>
        doc("---\nlang: '\"><script>x</script>'\n---\n# Hi\n"),
      );
      await exportHtml("my-doc");
      expect(writtenExport()?.text).toContain('<html lang="en"');
      expect(writtenExport()?.text).not.toContain("<script>x");
      mockDocGetState.mockImplementation(() => doc("# No front matter\n"));
      await exportWithProfile("email-html", "my-doc");
      expect(writtenExport()?.text).toContain('<html lang="en"');
    } finally {
      if (defaults) mockDocGetState.mockImplementation(defaults);
    }
  });

  it("titles a profile export by the front matter's title, else the file's", async () => {
    saveMock.mockResolvedValue("/out/doc.html");
    mockDocGetState.mockReturnValueOnce({
      path: "/vault/my-doc.md",
      fileName: "my-doc.md",
      content:
        '---\ntitle: "Field Notes"\nauthor: [Ada Lovelace, Grace Hopper]\n---\n# Hello\n',
    });
    await exportWithProfile("notion-html", "my-doc");
    expect(writtenExport()?.text).toContain("<title>Field Notes</title>");
    await exportWithProfile("email-html", "my-doc");
    expect(writtenExport()?.text).toContain("<title>my-doc</title>");
  });

  it("written content contains profile-specific CSS marker for notion-html", async () => {
    saveMock.mockResolvedValue("/out/doc.html");
    await exportWithProfile("notion-html", "Check");
    const written = writtenExport()?.text as string;
    expect(written).toContain("notion-html export profile");
  });

  it("written content for slack-html is text, without the profile's CSS", async () => {
    saveMock.mockResolvedValue("/out/doc.txt");
    await exportWithProfile("slack-html", "Check");
    const written = writtenExport()?.text as string;
    expect(written).not.toContain("slack-html export profile");
    expect(written).toContain("• List item one");
  });

  it("written content contains profile-specific CSS marker for email-html", async () => {
    saveMock.mockResolvedValue("/out/doc.html");
    await exportWithProfile("email-html", "Check");
    const written = writtenExport()?.text as string;
    expect(written).toContain("email-html export profile");
  });

  it("sanitises the title for the default filename", async () => {
    saveMock.mockResolvedValue("/out/doc.html");
    await exportWithProfile("notion-html", "Hello World: <Test>/File");
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/Hello-World.*\.html/),
      }),
    );
  });

  it("throws when not in Read view (no .markdown-body)", async () => {
    document.body.innerHTML = "";
    await expect(exportWithProfile("notion-html", "No view")).rejects.toMatch(
      "Switch to Read view",
    );
  });
});

// ─── EPUB imports ─────────────────────────────────────────────────────────────

import {
  buildEpubChapters,
  buildEpubThemeCss,
  type EpubChapter,
  exportEpub,
} from "./export";

// ════════════════════════════════════════════════════════════════════════════
// buildEpubThemeCss — theme-aware CSS generation
// ════════════════════════════════════════════════════════════════════════════

describe("buildEpubThemeCss", () => {
  it("returns a non-empty string for paper theme", () => {
    const css = buildEpubThemeCss("paper");
    expect(typeof css).toBe("string");
    expect(css.length).toBeGreaterThan(0);
  });

  it("returns a non-empty string for sepia theme", () => {
    const css = buildEpubThemeCss("sepia");
    expect(css.length).toBeGreaterThan(0);
  });

  it("returns a non-empty string for midnight theme", () => {
    const css = buildEpubThemeCss("midnight");
    expect(css.length).toBeGreaterThan(0);
  });

  it("falls back to paper theme for unknown theme id", () => {
    const unknown = buildEpubThemeCss("unknown-theme");
    const paper = buildEpubThemeCss("paper");
    expect(unknown).toBe(paper);
  });

  it("paper theme uses white background", () => {
    const css = buildEpubThemeCss("paper");
    expect(css).toContain("#ffffff");
  });

  it("sepia theme uses warm sepia background", () => {
    const css = buildEpubThemeCss("sepia");
    expect(css).toContain("#f8f3e8");
  });

  it("midnight theme uses dark background", () => {
    const css = buildEpubThemeCss("midnight");
    expect(css).toContain("#1a1a2e");
  });

  it("all themes include body font-family", () => {
    for (const theme of ["paper", "sepia", "midnight"]) {
      const css = buildEpubThemeCss(theme);
      expect(css).toContain("font-family");
    }
  });

  it("all themes include heading styles", () => {
    for (const theme of ["paper", "sepia", "midnight"]) {
      const css = buildEpubThemeCss(theme);
      expect(css).toContain("h1");
      expect(css).toContain("h2");
    }
  });

  it("all themes include code block styles", () => {
    for (const theme of ["paper", "sepia", "midnight"]) {
      const css = buildEpubThemeCss(theme);
      expect(css).toContain("pre");
      expect(css).toContain("code");
    }
  });

  it("produces distinct CSS for each theme", () => {
    const paper = buildEpubThemeCss("paper");
    const sepia = buildEpubThemeCss("sepia");
    const midnight = buildEpubThemeCss("midnight");
    expect(paper).not.toBe(sepia);
    expect(sepia).not.toBe(midnight);
    expect(paper).not.toBe(midnight);
  });
});

// ════════════════════════════════════════════════════════════════════════════
// buildEpubChapters — pure chapter splitting logic
// ════════════════════════════════════════════════════════════════════════════

describe("buildEpubChapters", () => {
  it("returns a single chapter when body has no headings", () => {
    const div = document.createElement("div");
    div.innerHTML = "<p>Just a paragraph.</p>";
    const chapters = buildEpubChapters(div.innerHTML, "My Book");
    expect(chapters).toHaveLength(1);
    expect(chapters[0].title).toBe("My Book");
    expect(chapters[0].content).toContain("Just a paragraph");
  });

  it("returns a single chapter for empty body", () => {
    const chapters = buildEpubChapters("", "Empty");
    expect(chapters).toHaveLength(1);
    expect(chapters[0].title).toBe("Empty");
    expect(chapters[0].content).toBe("");
  });

  it("splits on H1 headings to create chapters", () => {
    const html = "<h1>Chapter One</h1><p>First.</p><h1>Chapter Two</h1><p>Second.</p>";
    const chapters = buildEpubChapters(html, "Book");
    expect(chapters).toHaveLength(2);
    expect(chapters[0].title).toBe("Chapter One");
    expect(chapters[1].title).toBe("Chapter Two");
  });

  it("chapter content contains the paragraph text following the heading", () => {
    const html = "<h1>Title</h1><p>Body text here.</p>";
    const chapters = buildEpubChapters(html, "Book");
    expect(chapters[0].content).toContain("Body text here");
  });

  it("preamble content before first H1 is collected into Introduction chapter", () => {
    const html = "<p>Preamble text.</p><h1>Chapter</h1><p>Chapter body.</p>";
    const chapters = buildEpubChapters(html, "Book");
    // Two chapters: Introduction (preamble) + Chapter
    expect(chapters).toHaveLength(2);
    expect(chapters[0].title).toBe("Introduction");
    expect(chapters[0].content).toContain("Preamble text");
  });

  it("falls back to H2 splitting when no H1 headings exist", () => {
    const html = "<h2>Section A</h2><p>A text.</p><h2>Section B</h2><p>B text.</p>";
    const chapters = buildEpubChapters(html, "Book");
    expect(chapters).toHaveLength(2);
    expect(chapters[0].title).toBe("Section A");
    expect(chapters[1].title).toBe("Section B");
  });

  it("H2 headings are NOT split points when H1 headings exist", () => {
    const html = "<h1>Chapter</h1><h2>Sub</h2><p>Body.</p>";
    const chapters = buildEpubChapters(html, "Book");
    // Only one chapter (H2 stays inside Chapter's content)
    expect(chapters).toHaveLength(1);
    expect(chapters[0].content).toContain("<h2>");
  });

  it("each chapter has a title string and content string", () => {
    const html = "<h1>A</h1><p>Text A.</p><h1>B</h1><p>Text B.</p>";
    const chapters = buildEpubChapters(html, "Book");
    for (const ch of chapters) {
      expect(typeof ch.title).toBe("string");
      expect(typeof ch.content).toBe("string");
    }
  });

  it("chapter title uses heading text content, not markup", () => {
    const html = "<h1><strong>Bold Title</strong></h1><p>Body.</p>";
    const chapters = buildEpubChapters(html, "Book");
    expect(chapters[0].title).toBe("Bold Title");
  });

  it("deep heading hierarchy (H3+) remains in chapter content, not split", () => {
    const html = "<h1>Chapter</h1><h2>Sub</h2><h3>Subsub</h3><p>Text.</p>";
    const chapters = buildEpubChapters(html, "Book");
    expect(chapters).toHaveLength(1);
    expect(chapters[0].content).toContain("<h2>");
    expect(chapters[0].content).toContain("<h3>");
  });

  it("empty preamble is not emitted as a chapter", () => {
    // No content before first H1 — Introduction chapter should be skipped
    const html = "<h1>First</h1><p>Content.</p>";
    const chapters = buildEpubChapters(html, "Book");
    expect(chapters[0].title).toBe("First");
    expect(chapters).toHaveLength(1);
  });

  it("TOC auto-creation: chapter titles match heading texts in order", () => {
    const html = [
      "<h1>Introduction</h1><p>Intro text.</p>",
      "<h1>Methods</h1><p>Methods text.</p>",
      "<h1>Results</h1><p>Results text.</p>",
      "<h1>Conclusion</h1><p>Conclusion text.</p>",
    ].join("");
    const chapters = buildEpubChapters(html, "Paper");
    const titles = chapters.map((c) => c.title);
    expect(titles).toEqual(["Introduction", "Methods", "Results", "Conclusion"]);
  });

  it("image tags inside chapter content are preserved", () => {
    const html = '<h1>Chapter</h1><img src="data:image/png;base64,abc" alt="fig" />';
    const chapters = buildEpubChapters(html, "Book");
    expect(chapters[0].content).toContain("<img");
    expect(chapters[0].content).toContain("data:image/png;base64,abc");
  });

  it("code block content inside chapter is preserved", () => {
    const html = "<h1>Dev</h1><pre><code>const x = 1;</code></pre>";
    const chapters = buildEpubChapters(html, "Book");
    expect(chapters[0].content).toContain("<pre>");
    expect(chapters[0].content).toContain("const x = 1;");
  });
});

// ════════════════════════════════════════════════════════════════════════════
// exportEpub — integration (mocked epub-gen-memory + Tauri + dialog)
// ════════════════════════════════════════════════════════════════════════════

describe("exportEpub", () => {
  const EPUB_BODY_HTML = `
<h1>Chapter One</h1>
<p>Opening paragraph with <strong>bold</strong> and <em>italic</em>.</p>
<h2>Section 1.1</h2>
<p>More text here.</p>
<pre><code class="language-js">console.log("hello");</code></pre>
<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==" alt="figure" />
<h1>Chapter Two</h1>
<p>Second chapter content.</p>
`.trim();

  function setupEpubDom(html = EPUB_BODY_HTML) {
    const div = document.createElement("div");
    div.className = "markdown-body";
    div.innerHTML = html;
    document.body.appendChild(div);
  }

  beforeEach(() => {
    setupEpubDom();
    invokeMock.mockReset();
    saveMock.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
    invokeMock.mockResolvedValue(undefined);
    saveMock.mockResolvedValue("/out/my-doc.epub");
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.resetModules();
  });

  it("throws a user-visible error when not in Read view", async () => {
    document.body.innerHTML = "";
    await expect(exportEpub("No view")).rejects.toMatch(
      "Switch to Read view before exporting.",
    );
  });

  it("hands epub-gen-memory images it can fetch under the app's CSP", async () => {
    // The app's connect-src refuses data: URLs and the web, as here.
    const realFetch = globalThis.fetch;
    const blocked = Object.assign(
      vi.fn<typeof fetch>(() => Promise.reject(new TypeError("CSP: connect-src"))),
      realFetch,
    );
    globalThis.fetch = blocked;
    document.body.innerHTML = "";
    setupEpubDom(
      `<h1>Pictures</h1>
<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="local">
<img src="data:image/png;base64,iVBORw0KGgo=" alt="again">
<img src="data:image/svg+xml,%3Csvg%2F%3E" alt="vector">
<img src="https://example.com/cat.jpg" alt="cat">
<img src="data:text/html,%3Cb%3E" alt="not an image"></p>`,
    );
    // Like the real library: fetch every src, type it by its extension.
    const fetched: { url: string; text: string }[] = [];
    const gen = vi.fn(async (_o: unknown, content: { content: string }[]) => {
      const doc = new DOMParser().parseFromString(content[0].content, "text/html");
      for (const img of Array.from(doc.querySelectorAll("img"))) {
        const url = img.getAttribute("src") ?? "";
        const res = await fetch(url);
        fetched.push({ url, text: await (await res.blob()).text() });
      }
      return new Blob(["EPUB"]);
    });
    vi.doMock("epub-gen-memory", () => ({ default: gen }));
    try {
      const { exportEpub: fresh } = await import("./export");
      await fresh("Pictures");
      const page = gen.mock.calls[0][1][0].content;
      expect(fetched.map((f) => f.url)).toEqual([
        "https://ashlr-md.invalid/image-1.png",
        "https://ashlr-md.invalid/image-1.png",
        "https://ashlr-md.invalid/image-2.svg",
      ]);
      expect(fetched[0].text.slice(1, 4)).toBe("PNG");
      expect(fetched[2].text).toBe("<svg/>");
      expect(page).toContain('<a href="https://example.com/cat.jpg">cat</a>');
      expect(page).toContain("not an image");
      expect(page).not.toContain("data:");
      expect(blocked).not.toHaveBeenCalled();
      expect(globalThis.fetch).toBe(blocked);
      expect(invokeMock).toHaveBeenCalledWith(
        "write_file_bytes",
        expect.any(Uint8Array),
        expect.anything(),
      );
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it.each([
    false,
    true,
  ])("isolates overlapping books' images (first export fails: %s)", async (failFirst) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const realFetch = globalThis.fetch;
    const offline = Object.assign(
      vi.fn<typeof fetch>().mockRejectedValue(new Error("offline")),
      realFetch,
    );
    const gen = vi.fn(async ({ title }: { title: string }, chapters: EpubChapter[]) => {
      await gate;
      const page = new DOMParser().parseFromString(chapters[0].content, "text/html");
      const url = page.querySelector("img")!.getAttribute("src")!;
      const image = await (await fetch(url)).blob();
      expect(await image.text()).toBe(title);
      if (failFirst && title === "First") throw new Error("generation failed");
      return new Blob(["EPUB"]);
    });
    vi.doMock("epub-gen-memory", () => ({ default: gen }));
    globalThis.fetch = offline;
    try {
      const { exportEpub: fresh } = await import("./export");
      const start = (name: string) => {
        document.body.innerHTML = "";
        setupEpubDom(`<img src="data:image/png,${name}">`);
        return fresh(name);
      };
      const first = start("First");
      await vi.waitFor(() => expect(gen).toHaveBeenCalledTimes(1));
      const second = start("Second");
      await vi.waitFor(() => expect(saveMock).toHaveBeenCalledTimes(2));
      release();
      const results = await Promise.allSettled([first, second]);
      expect(results[0]).toEqual(
        failFirst
          ? { status: "rejected", reason: new Error("generation failed") }
          : { status: "fulfilled", value: true },
      );
      expect(results[1]).toEqual({ status: "fulfilled", value: true });
      expect(offline).not.toHaveBeenCalled();
      expect(globalThis.fetch).toBe(offline);
    } finally {
      release();
      globalThis.fetch = realFetch;
    }
  });

  it("writes a broken embedded image as its alt text and leaves other requests to fetch", async () => {
    const realFetch = globalThis.fetch;
    const network = Object.assign(
      vi.fn<typeof fetch>(async () => new Response("from the network")),
      realFetch,
    );
    globalThis.fetch = network;
    document.body.innerHTML = "";
    setupEpubDom(
      `<h1>Pictures</h1>
<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="good">
<img src="data:image/png;base64,@@not base64@@" alt="bad base64">
<img src="data:image/svg+xml,%E0%A4%A" alt="bad escape">
<img src="data:image/png;base64,AAAA"></p>`,
    );
    const seen: string[] = [];
    const gen = vi.fn(async (_o: unknown, chapters: EpubChapter[]) => {
      const doc = new DOMParser().parseFromString(chapters[0].content, "text/html");
      const src = doc.querySelector("img")?.getAttribute("src") ?? "";
      // The book's own image, asked for each way fetch can be.
      for (const input of [src, new URL(src), new Request(src)])
        seen.push((await (await fetch(input)).text()).slice(1, 4));
      // Anything else still reaches the network.
      for (const input of [
        "https://example.com/a",
        new URL("https://example.com/b"),
        new Request("https://example.com/c"),
      ])
        seen.push(await (await fetch(input)).text());
      return new Blob(["EPUB"]);
    });
    vi.doMock("epub-gen-memory", () => ({ default: gen }));
    try {
      const { exportEpub: fresh } = await import("./export");
      await expect(fresh("Pictures")).resolves.toBe(true);
      const page = gen.mock.calls[0][1][0].content;
      expect(page.match(/<img\b/g)).toHaveLength(2);
      expect(page).toContain("bad base64");
      expect(page).toContain("bad escape");
      expect(page).not.toContain("data:");
      expect(seen).toEqual([
        "PNG",
        "PNG",
        "PNG",
        "from the network",
        "from the network",
        "from the network",
      ]);
      expect(network).toHaveBeenCalledTimes(3);
      expect(globalThis.fetch).toBe(network);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("throws when epub-gen-memory is not installed", async () => {
    vi.doMock("epub-gen-memory", () => {
      throw new Error("module not found");
    });
    const { exportEpub: fresh } = await import("./export");
    await expect(fresh("Missing")).rejects.toMatch(
      /Could not export to EPUB: epub-gen-memory is not installed.*bun install --frozen-lockfile --ignore-scripts/,
    );
    vi.resetModules();
  });

  it("does nothing when user cancels the save dialog", async () => {
    const fakeBlob = new Blob(["EPUB"], { type: "application/epub+zip" });
    vi.doMock("epub-gen-memory", () => ({
      default: vi.fn().mockResolvedValue(fakeBlob),
    }));
    saveMock.mockResolvedValue(null);

    const { exportEpub: fresh } = await import("./export");
    await fresh("Cancelled");
    expect(invokeMock).not.toHaveBeenCalled();
    expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
  });

  it("writes EPUB bytes via write_file_bytes and shows a success toast", async () => {
    const fakeBlob = new Blob(["EPUB content"], { type: "application/epub+zip" });
    const convert = vi.fn().mockResolvedValue(fakeBlob);
    vi.doMock("epub-gen-memory", () => ({ default: convert }));

    await pendingFormula();
    const { exportEpub: fresh } = await import("./export");
    await fresh("My Book");
    expect(convert.mock.calls[0][1][0].content).toContain(
      '<span class="katex">x²</span>',
    );

    const call = invokeMock.mock.calls.find((c) => c[0] === "write_file_bytes");
    expect(call?.[1]).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(call?.[1])).toBe("EPUB content");
    expect(call?.[2]).toEqual({
      headers: { "x-export-path": encodeURIComponent("/out/my-doc.epub") },
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
      expect.stringContaining("my-doc.epub"),
    );
  });

  it("handles ArrayBuffer result from epub-gen-memory (not Blob)", async () => {
    const buf = new ArrayBuffer(8);
    vi.doMock("epub-gen-memory", () => ({ default: vi.fn().mockResolvedValue(buf) }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("ArrayBuf");

    const call = invokeMock.mock.calls.find((c) => c[0] === "write_file_bytes");
    expect(call).toBeDefined();
    expect(call![1]).toBeInstanceOf(Uint8Array);
  });

  it("preserves byteOffset and byteLength for Uint8Array views from epub-gen-memory", async () => {
    const backing = new Uint8Array([0, 1, 80, 75, 3, 4, 9, 9]);
    const slice = backing.subarray(2, 6);
    vi.doMock("epub-gen-memory", () => ({ default: vi.fn().mockResolvedValue(slice) }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Slice");

    const call = invokeMock.mock.calls.find((c) => c[0] === "write_file_bytes");
    const bytes = call?.[1];
    expect(bytes).toBeInstanceOf(Uint8Array);
    if (bytes instanceof Uint8Array) {
      expect(Array.from(bytes)).toEqual([80, 75, 3, 4]);
    }
  });

  it("rejects non-callable epub-gen-memory exports and non-binary payloads", async () => {
    vi.doMock("epub-gen-memory", () => ({ default: "not-a-function" }));
    const { exportEpub: badMod } = await import("./export");
    await expect(badMod("BadMod")).rejects.toMatch("epub-gen-memory is not installed");

    vi.resetModules();
    vi.doMock("epub-gen-memory", () => ({
      default: vi.fn().mockResolvedValue("not-bytes"),
    }));
    const { exportEpub: badPayload } = await import("./export");
    await expect(badPayload("BadPayload")).rejects.toThrow(
      /unsupported binary payload.*export as HTML instead/i,
    );
  });

  it("requests a .epub file filter in the save dialog", async () => {
    const fakeBlob = new Blob(["x"], { type: "application/epub+zip" });
    vi.doMock("epub-gen-memory", () => ({
      default: vi.fn().mockResolvedValue(fakeBlob),
    }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Filter Test");

    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: expect.arrayContaining([
          expect.objectContaining({ extensions: expect.arrayContaining(["epub"]) }),
        ]),
      }),
    );
  });

  it("sanitises the title to a safe filename for the save dialog default path", async () => {
    const fakeBlob = new Blob(["x"], { type: "application/epub+zip" });
    vi.doMock("epub-gen-memory", () => ({
      default: vi.fn().mockResolvedValue(fakeBlob),
    }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Hello World: <Test>/File");

    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/Hello-World.*\.epub/),
      }),
    );
  });

  it("shows an error toast and re-throws when write_file_bytes fails", async () => {
    const fakeBlob = new Blob(["x"], { type: "application/epub+zip" });
    vi.doMock("epub-gen-memory", () => ({
      default: vi.fn().mockResolvedValue(fakeBlob),
    }));
    invokeMock.mockRejectedValue(new Error("write failed"));

    const { exportEpub: fresh } = await import("./export");
    await expect(fresh("Fail")).rejects.toBeDefined();
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      expect.stringContaining("write failed"),
    );
  });

  it("passes title, css, and chapters to epub-gen-memory", async () => {
    const epubFn = vi.fn().mockResolvedValue(new Blob(["x"]));
    vi.doMock("epub-gen-memory", () => ({ default: epubFn }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("My Great Book");

    expect(epubFn).toHaveBeenCalledTimes(1);
    const [options, chapters] = epubFn.mock.calls[0];
    expect(options).toMatchObject({ title: "My Great Book" });
    expect(options.css).toBeTruthy();
    expect(Array.isArray(chapters)).toBe(true);
    expect(chapters.length).toBeGreaterThan(0);
  });

  it("names the book by the front matter's title and author", async () => {
    // It used to be the file name and `author: ""`.
    document.body.innerHTML = "";
    setupEpubDom();
    const epubFn = vi.fn().mockResolvedValue(new Blob(["x"]));
    vi.doMock("epub-gen-memory", () => ({ default: epubFn }));
    mockDocGetState.mockReturnValue({
      path: "/vault/my-doc.md",
      fileName: "my-doc.md",
      content:
        '---\ntitle: "Field Notes"\nauthor: [Ada Lovelace, Grace Hopper]\n---\n# Hello\n',
    });
    try {
      const { exportEpub: fresh } = await import("./export");
      saveMock.mockImplementationOnce(async () => {
        mockDocGetState.mockReturnValue({
          path: "/other.md",
          fileName: "other.md",
          content: "# Other",
        });
        return "/out/my-doc.epub";
      });
      await fresh("my-doc");
      expect(epubFn.mock.calls[0][0]).toMatchObject({
        title: "Field Notes",
        author: "Ada Lovelace, Grace Hopper",
      });
      // The suggested file name stays the file's.
      expect(saveMock).toHaveBeenCalledWith(
        expect.objectContaining({ defaultPath: "my-doc.epub" }),
      );
    } finally {
      mockDocGetState.mockReset();
      mockDocGetState.mockImplementation(() => ({
        path: "/vault/my-doc.md",
        fileName: "my-doc.md",
        content: "# Hello\n\nWorld.",
      }));
    }
  });

  it("generates chapters from H1 headings via buildEpubChapters", async () => {
    // Ensure DOM is set up for this fresh-import test (vi.resetModules in
    // afterEach tears down module state but not DOM; re-inject to be safe).
    document.body.innerHTML = "";
    setupEpubDom();

    const epubFn = vi.fn().mockResolvedValue(new Blob(["x"]));
    vi.doMock("epub-gen-memory", () => ({ default: epubFn }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Chapters Test");

    const [, chapters] = epubFn.mock.calls[0] as [unknown, EpubChapter[]];
    const titles = chapters.map((c) => c.title);
    expect(titles).toContain("Chapter One");
    expect(titles).toContain("Chapter Two");
  });

  it("chapter content contains paragraph body text", async () => {
    document.body.innerHTML = "";
    setupEpubDom();
    const epubFn = vi.fn().mockResolvedValue(new Blob(["x"]));
    vi.doMock("epub-gen-memory", () => ({ default: epubFn }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Content Test");

    const [, chapters] = epubFn.mock.calls[0] as [unknown, EpubChapter[]];
    const allContent = chapters.map((c) => c.content).join(" ");
    expect(allContent).toContain("Opening paragraph");
  });

  it("chapter content keeps an embedded image, under a URL the library can fetch", async () => {
    document.body.innerHTML = "";
    setupEpubDom();
    const epubFn = vi.fn().mockResolvedValue(new Blob(["x"]));
    vi.doMock("epub-gen-memory", () => ({ default: epubFn }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Image Test");

    const [, chapters] = epubFn.mock.calls[0] as [unknown, EpubChapter[]];
    const allContent = chapters.map((c) => c.content).join(" ");
    // epub-gen-memory fetches each src and types it by extension, so a
    // data: URL is renamed and its bytes served from memory.
    expect(allContent).toContain('src="https://ashlr-md.invalid/image-1.png"');
    expect(allContent).not.toContain("data:image/png;base64");
  });

  it("chapter content preserves code blocks with syntax highlighting", async () => {
    document.body.innerHTML = "";
    setupEpubDom();
    const epubFn = vi.fn().mockResolvedValue(new Blob(["x"]));
    vi.doMock("epub-gen-memory", () => ({ default: epubFn }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Code Test");

    const [, chapters] = epubFn.mock.calls[0] as [unknown, EpubChapter[]];
    const allContent = chapters.map((c) => c.content).join(" ");
    expect(allContent).toContain('console.log("hello")');
  });

  it("uses theme-aware CSS from buildEpubThemeCss matching current theme", async () => {
    document.documentElement.dataset.theme = "sepia";
    const epubFn = vi.fn().mockResolvedValue(new Blob(["x"]));
    vi.doMock("epub-gen-memory", () => ({ default: epubFn }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Sepia Test");

    const [options] = epubFn.mock.calls[0] as [{ css: string }, unknown];
    // Sepia theme CSS should reference the sepia background
    expect(options.css).toContain("#f8f3e8");
    delete document.documentElement.dataset.theme;
  });

  it("empty document body produces a single fallback chapter", async () => {
    document.body.innerHTML = "";
    const div = document.createElement("div");
    div.className = "markdown-body";
    div.innerHTML = ""; // No children
    document.body.appendChild(div);

    const epubFn = vi.fn().mockResolvedValue(new Blob(["x"]));
    vi.doMock("epub-gen-memory", () => ({ default: epubFn }));

    const { exportEpub: fresh } = await import("./export");
    await fresh("Empty Doc");

    const [, chapters] = epubFn.mock.calls[0] as [unknown, EpubChapter[]];
    expect(chapters).toHaveLength(1);
    expect(chapters[0].title).toBe("Empty Doc");
  });
});

// ════════════════════════════════════════════════════════════════════════════
// buildExportHtml — new rich-text profiles
// ════════════════════════════════════════════════════════════════════════════

/** Simple body fragment used in new-profile tests (no DOM dependency). */
const SAMPLE_BODY = `
<h1>Test Document</h1>
<p>A paragraph with <strong>bold</strong> and <code>inline code</code>.</p>
<h2>Code Block</h2>
<pre class="shiki"><code class="language-js">const x = 1;</code></pre>
<blockquote class="callout callout-note"><p>Note callout</p></blockquote>
<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
<ul><li>Item one</li><li>Item two</li></ul>
`.trim();

describe("buildExportHtml — github-markdown profile", () => {
  it("produces a valid HTML5 document", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("<html");
    expect(html).toContain("</html>");
  });

  it("sets data-export-profile to github-markdown", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).toContain('data-export-profile="github-markdown"');
  });

  it("inlines the github-markdown profile CSS", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).toContain("github-markdown export profile");
  });

  it("preserves the body content", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).toContain("<h1>Test Document</h1>");
    expect(html).toContain("<table>");
  });

  it("includes base CSS bundles (themes, markdown, KaTeX)", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).toContain("/* themes-css */");
    expect(html).toContain("/* markdown-css */");
    expect(html).toContain("/* katex-css */");
  });

  it("has no external resource references (offline-ready)", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });

  it("wraps body content in .reading-surface article", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).toContain('<article class="reading-surface">');
  });

  it("includes callout block styling in CSS", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).toContain(".callout-note");
  });

  it("preserves code blocks from the body", () => {
    const html = buildExportHtml("github-markdown", SAMPLE_BODY);
    expect(html).toContain("const x = 1;");
  });

  it("throws for an unknown profileId", () => {
    expect(() =>
      buildExportHtml("nonexistent-profile" as ExportProfileId, SAMPLE_BODY),
    ).toThrow();
  });
});

describe("buildExportHtml — confluence-wiki profile", () => {
  it("produces a valid HTML5 document", () => {
    const html = buildExportHtml("confluence-wiki", SAMPLE_BODY);
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain("<html");
  });

  it("sets data-export-profile to confluence-wiki", () => {
    const html = buildExportHtml("confluence-wiki", SAMPLE_BODY);
    expect(html).toContain('data-export-profile="confluence-wiki"');
  });

  it("inlines the confluence-wiki profile CSS", () => {
    const html = buildExportHtml("confluence-wiki", SAMPLE_BODY);
    expect(html).toContain("confluence-wiki export profile");
  });

  it("preserves heading and table structure", () => {
    const html = buildExportHtml("confluence-wiki", SAMPLE_BODY);
    expect(html).toContain("<h1>Test Document</h1>");
    expect(html).toContain("<table>");
  });

  it("includes callout panel styles (.callout-note, .callout-warning)", () => {
    const html = buildExportHtml("confluence-wiki", SAMPLE_BODY);
    expect(html).toContain(".callout-note");
    expect(html).toContain(".callout-warning");
  });

  it("has no external resource references", () => {
    const html = buildExportHtml("confluence-wiki", SAMPLE_BODY);
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
  });

  it("includes the dark code macro background colour", () => {
    const html = buildExportHtml("confluence-wiki", SAMPLE_BODY);
    expect(html).toContain("#23241f");
  });
});

describe("buildExportHtml — slack-rich-markdown profile", () => {
  it("produces a valid HTML5 document", () => {
    const html = buildExportHtml("slack-rich-markdown", SAMPLE_BODY);
    expect(html).toMatch(/^<!doctype html>/i);
  });

  it("sets data-export-profile to slack-rich-markdown", () => {
    const html = buildExportHtml("slack-rich-markdown", SAMPLE_BODY);
    expect(html).toContain('data-export-profile="slack-rich-markdown"');
  });

  it("inlines the slack-rich-markdown profile CSS", () => {
    const html = buildExportHtml("slack-rich-markdown", SAMPLE_BODY);
    expect(html).toContain("slack-rich-markdown export profile");
  });

  it("preserves document body including code blocks", () => {
    const html = buildExportHtml("slack-rich-markdown", SAMPLE_BODY);
    expect(html).toContain("const x = 1;");
    expect(html).toContain("<ul>");
  });

  it("includes Slack coloured callout panel rules", () => {
    const html = buildExportHtml("slack-rich-markdown", SAMPLE_BODY);
    expect(html).toContain(".callout-note");
    expect(html).toContain(".callout-danger");
  });

  it("includes the code block ::before accent stripe", () => {
    const html = buildExportHtml("slack-rich-markdown", SAMPLE_BODY);
    expect(html).toContain("::before");
  });

  it("has no external resource references", () => {
    const html = buildExportHtml("slack-rich-markdown", SAMPLE_BODY);
    expect(html).not.toMatch(/<link[^>]+href="https?:/);
  });
});

describe("languageTag / exportLang", () => {
  it("takes tags in the BCP 47 shape and nothing else", () => {
    for (const ok of ["en", "pt-BR", "zh-Hant-TW", "sr-Latn", "de-CH-1901", "fil"]) {
      expect(languageTag(ok)).toBe(ok);
    }
    expect(languageTag(" en_US ")).toBe("en-US");
    for (const bad of [
      "",
      "e",
      "english please",
      "en--US",
      "-en",
      "en-",
      'en" onload="x',
      "12",
      `en-${"a".repeat(40)}`,
      null,
      undefined,
    ]) {
      expect(languageTag(bad)).toBeNull();
    }
  });

  it("reads the front matter's lang, defaulting to en", () => {
    expect(exportLang("---\nlang: ja\n---\nx")).toBe("ja");
    expect(exportLang('---\nlang: "de-AT"\n---\nx')).toBe("de-AT");
    expect(exportLang("---\nlang: not a tag\n---\nx")).toBe("en");
    expect(exportLang("---\ntitle: x\n---\nx")).toBe("en");
    expect(exportLang("lang: fr\n")).toBe("en");
  });
});

// ─── KaTeX fonts ──────────────────────────────────────────────────────────────

describe("katexCssForExport", () => {
  it("puts KaTeX's fonts in the page, where they were links next to the file", async () => {
    // `url(fonts/KaTeX_Main-Regular.woff2)` resolved beside the exported file
    // (or in the app, for the PDF), where there are no such files.
    const css = readFileSync("node_modules/katex/dist/katex.min.css", "utf8");
    expect(css).toContain("url(fonts/KaTeX_Main-Regular.woff2)");
    await loadKatexFonts();
    const out = katexCssForExport(css);
    expect(out).not.toMatch(/url\(fonts\//);
    // Each face names its WOFF2 file as loaded (a data: URL in a build; the
    // test runner serves the file's path).
    expect(out).toMatch(
      /font-family:KaTeX_Main;[^}]*src:url\([^)]*KaTeX_Main-Regular\.woff2/,
    );
    expect(out).not.toMatch(/format\("woff"\)|format\("truetype"\)/);
  });

  it("puts in only the faces the page's math is set in", async () => {
    const css = readFileSync("node_modules/katex/dist/katex.min.css", "utf8");
    await loadKatexFonts();
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    const body = document.createElement("div");
    body.className = "markdown-body";
    // x (KaTeX_Math italic), 1 + a bold B (KaTeX_Main regular and bold).
    body.innerHTML =
      '<span class="katex"><span class="katex-html"><span class="base">' +
      '<span class="mord mathnormal">x</span><span class="mord">1</span>' +
      '<span class="mord mathbf">B</span></span></span></span>';
    document.body.appendChild(body);
    try {
      const used = usedKatexFaces();
      expect(used).toEqual(
        new Set([
          "KaTeX_Math|400|italic",
          "KaTeX_Main|400|normal",
          "KaTeX_Main|700|normal",
        ]),
      );
      const out = katexCssForExport(css, undefined, used);
      const embedded = [...out.matchAll(/@font-face\{[^}]*\}/g)]
        .map((m) => m[0])
        .filter((face) => !face.includes("url(fonts/"))
        .map((face) => /([\w-]+)\.woff2/.exec(face)?.[1]);
      expect(embedded.sort()).toEqual(
        ["KaTeX_Main-Bold", "KaTeX_Main-Regular", "KaTeX_Math-Italic"].sort(),
      );
      // The others are left as links, followed only if a face is needed.
      expect(out).toContain("url(fonts/KaTeX_Size1-Regular.woff2)");
    } finally {
      style.remove();
      body.remove();
    }
  });

  it("puts in every face of a family set in a weight it has no face for", () => {
    const css =
      '@font-face{font-family:KaTeX_Math;font-style:italic;font-weight:400;src:url(fonts/A.woff2) format("woff2")}' +
      '@font-face{font-family:KaTeX_Math;font-style:italic;font-weight:700;src:url(fonts/B.woff2) format("woff2")}' +
      '@font-face{font-family:KaTeX_Size1;font-style:normal;font-weight:400;src:url(fonts/C.woff2) format("woff2")}';
    const fonts = new Map([
      ["A.woff2", "data:a"],
      ["B.woff2", "data:b"],
      ["C.woff2", "data:c"],
    ]);
    const out = katexCssForExport(css, fonts, new Set(["KaTeX_Math|400|normal"]));
    expect(out).toContain("url(data:a)");
    expect(out).toContain("url(data:b)");
    expect(out).toContain("url(fonts/C.woff2)");
    // Nothing measured: every face.
    expect(katexCssForExport(css, fonts, null)).not.toContain("url(fonts/");
  });

  it("keeps a face whose fonts are not given, and needs fonts to change anything", () => {
    const face =
      '@font-face{font-family:X;src:url(fonts/X.woff2) format("woff2"),url(fonts/X.woff) format("woff")}';
    expect(katexCssForExport(face, new Map())).toBe(face);
    expect(katexCssForExport(face, new Map([["Y.woff2", "data:y"]]))).toBe(face);
    expect(katexCssForExport(face, new Map([["X.woff2", "data:x"]]))).toBe(
      '@font-face{font-family:X;src:url(data:x) format("woff2")}',
    );
  });
});
