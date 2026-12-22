import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { MARKDOWN_EXTENSIONS } from "../src/lib/path";

// "Markdown file" is spelled out in a dozen places that cannot import one
// another: the Rust binaries, the Swift default-handler helper, the file
// associations the installers register and each editor companion. A file
// type missing from one of them is a document that opens from the terminal
// but not from Finder, or the reverse. `src/lib/path.ts` is the list; each
// copy below must name exactly its extensions, in its own spelling.

const read = (rel: string) => readFileSync(resolve(__dirname, "..", rel), "utf8");
const expected = [...MARKDOWN_EXTENSIONS];

/** The extensions a copy lists: `pattern` captures them, `split` separates. */
const copies: Array<{ file: string; pattern: RegExp; split: RegExp }> = [
  {
    file: "src-tauri/src/markdown_ext.rs",
    pattern: /MD_EXTENSIONS: &\[&str\] = &\[([^\]]*)\]/,
    split: /[",\s]+/,
  },
  {
    file: "src-tauri/bins/mdopener-setdefault/Sources/mdopener-setdefault/main.swift",
    pattern: /let mdExtensions = \[([^\]]*)\]/,
    split: /[",\s]+/,
  },
  {
    file: "src-tauri/tauri.conf.json",
    pattern: /"ext": \[([^\]]*)\]/,
    split: /[",\s]+/,
  },
  {
    file: "packaging/winget/ashlrai.AshlrMD.installer.yaml",
    pattern: /FileExtensions:\n((?:\s+- \w+\n)+)/,
    split: /[-\s]+/,
  },
  {
    file: "integrations/obsidian/links.ts",
    pattern: /MARKDOWN_EXTENSIONS = new Set\(\[([^\]]*)\]/,
    split: /[",\s]+/,
  },
  {
    file: "integrations/vscode/src/links.ts",
    pattern: /MARKDOWN_EXTENSIONS = \[([^\]]*)\]/,
    split: /[",.\s]+/,
  },
  {
    file: "integrations/raycast/src/spotlight.ts",
    pattern: /const query = \[([^\]]*)\]/,
    split: /[",\s]+/,
  },
  {
    file: "integrations/raycast/src/deeplink.ts",
    pattern: /\\\.\(([^)]*)\)\$/,
    split: /\|/,
  },
  {
    file: "integrations/vscode/package.json",
    pattern: /resourceExtname =~ \/\^\\\\\.\(([^)]*)\)\$\//,
    split: /\|/,
  },
  {
    file: "scripts/check-doc-links.mjs",
    pattern: /MARKDOWN = \/\\\.\(([^)]*)\)\$\/i/,
    split: /\|/,
  },
];

it.each(copies)("$file names the same Markdown extensions as the app", ({ file, pattern, split }) => {
  const match = pattern.exec(read(file));
  expect(match, `${file}: no extension list found`).not.toBeNull();
  const listed = (match as RegExpExecArray)[1].split(split).filter(Boolean);
  expect(listed).toEqual(expected);
});

it("the prose lists of extensions in user-facing messages match too", () => {
  const prose = expected.map((e) => `.${e}`);
  const withCommas = `${prose.slice(0, -1).join(", ")}, ${prose.at(-1)}`;
  const withOr = `${prose.slice(0, -1).join(", ")} or ${prose.at(-1)}`;
  for (const [file, text] of [
    ["src-tauri/bins/mdopen/src/main.rs", withCommas],
    ["src-tauri/bins/mdopener-mcp/src/lib.rs", withCommas],
    ["src-tauri/src/deep_link.rs", withOr],
    ["integrations/obsidian/main.ts", withCommas],
    ["integrations/vscode/src/links.ts", withCommas],
  ] as const) {
    // A message may wrap a line inside the list; join the pieces first.
    const flat = read(file).replace(/"\s*\+?\s*\n\s*"/g, "").replace(/\\\n\s*/g, "");
    expect(flat, file).toContain(text);
  }
});
