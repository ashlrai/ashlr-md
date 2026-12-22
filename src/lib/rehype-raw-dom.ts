/**
 * rehype-raw-dom.ts — the read view's `raw`-node pass, on the platform's own
 * HTML parser instead of a bundled parse5 (about 150 kB of the entry chunk,
 * and the slowest plugin the pipeline ran over a document).
 *
 * remark-rehype emits each Markdown `html` node verbatim as a `raw` node, so
 * `a <em>b</em> c` arrives inside its paragraph as the siblings
 * [raw `<em>`, text `b`, raw `</em>`]: a raw node only means anything in the
 * context of the siblings around it, and a `<div>` block left open swallows
 * them. A raw node whose tags are all closed inside it — the common `<div>`
 * block — parses alone. Otherwise the parent's children list is serialized
 * from the first raw node on — a marker comment before each element and
 * each raw node, raw text verbatim — parsed once with `innerHTML` (the same
 * tree construction parse5 implements), and converted back with
 * `hast-util-from-dom`.
 *
 * A marker lets an element that survived the reparse keep its own node —
 * position, properties and plugin `data` — so `data-source-line` and
 * `data-task-line` keep their values. An element the parser builds from a
 * raw node claims the position of its own start tag inside that node, the
 * same answer parse5's location tracking gave (a raw block's second line
 * yields line 2, not the block's first). Markers are Private Use Area code
 * points no document produces, and are dropped as the restored children are
 * built.
 */

import type { Element, ElementContent, Root, RootContent } from "hast";
import { fromDom } from "hast-util-from-dom";
import { find, html } from "property-information";
import type { Point } from "unist";
import { walk } from "./walk";

// Marker comment bodies inside the serialized stream: `\uE000{nonce}:{n}`
// before an element, `\uE001{nonce}:{n}` before a raw node. `n` indexes
// `marked`, which every serialized element and raw node joins — at any
// depth, so nested originals are restored too. The nonce is fresh for every
// run of the plugin, so a comment the document itself contains can never
// name an entry of `marked`: raw HTML passes through the serializer
// verbatim, and a guessable marker would let a document pick which original
// element (with its position and properties) a parsed element becomes.
const ELEMENT_MARK = "\uE000";
const RAW_MARK = "\uE001";

interface Markers {
  element(n: number): string;
  raw(n: number): string;
  elementRe: RegExp;
  rawRe: RegExp;
  // A marker serialized inside a raw-text or RCDATA element (`<style>`,
  // `<script>`, `<textarea>`, `<title>`) is not parsed as a comment: it
  // comes back as literal character data in that element's text and must be
  // removed.
  leakedRe: RegExp;
}

function newMarkers(): Markers {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return {
    element: (n) => `${ELEMENT_MARK}${nonce}:${n}`,
    raw: (n) => `${RAW_MARK}${nonce}:${n}`,
    elementRe: new RegExp(`^${ELEMENT_MARK}${nonce}:(\\d+)$`),
    rawRe: new RegExp(`^${RAW_MARK}${nonce}:(\\d+)$`),
    leakedRe: new RegExp(`<!--[${ELEMENT_MARK}${RAW_MARK}]${nonce}:\\d+-->`, "g"),
  };
}

// Set for the duration of one synchronous plugin run, by `templateOf` when
// the run meets its first raw node.
let markers: Markers = newMarkers();
let restoredOriginals = new WeakSet<Element>();

/** One plugin run's parse template, created when a raw node needs it. */
interface Run {
  template?: HTMLTemplateElement;
}

/**
 * The run's template, created with fresh markers on first use. Most trees
 * (every block of a document without raw HTML) hold no raw node, and the
 * random nonce, its three patterns and the template used to cost more than
 * the whole walk over such a tree.
 */
function templateOf(run: Run): HTMLTemplateElement {
  if (!run.template) {
    markers = newMarkers();
    restoredOriginals = new WeakSet<Element>();
    run.template = document.createElement("template");
  }
  return run.template;
}

// Elements that take no closing tag (and never have children).
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

// Elements whose text is raw character data: `<` inside is literal.
const RAW_TEXT_ELEMENTS = new Set(["script", "style"]);

type Raw = Extract<RootContent, { type: "raw" }>;
type Marked = Element | Raw;

/** `text` as HTML character data (escapable raw text takes the same escapes). */
function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

