/**
 * copyRichText.test.ts — unit tests for src/lib/copyRichText.ts
 *
 * Coverage:
 *   (1)  wrapRichTextBody — wrapping, empty, whitespace
 *   (2)  cloneWithoutInjectedChrome — review card stripping
 *   (3)  buildThemeAwareRichHtml — theme variants, CSS embedding, edge cases
 *   (4)  THEME_PALETTES — structure / completeness
 *   (5)  copyAsRichText — clipboard interaction, format param, fallback paths,
 *        empty-doc guard, view-mode switching
 */

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

// ── All vi.mock() calls BEFORE imports that trigger side-effects ──────────────

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../store/toastStore", () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("./waitForElement", () => ({
  waitForElement: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./export", async (importOriginal) => ({
  // The real wait: it watches the DOM, as the exports do.
  waitForRenderedContent: (await importOriginal<typeof import("./export")>())
    .waitForRenderedContent,
  // The real language rules, as the exports apply them.
  DEFAULT_EXPORT_LANG: "en",
  exportLang: (await importOriginal<typeof import("./export")>()).exportLang,
  languageTag: (await importOriginal<typeof import("./export")>()).languageTag,
  cloneWithoutInjectedChrome: vi.fn().mockImplementation((el: Element) => {
    const clone = el.cloneNode(true) as Element;
    for (const node of clone.querySelectorAll(".review-card")) node.remove();
    return clone;
  }),
}));

// Vite ?raw CSS imports are not resolved in the Vitest happy-dom environment —
// mock them with representative stub strings so the HTML builder can run.
vi.mock("katex/dist/katex.min.css?raw", () => ({ default: "/* katex-stub */" }));
vi.mock("../styles/markdown.css?raw", () => ({ default: "/* markdown-stub */" }));
vi.mock("../styles/themes.css?raw", () => ({ default: "/* themes-stub */" }));

/** Shared mutable doc state — tests mutate it, beforeEach resets it. */
const docState = {
  path: "/tmp/test.md" as string | null,
  content: "# Hello\n\nWorld\n",
  viewMode: "read" as "read" | "edit" | "source",
  setViewMode: vi.fn(),
};

vi.mock("../store/documentStore", () => ({
  useDocumentStore: {
    get getState() {
      return () => docState;
    },
  },
}));

// ── Imports under test (after mocks) ─────────────────────────────────────────

import { toast } from "../store/toastStore";
import {
  buildRichTextHtml,
  buildThemeAwareRichHtml,
  clipboardError,
  copyAsRichText,
  copyDocumentAsRichText,
  THEME_PALETTES,
  wrapRichTextBody,
} from "./copyRichText";
import { cloneWithoutInjectedChrome } from "./export";
import { waitForElement } from "./waitForElement";

const toastInfoMock = vi.mocked(toast.info);
const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);
const waitForElementMock = vi.mocked(waitForElement);

// ── Clipboard stubs ───────────────────────────────────────────────────────────

class MockClipboardItem implements ClipboardItem {
  readonly presentationStyle: PresentationStyle = "unspecified";
  readonly types: readonly string[];

  static supports(): boolean {
    return true;
  }

  constructor(
    public readonly data: Record<string, string | Blob | PromiseLike<string | Blob>>,
  ) {
    this.types = Object.keys(data);
  }

  async getType(type: string): Promise<Blob> {
    const value = await this.data[type];
    if (value instanceof Blob) return value;
    if (typeof value === "string") return new Blob([value], { type });
    throw new Error(`Missing clipboard type: ${type}`);
  }
}

/** Mutable clipboard state so tests can inspect calls and simulate failures. */
let clipboardWriteMock: Mock<(items: ClipboardItem[]) => Promise<void>>;
let clipboardWriteTextMock: Mock<(text: string) => Promise<void>>;

