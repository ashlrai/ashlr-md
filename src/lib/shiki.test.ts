import { describe, expect, it } from "vitest";
import { highlightCode } from "./shiki";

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

  it("loads a language outside the preloaded set on demand", async () => {
    const html = await highlightCode("key: value", "yml");
    expect(html).toContain("--shiki-light");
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
