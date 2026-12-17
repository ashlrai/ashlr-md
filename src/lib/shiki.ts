/**
 * Lazy, singleton Shiki highlighter.
 *
 * Code is highlighted once with BOTH a light and dark theme using
 * `defaultColor: false`, which emits `--shiki-light` / `--shiki-dark` CSS
 * variables on each token. markdown.css then picks the right variable for the
 * active app theme, so theme switching needs no re-highlight.
 *
 * Each grammar loads the first time a code block names its language. Eleven
 * used to load with the engine, so one `bash` block made the window read about
 * a megabyte of grammars it never used.
 */
import type { BundledLanguage, Highlighter } from "shiki";

const LIGHT_THEME = "github-light";
const DARK_THEME = "github-dark";

const ALIASES: Record<string, string> = {
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  js: "javascript",
  ts: "typescript",
  py: "python",
  rs: "rust",
  yml: "yaml",
  "c++": "cpp",
  "c#": "csharp",
};

/** An opening code fence and the language it names. */
const FENCE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*([\w+#-]+)/gm;

interface Shiki {
  highlighter: Highlighter;
  /** Load `lang` unless it is loaded; false when Shiki has no such grammar. */
  load(lang: string): Promise<boolean>;
}

let shiki: Promise<Shiki> | null = null;

function getShiki(): Promise<Shiki> {
  // Dynamic-import the engine so Shiki's core stays out of the first-paint
  // chunk; it loads on the first code block that needs highlighting.
  shiki ??= import("shiki").then(async ({ bundledLanguages, createHighlighter }) => {
    const highlighter = await createHighlighter({
      themes: [LIGHT_THEME, DARK_THEME],
      langs: [],
    });
    return {
      highlighter,
      async load(lang) {
        if (highlighter.getLoadedLanguages().includes(lang)) return true;
        if (!Object.hasOwn(bundledLanguages, lang)) return false;
        try {
          await highlighter.loadLanguage(lang as BundledLanguage);
          return true;
        } catch {
          return false;
        }
      },
    };
  });
  return shiki;
}

function normalizeLang(lang: string): string {
  const l = lang.toLowerCase();
  return ALIASES[l] ?? l;
}

/** Return highlighted HTML for a code block, or null if the language is unknown. */
export async function highlightCode(
  code: string,
  rawLang: string,
): Promise<string | null> {
  const { highlighter, load } = await getShiki();
  const lang = normalizeLang(rawLang);
  if (!(await load(lang))) return null;
  // A Markdown grammar highlights the fenced code inside it only in languages
  // that are already loaded, so load the ones this block names.
  if (lang === "markdown" || lang === "md" || lang === "mdx") {
    const nested = new Set(
      Array.from(code.matchAll(FENCE), (m) => normalizeLang(m[1])),
    );
    await Promise.all(Array.from(nested, load));
  }

  return highlighter.codeToHtml(code, {
    lang,
    themes: { light: LIGHT_THEME, dark: DARK_THEME },
    defaultColor: false,
  });
}
