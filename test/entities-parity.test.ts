import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { characterEntities } from "character-entities";
import { expect, it } from "vitest";

// `mdopener-mcp` decodes `&name;` in exported text from a generated table
// (`entities.rs`). The page decodes the same references with micromark, which
// reads `character-entities`. The table is the only copy of that list no
// package update reaches, so this pins it to the package: a missing, extra or
// different entry makes the exported text disagree with what the page shows.

const source = readFileSync(
  resolve(
    __dirname,
    "../src-tauri/bins/mdopener-mcp/src/entities.rs",
  ),
  "utf8",
);

/** The string constant `name`: its `concat!` of literals, escapes resolved. */
function constant(name: string): string {
  const match = new RegExp(`const ${name}: &str = concat!\\(([\\s\\S]*?)\\n\\);`).exec(source);
  if (!match) throw new Error(`entities.rs has no const ${name}`);
  return [...match[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)]
    .map(([, lit]) =>
      lit.replace(/\\(?:u\{([0-9a-f]+)\}|(.))/g, (_, hex?: string, char?: string) =>
        hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : (char as string),
      ),
    )
    .join("");
}

/** The table as `[name, text]` pairs, sliced the way `entry()` does (bytes). */
function table(): Array<[string, string]> {
  const names = Buffer.from(constant("NAMES"));
  const texts = Buffer.from(constant("TEXTS"));
  const ends = /const ENDS: &\[\(u16, u16\)\] = &\[([\s\S]*?)\n\];/.exec(source);
  if (!ends) throw new Error("entities.rs has no const ENDS");
  let [nameStart, textStart] = [0, 0];
  return [...ends[1].matchAll(/\((\d+), (\d+)\)/g)].map(([, n, t]) => {
    const [nameEnd, textEnd] = [Number(n), Number(t)];
    const entry: [string, string] = [
      names.subarray(nameStart, nameEnd).toString(),
      texts.subarray(textStart, textEnd).toString(),
    ];
    [nameStart, textStart] = [nameEnd, textEnd];
    return entry;
  });
}

it("decodes every named reference as micromark's character-entities does, and no other", () => {
  const rows = table();
  expect(rows.length).toBe(Object.keys(characterEntities).length);
  expect(Object.fromEntries(rows)).toEqual(characterEntities);
});