function writtenClipboardItem(callIndex = 0): MockClipboardItem {
  const items = clipboardWriteMock.mock.calls[callIndex]?.[0];
  expect(items).toBeDefined();
  const first = items?.[0];
  if (!(first instanceof MockClipboardItem)) {
    throw new Error("Expected MockClipboardItem in clipboard.write call");
  }
  return first;
}

async function writtenClipboardText(type: "text/html" | "text/plain"): Promise<string> {
  const blob = await writtenClipboardItem().getType(type);
  return blob.text();
}

function installClipboardMocks(
  opts: { writeRejects?: boolean; noClipboardItem?: boolean } = {},
) {
  clipboardWriteMock = vi
    .fn<(items: ClipboardItem[]) => Promise<void>>()
    .mockImplementation(
      opts.writeRejects
        ? () => Promise.reject(new Error("clipboard write denied"))
        : () => Promise.resolve(),
    );
  clipboardWriteTextMock = vi
    .fn<(text: string) => Promise<void>>()
    .mockResolvedValue(undefined);

  Object.defineProperty(globalThis, "navigator", {
    value: {
      clipboard: { write: clipboardWriteMock, writeText: clipboardWriteTextMock },
    },
    writable: true,
    configurable: true,
  });

  if (opts.noClipboardItem) {
    Reflect.deleteProperty(globalThis, "ClipboardItem");
  } else {
    globalThis.ClipboardItem = MockClipboardItem;
  }
}

// ── Setup / teardown ──────────────────────────────────────────────────────────

beforeEach(() => {
  docState.path = "/tmp/test.md";
  docState.content = "# Hello\n\nWorld\n";
  docState.viewMode = "read";
  docState.setViewMode.mockReset();
  toastInfoMock.mockReset();
  toastSuccessMock.mockReset();
  toastErrorMock.mockReset();
  waitForElementMock.mockReset().mockResolvedValue(null);
  installClipboardMocks();

  // DOM: install a .markdown-body element so the capture path finds it.
  const existing = document.querySelector(".markdown-body");
  if (existing) existing.remove();
  const el = document.createElement("div");
  el.className = "markdown-body";
  el.innerHTML = "<h1>Hello</h1><p>World</p>";
  document.body.appendChild(el);
});

afterEach(() => {
  vi.clearAllMocks();
  document.querySelector(".markdown-body")?.remove();
});

// ═══════════════════════════════════════════════════════════════════════════════
// (1) wrapRichTextBody
// ═══════════════════════════════════════════════════════════════════════════════