/** `value` inside a double-quoted attribute. */
function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** `children` serialized, each element and raw node preceded by its marker. */
function serializeChildren(children: readonly RootContent[], marked: Marked[]): string {
  let out = "";
  for (const child of children) {
    if (child.type === "element") {
      out += `<!--${markers.element(marked.push(child) - 1)}-->`;
      out += serializeElement(child, marked);
    } else if (child.type === "raw") {
      out += `<!--${markers.raw(marked.push(child) - 1)}-->`;
      out += child.value;
    } else if (child.type === "text") {
      out += escapeText(child.value);
    } else if (child.type === "comment") {
      out += `<!--${child.value}-->`;
    }
    // Anything else (a doctype at root) has no Markdown source: dropped.
  }
  return out;
}

function serializeElement(node: Element, marked: Marked[]): string {
  let open = `<${node.tagName}`;
  for (const [name, value] of Object.entries(node.properties ?? {})) {
    if (value === false || value == null) continue;
    // The attribute's spelling does not survive the restore anyway — the
    // original node keeps its own properties — so a name is used verbatim.
    open +=
      value === true
        ? ` ${name}`
        : ` ${name}="${escapeAttribute(Array.isArray(value) ? value.join(" ") : String(value))}"`;
  }
  open += ">";
  if (VOID_ELEMENTS.has(node.tagName)) return open;
  const inner = RAW_TEXT_ELEMENTS.has(node.tagName)
    ? node.children
        .map((c) => (c.type === "text" ? c.value : serializeChildren([c], marked)))
        .join("")
    : serializeChildren(node.children, marked);
  return `${open}${inner}</${node.tagName}>`;
}

/**
 * The tags of an HTML fragment, in order: each with its byte offset and
 * whether it opens an element (`<x>`, not void and not `<x/>`) or closes one
 * (`</x>`). Comments, doctypes, processing instructions and the text of
 * `script`/`style`-like raw-text elements are skipped; attribute quotes keep
 * a stray `>` inside a value from ending the tag. This is a scanner, not a
 * parser — it only needs to answer "where did the k-th element's tag begin",
 * which is how parse5's location tracking derives positions, and "does the
 * fragment leave an element open", which is whether it could swallow a
 * sibling.
 */
function scanTags(
  html: string,
): { name: string; offset: number; kind: "open" | "close" | "void" }[] {
  const tags: { name: string; offset: number; kind: "open" | "close" | "void" }[] = [];
  const end = html.length;
  let i = 0;
  while (i < end) {
    if (html.charCodeAt(i) !== 60 /* < */) {
      i++;
      continue;
    }
    const next = html[i + 1];
    if (next === "!" || next === "?") {
      // Comment, doctype or processing instruction: skip to `>`.
      const close = html.indexOf(">", i);
      i = close === -1 ? end : close + 1;
      continue;
    }
    if (next === "/") {
      // End tag: `</name ...>`; an unterminated one ends the fragment.
      let j = i + 2;
      while (j < end && /[a-zA-Z0-9-]/.test(html[j])) j++;
      tags.push({ name: html.slice(i + 2, j).toLowerCase(), offset: i, kind: "close" });
      const close = html.indexOf(">", i);
      i = close === -1 ? end : close + 1;
      continue;
    }
    if (!next || !/[a-zA-Z]/.test(next)) {
      i++; // A literal `<` in text.
      continue;
    }
    const offset = i;
    let j = i + 1;
    while (j < end && /[a-zA-Z0-9-]/.test(html[j])) j++;
    const name = html.slice(i + 1, j).toLowerCase();
    // The rest of the tag: quotes keep a `>` inside a value inert.
    let quote = "";
    while (j < end) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j++;
    }
    // `<name/>` self-closes; `<name` unterminated ends the fragment.
    const selfClosing = j > offset && html[j - 1] === "/";
    j++; // Past `>`.
    if (VOID_ELEMENTS.has(name) || selfClosing) {
      // Still a tag position an element can claim — it just opens nothing.
      tags.push({ name, offset, kind: "void" });
    } else {
      tags.push({ name, offset, kind: "open" });
      if (
        name === "script" ||
        name === "style" ||
        name === "textarea" ||
        name === "title"
      ) {
        // Raw text: its `<`s are literal, so find the matching end tag. An
        // element without one swallows the rest of the fragment.
        const close = html.toLowerCase().indexOf(`</${name}`, j);
        if (close === -1) break;
        tags.push({ name, offset: close, kind: "close" });
        const gt = html.indexOf(">", close);
        i = gt === -1 ? end : gt + 1;
        continue;
      }
    }
    i = j;
  }
  return tags;
}

