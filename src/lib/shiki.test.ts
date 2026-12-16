import { describe, expect, it, vi } from "vitest";
import { highlightCode } from "./shiki";

vi.mock("shiki", async (importOriginal) => {
  const actual = await importOriginal<typeof import("shiki")>();
  return { ...actual, createHighlighter: vi.fn(actual.createHighlighter) };
});

describe("highlightCode", () => {
  it("emits both light and dark token colours so theme switches need no re-highlight", async () => {
    const html = await highlightCode("const x = 1;", "ts");
    expect(html).toContain("--shiki-light");
    expect(html).toContain("--shiki-dark");
    expect(html).toContain("const");
  });

  it("treats common aliases as the language they name", async () => {
    const [sh, bash, js, javascript] = await Promise.all([
      highlightCode("echo hi", "sh"),
      highlightCode("echo hi", "bash"),
      highlightCode("let a = 1", "JS"),
      highlightCode("let a = 1", "javascript"),
    ]);
    expect(sh).toBe(bash);
    expect(js).toBe(javascript);
  });

  it("loads a language on demand", async () => {
    const html = await highlightCode("key: value", "yml");
    expect(html).toContain("--shiki-light");
  });

  it("highlights fenced code inside a Markdown block in its own language", async () => {
    const html = await highlightCode(
      "~~~go\nfunc main() {}\n~~~\n\n```nope\nx\n```",
      "md",
    );
    // `func` is its own token only when the Go grammar is loaded.
    expect(html).toMatch(/>func<\/span>/);
  });

  it("loads only the grammars the highlighted blocks name", async () => {
    const { createHighlighter } = await import("shiki");
    const spy = vi.mocked(createHighlighter);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].langs).toEqual([]);
    const loaded = (await spy.mock.results[0].value).getLoadedLanguages();
    for (const lang of ["python", "rust", "tsx", "css"])
      expect(loaded).not.toContain(lang);
  });

  it("returns null for a language Shiki does not know", async () => {
    expect(await highlightCode("whatever", "not-a-language")).toBeNull();
  });

  it("escapes code so source text never becomes markup", async () => {
    const html = await highlightCode("<script>x</script>", "html");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&#x3C;");
  });
});