describe("wrapRichTextBody", () => {
  it("wraps body markup in an inline-styled div", () => {
    const html = wrapRichTextBody("<h1>Title</h1><p>Hello <strong>world</strong></p>");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>world</strong>");
    expect(html.startsWith('<div style="')).toBe(true);
    expect(html.endsWith("</div>")).toBe(true);
    expect(html).toContain("font-family");
  });

  it("preserves rich constructs verbatim: lists, links, code, and tables", () => {
    const body = [
      "<ul><li>one</li><li>two</li></ul>",
      '<a href="https://example.com">link</a>',
      "<pre><code>const a = 1;</code></pre>",
      "<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>c</td></tr></tbody></table>",
    ].join("");
    const html = wrapRichTextBody(body);
    expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(html).toContain('<a href="https://example.com">link</a>');
    expect(html).toContain("<code>const a = 1;</code>");
    expect(html).toContain("<td>c</td>");
  });

  it("returns an empty string when the body is empty or whitespace", () => {
    expect(wrapRichTextBody("")).toBe("");
    expect(wrapRichTextBody("   \n  ")).toBe("");
  });

  it("trims surrounding whitespace before wrapping", () => {
    expect(wrapRichTextBody("\n  <p>x</p>\n")).toBe(wrapRichTextBody("<p>x</p>"));
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// (2) cloneWithoutInjectedChrome
// ═══════════════════════════════════════════════════════════════════════════════

describe("cloneWithoutInjectedChrome", () => {
  it("strips the injected review card but keeps document content", () => {
    const body = document.createElement("div");
    body.className = "markdown-body";
    body.innerHTML =
      '<aside class="review-card">SUMMARY</aside><h1>Real Title</h1><p>Body text</p>';
    const cleaned = cloneWithoutInjectedChrome(body);
    expect(cleaned.querySelector(".review-card")).toBeNull();
    expect(cleaned.innerHTML).toContain("<h1>Real Title</h1>");
    expect(cleaned.innerHTML).toContain("Body text");
    // Original element must be untouched (clone, not mutate).
    expect(body.querySelector(".review-card")).not.toBeNull();
  });

  it("is a no-op for a body with no injected chrome", () => {
    const body = document.createElement("div");
    body.innerHTML = "<h1>Doc</h1><p>x</p>";
    expect(cloneWithoutInjectedChrome(body).innerHTML).toBe("<h1>Doc</h1><p>x</p>");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// (3) buildThemeAwareRichHtml — theme variants, CSS embedding, edge cases
// ═══════════════════════════════════════════════════════════════════════════════

describe("buildThemeAwareRichHtml", () => {
  it("returns empty string for empty body", () => {
    expect(buildThemeAwareRichHtml("", "paper")).toBe("");
    expect(buildThemeAwareRichHtml("   ", "paper")).toBe("");
  });

  it("produces a valid HTML5 document", () => {
    const html = buildThemeAwareRichHtml("<h1>Test</h1>", "paper");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<html");
    expect(html).toContain("</html>");
    expect(html).toContain("<head>");
    expect(html).toContain("<body>");
  });

  it("embeds the body inside .markdown-body inside .reading-surface", () => {
    const html = buildThemeAwareRichHtml("<h1>Hello</h1>", "paper");
    expect(html).toContain('class="reading-surface"');
    expect(html).toContain('class="markdown-body"');
    expect(html).toContain("<h1>Hello</h1>");
  });

  it("sets data-theme attribute on <html> for paper theme", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "paper");
    expect(html).toContain('data-theme="paper"');
  });

  it("sets data-theme attribute on <html> for sepia theme", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "sepia");
    expect(html).toContain('data-theme="sepia"');
  });

  it("sets data-theme attribute on <html> for midnight theme", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "midnight");
    expect(html).toContain('data-theme="midnight"');
  });

  it("paper theme: embeds the correct background colour token", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "paper");
    expect(html).toContain("--bg:#ffffff");
  });

  it("sepia theme: embeds the correct background colour token", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "sepia");
    expect(html).toContain("--bg:#f5edda");
  });

  it("midnight theme: embeds the correct background colour token", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "midnight");
    expect(html).toContain("--bg:#16181d");
  });

  it("inlines the themes CSS stub", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "paper");
    expect(html).toContain("/* themes-stub */");
  });

  it("inlines the markdown CSS stub", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "paper");
    expect(html).toContain("/* markdown-stub */");
  });

  it("inlines the KaTeX CSS stub (math rendering preserved)", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "paper");
    expect(html).toContain("/* katex-stub */");
  });

  it("preserves syntax-highlighted code block markup (Shiki inline spans)", () => {
    const codeHtml =
      '<pre class="shiki"><code><span style="color:#e6db74">"hello"</span></code></pre>';
    const html = buildThemeAwareRichHtml(codeHtml, "paper");
    expect(html).toContain('style="color:#e6db74"');
    expect(html).toContain('"hello"');
  });

  it("preserves Mermaid SVG diagrams", () => {
    const mermaidHtml =
      '<div class="mermaid-block"><svg viewBox="0 0 100 100"><rect width="100" height="100"/></svg></div>';
    const html = buildThemeAwareRichHtml(mermaidHtml, "paper");
    expect(html).toContain("<svg");
    expect(html).toContain('viewBox="0 0 100 100"');
  });

  it("preserves KaTeX-rendered math HTML structure", () => {
    const mathHtml =
      '<span class="katex"><span class="katex-html"><span class="base"><span class="mord">E</span></span></span></span>';
    const html = buildThemeAwareRichHtml(mathHtml, "paper");
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="mord"');
  });

  it("handles frontmatter-stripped content (no YAML leakage)", () => {
    const body = "<h1>Doc</h1><p>Content without frontmatter.</p>";
    const html = buildThemeAwareRichHtml(body, "paper");
    expect(html).not.toContain("---");
    expect(html).toContain("<h1>Doc</h1>");
  });

  it("handles nested lists without corruption", () => {
    const nested = "<ul><li>A<ul><li>B</li><li>C</li></ul></li><li>D</li></ul>";
    const html = buildThemeAwareRichHtml(nested, "paper");
    expect(html).toContain(
      "<ul><li>A<ul><li>B</li><li>C</li></ul></li><li>D</li></ul>",
    );
  });

  it("falls back to paper palette for an unknown theme", () => {
    const html = buildThemeAwareRichHtml("<p>x</p>", "unicorn");
    // paper background is white
    expect(html).toContain("--bg:#ffffff");
    // data-theme still reflects what was passed
    expect(html).toContain('data-theme="unicorn"');
  });

  it("does not reference any external resources (offline-ready)", () => {
    const html = buildThemeAwareRichHtml("<p>test</p>", "paper");
    // No http(s):// links in the <style> block.
    const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
    expect(styleMatch).not.toBeNull();
    const styleBlock = styleMatch![1];
    expect(styleBlock).not.toMatch(/https?:\/\//);
  });

  it("produces identical output on repeated calls (deterministic)", () => {
    const a = buildThemeAwareRichHtml("<p>stable</p>", "sepia");
    const b = buildThemeAwareRichHtml("<p>stable</p>", "sepia");
    expect(a).toBe(b);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// (4) THEME_PALETTES — structure and completeness
// ═══════════════════════════════════════════════════════════════════════════════

describe("THEME_PALETTES", () => {
  const REQUIRED_TOKENS = [
    "--bg",
    "--text",
    "--accent",
    "--border",
    "--code-bg",
    "--inline-code-bg",
    "--inline-code-text",
    "--quote-border",
    "--quote-text",
  ];

  for (const theme of ["paper", "sepia", "midnight"] as const) {
    it(`${theme} palette defines all required colour tokens`, () => {
      const palette = THEME_PALETTES[theme];
      expect(palette).toBeDefined();
      for (const token of REQUIRED_TOKENS) {
        expect(palette[token], `${theme} is missing token ${token}`).toBeTruthy();
      }
    });
  }

  it("paper background is white (#ffffff)", () => {
    expect(THEME_PALETTES.paper["--bg"]).toBe("#ffffff");
  });

  it("sepia background is warm cream (#f5edda)", () => {
    expect(THEME_PALETTES.sepia["--bg"]).toBe("#f5edda");
  });

  it("midnight background is dark (#16181d)", () => {
    expect(THEME_PALETTES.midnight["--bg"]).toBe("#16181d");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// (5) copyAsRichText — clipboard interaction, format variants, fallback paths
// ═══════════════════════════════════════════════════════════════════════════════

describe("copyAsRichText", () => {
  it("shows info toast and returns early when no doc is open", async () => {
    docState.path = null;
    await copyAsRichText("auto");
    expect(toastInfoMock).toHaveBeenCalledWith("Open a document first");
    expect(clipboardWriteMock).not.toHaveBeenCalled();
  });

  it("shows info toast and returns early when content is blank", async () => {
    docState.content = "   \n  ";
    await copyAsRichText("auto");
    expect(toastInfoMock).toHaveBeenCalledWith("Open a document first");
    expect(clipboardWriteMock).not.toHaveBeenCalled();
  });

  it("switches to read view and waits when not in read mode", async () => {
    docState.viewMode = "edit";
    await copyAsRichText("auto");
    expect(docState.setViewMode).toHaveBeenCalledWith("read");
    expect(waitForElementMock).toHaveBeenCalledWith(".markdown-body");
  });

  it("does NOT switch view when already in read mode", async () => {
    docState.viewMode = "read";
    await copyAsRichText("auto");
    expect(docState.setViewMode).not.toHaveBeenCalled();
  });

  it("calls navigator.clipboard.write with text/html and text/plain blobs", async () => {
    await copyAsRichText("auto");
    expect(clipboardWriteMock).toHaveBeenCalledOnce();
    expect(clipboardWriteMock.mock.calls[0]?.[0]).toHaveLength(1);
    const item = writtenClipboardItem();
    expect(item.data["text/html"]).toBeInstanceOf(Blob);
    expect(item.data["text/plain"]).toBeInstanceOf(Blob);
  });

  it("format='auto': text/plain blob contains Markdown source", async () => {
    docState.content = "# Test\n\nContent\n";
    await copyAsRichText("auto");
    const plainText = await writtenClipboardText("text/plain");
    expect(plainText).toBe("# Test\n\nContent\n");
  });

  it("format='markdown': text/plain blob contains Markdown source", async () => {
    docState.content = "# Test\n";
    await copyAsRichText("markdown");
    const plainText = await writtenClipboardText("text/plain");
    expect(plainText).toBe("# Test\n");
  });

  it("format='html': text/plain blob contains the standalone HTML", async () => {
    await copyAsRichText("html");
    const plainText = await writtenClipboardText("text/plain");
    expect(plainText).toContain("<!doctype html>");
  });

  it("text/html blob contains theme-aware standalone HTML", async () => {
    await copyAsRichText("auto");
    const htmlText = await writtenClipboardText("text/html");
    expect(htmlText).toContain("<!doctype html>");
    expect(htmlText).toContain("/* themes-stub */");
    expect(htmlText).toContain("/* markdown-stub */");
  });

  it("shows success toast after a successful clipboard write", async () => {
    await copyAsRichText("auto");
    expect(toastSuccessMock).toHaveBeenCalledWith("Copied as rich HTML");
  });

  it("falls back to writeText when ClipboardItem is unavailable", async () => {
    installClipboardMocks({ noClipboardItem: true });
    await copyAsRichText("auto");
    expect(clipboardWriteTextMock).toHaveBeenCalledOnce();
    expect(toastSuccessMock).toHaveBeenCalledWith("Copied as rich HTML");
  });

  it("falls back to writeText when clipboard.write rejects", async () => {
    installClipboardMocks({ writeRejects: true });
    await copyAsRichText("auto");
    expect(clipboardWriteTextMock).toHaveBeenCalledOnce();
    expect(toastSuccessMock).toHaveBeenCalled();
  });

  it("shows error toast when both write and writeText fail", async () => {
    installClipboardMocks({ writeRejects: true });
    clipboardWriteTextMock.mockRejectedValueOnce(new Error("write failed"));
    await copyAsRichText("auto");
    expect(toastErrorMock).toHaveBeenCalledWith(
      "Couldn't copy to the clipboard: write failed. Select the text and copy it yourself.",
    );
  });

  it("reads the active theme from document.documentElement.dataset.theme", async () => {
    document.documentElement.dataset.theme = "midnight";
    await copyAsRichText("auto");
    const htmlText = await writtenClipboardText("text/html");
    expect(htmlText).toContain('data-theme="midnight"');
    expect(htmlText).toContain("--bg:#16181d");
    // Restore default
    document.documentElement.dataset.theme = "paper";
  });

  it("uses paper theme when no data-theme attribute is set", async () => {
    delete document.documentElement.dataset.theme;
    await copyAsRichText("auto");
    const htmlText = await writtenClipboardText("text/html");
    expect(htmlText).toContain("--bg:#ffffff");
    // Restore
    document.documentElement.dataset.theme = "paper";
  });

  it("preserves code block content from the DOM body", async () => {
    const el = document.querySelector(".markdown-body")!;
    el.innerHTML = '<pre><code class="language-ts">const x = 1;</code></pre>';
    await copyAsRichText("auto");
    const htmlText = await writtenClipboardText("text/html");
    expect(htmlText).toContain("const x = 1;");
  });

  it("strips the .review-card from the copied HTML", async () => {
    const el = document.querySelector(".markdown-body")!;
    el.innerHTML = '<aside class="review-card">AI REVIEW</aside><h1>Doc</h1>';
    await copyAsRichText("auto");
    const htmlText = await writtenClipboardText("text/html");
    expect(htmlText).not.toContain("AI REVIEW");
    // Text content of the heading must survive (tag may be normalised by DOMPurify).
    expect(htmlText).toContain("Doc");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// clipboardError — a refused copy says why and what to do next
// ═══════════════════════════════════════════════════════════════════════════════

describe("clipboardError", () => {
  it("tells the user to focus the window when copying was not allowed", () => {
    expect(clipboardError(new Error("NotAllowedError: write not allowed"))).toBe(
      "Couldn't copy to the clipboard: NotAllowedError: write not allowed. Click the window to focus it, then copy again.",
    );
    expect(clipboardError(new Error("Permission denied"))).toContain(
      "Click the window to focus it, then copy again.",
    );
  });

  it("tells the user to copy the text themselves for any other failure", () => {
    expect(clipboardError(new Error("clipboard is busy"))).toBe(
      "Couldn't copy to the clipboard: clipboard is busy. Select the text and copy it yourself.",
    );
    expect(clipboardError("wat")).toContain("Select the text and copy it yourself.");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// buildRichTextHtml — DOMPurify pass + wrapRichTextBody
// ═══════════════════════════════════════════════════════════════════════════════

describe("buildRichTextHtml", () => {
  it("sanitizes and wraps the inner HTML — preserves text content", () => {
    // DOMPurify may or may not preserve heading tags in the happy-dom test env,
    // but it always preserves text content. We check for the wrapper div and
    // that the text we passed in survives the sanitization pass.
    const result = buildRichTextHtml("<h1>Title</h1><p>text</p>");
    expect(result).toContain("Title");
    expect(result).toContain("text");
    expect(result.startsWith('<div style="')).toBe(true);
  });

  it("returns empty string for empty input", () => {
    expect(buildRichTextHtml("")).toBe("");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Images still loading
// ═══════════════════════════════════════════════════════════════════════════════

describe("rich copies wait for the read view", () => {
  /** A read view showing an image that is still loading, done after `ms`. */
  function loadingImage(ms: number) {
    const body = document.querySelector(".markdown-body") as HTMLElement;
    body.innerHTML =
      '<p>Before</p><span class="wikiembed wikiembed--loading" data-name="chart.png">Loading chart.png…</span>';
    setTimeout(() => {
      const span = body.querySelector(".wikiembed--loading");
      const img = document.createElement("img");
      img.setAttribute("src", "data:image/png;base64,AAAA");
      img.setAttribute("alt", "chart");
      span?.replaceWith(img);
    }, ms);
  }

  const copiedHtml = () => writtenClipboardText("text/html");

  it.each([
    ["document", copyDocumentAsRichText],
    ["theme-aware", copyAsRichText],
  ] as const)("%s copy captures the rendered formula on first open", async (_, copy) => {
    const body = document.querySelector(".markdown-body") as HTMLElement;
    body.innerHTML = '<p>Area: <code class="language-math">x^2</code></p>';
    vi.spyOn(await import("./math"), "mathSettled").mockImplementationOnce(async () => {
      await new Promise((done) => setTimeout(done, 0));
      body.innerHTML = '<p>Area: <span class="katex">x²</span></p>';
    });
    await copy();
    const html = await copiedHtml();
    expect(html).toContain('<span class="katex">x²</span>');
    expect(html).not.toContain("x^2");
  });

  it("copyDocumentAsRichText copies the image, not its name", async () => {
    loadingImage(30);
    await copyDocumentAsRichText();
    const html = await copiedHtml();
    expect(html).toContain("<img");
    expect(html).not.toContain("Loading chart.png");
  });

  it("copyAsRichText copies the image, not its name", async () => {
    loadingImage(30);
    await copyAsRichText("auto");
    const html = await copiedHtml();
    expect(html).toContain("<img");
    expect(html).not.toContain("Loading chart.png");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// The document's language
// ═══════════════════════════════════════════════════════════════════════════════

describe("rich copies name the document's language", () => {
  const copiedHtml = () => writtenClipboardText("text/html");

  it("copyAsRichText writes the front matter's lang on <html>", async () => {
    // It wrote <html lang="en"> for every document.
    docState.content = "---\nlang: fr-CA\n---\n# Bonjour\n";
    await copyAsRichText("auto");
    expect(await copiedHtml()).toContain('<html lang="fr-CA"');
  });

  it("copyAsRichText writes en for no lang, or one that is not a tag", async () => {
    docState.content = "# Hello\n";
    await copyAsRichText("auto");
    expect(await copiedHtml()).toContain('<html lang="en"');
    clipboardWriteMock.mockClear();
    docState.content = "---\nlang: '\"><script>x</script>'\n---\n# Hi\n";
    await copyAsRichText("auto");
    const html = await copiedHtml();
    expect(html).toContain('<html lang="en"');
    expect(html).not.toContain("<script>x");
  });

  it("copyDocumentAsRichText names the language on the pasted block", async () => {
    docState.content = "---\nlang: de_AT\n---\n# Hallo\n";
    await copyDocumentAsRichText();
    expect(await copiedHtml()).toMatch(/^<div lang="de-AT" style="/);
  });

  it("buildThemeAwareRichHtml validates the lang it is given", () => {
    expect(buildThemeAwareRichHtml("<p>x</p>", "paper", "ja")).toContain(
      '<html lang="ja"',
    );
    expect(buildThemeAwareRichHtml("<p>x</p>", "paper", 'x" onload="y')).toContain(
      '<html lang="en"',
    );
    expect(buildThemeAwareRichHtml("<p>x</p>", "paper")).toContain('<html lang="en"');
    expect(wrapRichTextBody("<p>x</p>", "bad tag")).toMatch(/^<div style="/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// "Copy as rich text" (⌘⇧C), from the user's side
// ═══════════════════════════════════════════════════════════════════════════════

describe("copyDocumentAsRichText", () => {
  const body = () => document.querySelector(".markdown-body") as HTMLElement;

  it("puts the formatted document and its Markdown on the clipboard together", async () => {
    await copyDocumentAsRichText();
    expect(clipboardWriteMock).toHaveBeenCalledOnce();
    // Mail and chat apps paste this one, formatting kept.
    const html = await writtenClipboardText("text/html");
    expect(html).toMatch(/^<div lang="en" style="[^"]*font-family:[^"]*">/);
    // (happy-dom's DOMPurify unwraps the first element, so match the text.)
    expect(html).toContain("Hello");
    expect(html).toContain("<p>World</p>");
    // A plain editor pastes the source.
    expect(await writtenClipboardText("text/plain")).toBe("# Hello\n\nWorld\n");
    expect(toastSuccessMock).toHaveBeenCalledWith("Copied as rich text");
    expect(clipboardWriteTextMock).not.toHaveBeenCalled();
  });

  it.each([
    ["no document is open", null, "# Hello\n"],
    ["the document is blank", "/tmp/test.md", " \n\n"],
  ])("says so and copies nothing when %s", async (_, path, content) => {
    docState.path = path;
    docState.content = content;
    await copyDocumentAsRichText();
    expect(toastInfoMock).toHaveBeenCalledWith("Open a document first");
    expect(clipboardWriteMock).not.toHaveBeenCalled();
    expect(clipboardWriteTextMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it.each([
    "edit",
    "source",
  ] as const)("from %s view it shows Read view and waits for it to render", async (mode) => {
    docState.viewMode = mode;
    await copyDocumentAsRichText();
    expect(docState.setViewMode).toHaveBeenCalledWith("read");
    expect(waitForElementMock).toHaveBeenCalledWith(".markdown-body");
    expect(await writtenClipboardText("text/html")).toContain("<p>World</p>");
  });

  it("leaves the view alone in Read view", async () => {
    await copyDocumentAsRichText();
    expect(docState.setViewMode).not.toHaveBeenCalled();
  });

  it("copies the document without the app's review card", async () => {
    body().innerHTML =
      '<div class="review-card"><button>Approve</button></div><p>Body text</p>';
    await copyDocumentAsRichText();
    const html = await writtenClipboardText("text/html");
    expect(html).toContain("Body text");
    expect(html).not.toContain("review-card");
    expect(html).not.toContain("Approve");
    // The copy is of a clone: the card is still on screen.
    expect(body().querySelector(".review-card")).not.toBeNull();
  });

  it("falls back to copying the Markdown where rich clipboard writes are unsupported", async () => {
    installClipboardMocks({ noClipboardItem: true });
    await copyDocumentAsRichText();
    expect(clipboardWriteMock).not.toHaveBeenCalled();
    expect(clipboardWriteTextMock).toHaveBeenCalledOnce();
    expect(clipboardWriteTextMock).toHaveBeenCalledWith("# Hello\n\nWorld\n");
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("falls back to copying the Markdown when the rich write is refused", async () => {
    installClipboardMocks({ writeRejects: true });
    await copyDocumentAsRichText();
    expect(clipboardWriteTextMock).toHaveBeenCalledOnce();
    expect(clipboardWriteTextMock).toHaveBeenCalledWith("# Hello\n\nWorld\n");
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("when nothing can be written, says why and what to do, and claims no success", async () => {
    installClipboardMocks({ writeRejects: true });
    clipboardWriteTextMock.mockRejectedValueOnce(new Error("Write permission denied."));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await copyDocumentAsRichText();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(toastErrorMock).toHaveBeenCalledOnce();
    expect(toastErrorMock.mock.calls[0][0]).toMatch(
      /^Couldn't copy to the clipboard: .*Click the window to focus it, then copy again\.$/,
    );
    warn.mockRestore();
  });

  it("when Read view never renders, copies the Markdown, not an empty rich block", async () => {
    docState.viewMode = "source";
    body().remove();
    await copyDocumentAsRichText();
    expect(clipboardWriteMock).not.toHaveBeenCalled();
    expect(clipboardWriteTextMock).toHaveBeenCalledOnce();
    expect(clipboardWriteTextMock).toHaveBeenCalledWith("# Hello\n\nWorld\n");
  });
});

describe("copyAsRichText with nothing rendered", () => {
  it("names Read view when it is not on screen, and copies nothing", async () => {
    docState.viewMode = "edit";
    document.querySelector(".markdown-body")?.remove();
    await copyAsRichText("auto");
    expect(toastInfoMock).toHaveBeenCalledWith(
      "Nothing to copy. Switch to Read view first.",
    );
    expect(clipboardWriteMock).not.toHaveBeenCalled();
    expect(clipboardWriteTextMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("says there is nothing to copy when the rendered body is empty", async () => {
    (document.querySelector(".markdown-body") as HTMLElement).innerHTML = "  \n ";
    await copyAsRichText("auto");
    expect(toastInfoMock).toHaveBeenCalledWith("Nothing to copy.");
    expect(clipboardWriteMock).not.toHaveBeenCalled();
    expect(clipboardWriteTextMock).not.toHaveBeenCalled();
  });

  it("format 'html' with no rich clipboard still copies the standalone page as text", async () => {
    installClipboardMocks({ noClipboardItem: true });
    await copyAsRichText("html");
    const text = clipboardWriteTextMock.mock.calls[0][0];
    expect(text).toMatch(/^<!doctype html>/);
    expect(text).toContain('<div class="markdown-body">');
    expect(text).toContain("<p>World</p>");
  });
});