/**
 * Whether `value` is self-contained: every element it opens is closed within
 * the fragment, so parsing it alone gives the same tree as parsing it among
 * siblings. A stray end tag (`</p>` with nothing open) is ignored by the
 * parser either way, so it does not disqualify the fragment; a `<li>` left
 * open does, because it would adopt the siblings after it.
 */
function selfContained(value: string): boolean {
  const open: string[] = [];
  for (const tag of scanTags(value)) {
    if (tag.kind === "open") {
      open.push(tag.name);
    } else {
      const idx = open.lastIndexOf(tag.name);
      if (idx !== -1) open.length = idx;
    }
  }
  return open.length === 0;
}

/**
 * Position state for one raw node: its start tags and how far a consumer has
 * advanced, so each raw-born element gets the point its own tag starts at.
 */
interface RawScan {
  raw: Raw;
  tags: { name: string; offset: number }[];
  index: number;
  scanned: number;
  line: number;
  column: number;
}

function rawScan(raw: Raw): RawScan {
  const start = raw.position?.start;
  return {
    raw,
    tags: scanTags(raw.value).filter((tag) => tag.kind !== "close"),
    index: 0,
    scanned: 0,
    line: start?.line ?? 1,
    column: start?.column ?? 1,
  };
}

/**
 * The point `offset` characters into the raw node's value, in document
 * coordinates. Advances `scan` monotonically: elements claim tags in order.
 */
function pointAtOffset(scan: RawScan, offset: number): Point {
  const text = scan.raw.value;
  const base = scan.raw.position?.start;
  while (scan.scanned < offset) {
    if (text.charCodeAt(scan.scanned) === 10) {
      scan.line++;
      scan.column = 1;
    } else {
      scan.column++;
    }
    scan.scanned++;
  }
  return {
    line: scan.line,
    column: scan.column,
    offset: (base?.offset ?? 0) + offset,
  };
}

/** The scan for `marked[index]`, a raw node, created on first use. */
function scanFor(
  marked: Marked[],
  scans: Map<number, RawScan>,
  index: number,
): RawScan | undefined {
  const node = marked[index];
  if (node?.type !== "raw") return undefined;
  let scan = scans.get(index);
  if (!scan) {
    scan = rawScan(node);
    scans.set(index, scan);
  }
  return scan;
}

/**
 * The position of `tagName`'s start tag in this raw node, or the node's own
 * start when the tag is not found (the parser renaming or cloning an element
 * the scanner saw once, e.g. the adoption agency, is a rare edge).
 */
function claimPosition(scan: RawScan, tagName: string): Point | undefined {
  for (let i = scan.index; i < scan.tags.length; i++) {
    if (scan.tags[i].name === tagName) {
      const point = pointAtOffset(scan, scan.tags[i].offset);
      scan.index = i + 1;
      return point;
    }
  }
  return scan.raw.position?.start;
}

/**
 * Rebuild `parsed`'s children. Marker comments are consumed; marked elements
 * get their original node back (with the reparsed children inside, so raw
 * text that stitched into them is kept); elements the raw text produced are
 * given positions from `inherited` — the scan of the raw node they came
 * from — or from the raw marker in front of them. Runs recursively: markers
 * precede elements at every depth, and a raw-born element's children inherit
 * its scan. The output holds only element, text and comment nodes — parsing
 * produces nothing else.
 */
function restoreChildren(
  parsed: readonly RootContent[],
  marked: Marked[],
  scans: Map<number, RawScan>,
  inherited?: RawScan,
): ElementContent[] {
  const out: ElementContent[] = [];
  // The `marked` index an element marker named, waiting for its element.
  let pendingElement = -1;
  // The `marked` index a raw marker named; every element it made claims a
  // position from its scan until another marker supersedes it.
  let pendingRaw = -1;
  for (const node of parsed) {
    if (node.type === "comment") {
      const elementMark = markers.elementRe.exec(node.value);
      if (elementMark) {
        pendingElement = Number(elementMark[1]);
        pendingRaw = -1;
      } else {
        const rawMark = markers.rawRe.exec(node.value);
        if (rawMark) {
          pendingRaw = Number(rawMark[1]);
          pendingElement = -1;
        }
        // Any other comment is the document's own: dropped here as the
        // sanitizer (allowComments off) would drop it anyway.
      }
      continue;
    }
    if (node.type === "element") {
      const original = pendingElement >= 0 ? marked[pendingElement] : undefined;
      // Each original is restored at most once, so the result stays a tree:
      // reusing one (or an ancestor still being restored) would make a node
      // its own descendant and send every later walk into a cycle.
      const restored =
        original?.type === "element" &&
        original.tagName === node.tagName &&
        !restoredOriginals.has(original)
          ? original
          : node;
      if (restored !== node) restoredOriginals.add(restored);
      // A restored element's raw children carry their own markers; a raw-born
      // element's children are raw-born too and claim from the same scan.
      let nested: RawScan | undefined;
      if (restored === node) {
        const scan =
          (pendingRaw >= 0 ? scanFor(marked, scans, pendingRaw) : undefined) ??
          inherited;
        if (scan) {
          const point = claimPosition(scan, node.tagName);
          if (point) node.position = { start: point, end: point };
          nested = scan;
        }
      }
      restored.children = restoreChildren(node.children, marked, scans, nested);
      out.push(restored);
      pendingElement = -1;
      continue;
    }
    if (node.type === "text") {
      const value = node.value.replace(markers.leakedRe, "");
      if (value === "") continue;
      node.value = value;
      out.push(node);
      // Real character data between a marker and its element means the
      // parser moved the marker; whitespace between them is harmless.
      if (node.value.trim() !== "") pendingElement = -1;
    }
    // Anything else (a doctype) cannot come out of a fragment parse: dropped.
  }
  return out;
}

/**
 * Parse `value` (a self-contained raw node) alone and return the produced
 * children, each element given its start tag's position in `raw`.
 */
function parseAlone(raw: Raw, run: Run): ElementContent[] {
  const template = templateOf(run);
  template.innerHTML = raw.value;
  const parsed = fromDom(template.content);
  if (parsed.type !== "root") return [];
  // The synthetic marker seeds the scan raw-born elements claim positions
  // from — the same path a marker inside a reparse takes.
  const marked: Marked[] = [raw];
  const seeded: RootContent[] = [
    { type: "comment", value: markers.raw(0) },
    ...parsed.children,
  ];
  return restoreChildren(seeded, marked, new Map());
}

/**
 * Stitch `node`'s raw children into real elements, or recurse when it holds
 * none. Raw nodes that are each self-contained — a `<div>...</div>` block,
 * the common case — parse alone, one small fragment per node. Anything else
 * (a split inline tag, an unclosed block) reparses the children list from
 * the first raw node on: the parser only consumes forward, so children
 * before it cannot merge, and a reparse consumes every raw descendant in
 * one parse, so a stitched parent needs no further descent.
 */
function stitch(node: Root | Element, run: Run): void {
  let firstRaw = -1;
  let everyRawSelfContained = true;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (child.type === "raw") {
      if (firstRaw === -1) firstRaw = i;
      if (everyRawSelfContained && !selfContained(child.value)) {
        everyRawSelfContained = false;
      }
    }
  }
  if (firstRaw === -1) {
    for (const child of node.children) {
      if (child.type === "element") stitch(child, run);
    }
    return;
  }
  if (everyRawSelfContained) {
    const stitched: ElementContent[] = [];
    for (const child of node.children) {
      if (child.type === "raw") {
        stitched.push(...parseAlone(child, run));
      } else if (child.type !== "doctype") {
        // A doctype has no Markdown source: dropped, as in the reparse path.
        stitched.push(child);
      }
    }
    node.children = stitched;
    for (const child of node.children) {
      if (child.type === "element") stitch(child, run);
    }
    return;
  }
  const marked: Marked[] = [];
  // Markers first: the serializer writes them.
  const template = templateOf(run);
  template.innerHTML = serializeChildren(node.children.slice(firstRaw), marked);
  const parsed = fromDom(template.content);
  if (parsed.type === "root") {
    node.children = [
      ...(node.children.slice(0, firstRaw) as ElementContent[]),
      ...restoreChildren(parsed.children, marked, new Map()),
    ];
  }
  // Children before the first raw cannot merge into it, but they may hold
  // raw descendants of their own (a `<div>` inside a blockquote).
  for (let i = 0; i < firstRaw; i++) {
    const child = node.children[i];
    if (child.type === "element") stitch(child, run);
  }
}

/** Rehype plugin: parse `raw` nodes into elements with the platform parser. */
export function rehypeRawDom() {
  return (tree: Root) => {
    if (typeof document === "undefined") return;
    stitch(tree, {});
    // rehype-raw round-tripped the whole tree through parse5, which returned
    // every `attr={true}` as `attr=""` unless the attribute is a known HTML
    // boolean (`checked` and friends come back as `true`). Reparsed nodes
    // get that for free; normalize the rest here so the shape stays the same.
    walk(tree, "element", (node: Element) => {
      for (const key in node.properties) {
        if (node.properties[key] === true && !find(html, key).boolean) {
          node.properties[key] = "";
        }
      }
    });
  };
}
