/**
 * docLinks.ts — what a link or an image in the read view points at, and
 * following it.
 *
 * Every link the read view renders is an `<a target="_blank">`. The opener
 * plugin's click handler takes `http:`, `https:`, `mailto:` and `tel:` ones
 * to the system browser or mail app; anything else did nothing (a `#heading`
 * link, a link to `other.md`) or, on Windows, where the app's origin is
 * `http://tauri.localhost`, opened a relative link in the browser at that
 * origin. A Markdown image with a relative path (`![](assets/x.png)`, what a
 * pasted image inserts) was loaded from the app's origin and never shown.
 *
 * Links to local files open only Markdown documents, through no hidden
 * folder or file the link itself names (`../.ssh/x.md`): a link's text can
 * say anything, and a document opened in a tab is what agents read. A path
 * with a Markdown extension is the file it names, relative to the document;
 * a bare name with no extension (`[x](Note)`, `[x](notes/Plan)`) is a note
 * found as a wikilink is ({@link resolveLinkTarget}: this folder first,
 * then the vault). A click and the hover preview resolve a link by this one
 * rule, so the preview shows the file a click opens.
 */

import GithubSlugger from "github-slugger";
import { readErrorReason } from "./errorText";
import { smoothScrollBehavior } from "./motion";
import { baseName, MARKDOWN_EXT, MARKDOWN_EXTENSIONS } from "./path";
import { resolveWikilink } from "./wikilink";

/** Extensions `read_image_data_url` reads. */
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|bmp|avif)$/i;
/** Schemes the opener plugin hands to the system (see the module doc). */
const EXTERNAL = /^(https?|mailto|tel):/i;
/** A URL scheme (two characters at least, so `C:\x` is a path). */
const SCHEME = /^[a-z][a-z0-9+.-]+:/i;

export type LinkTarget =
  /** Left to the opener plugin (the system browser or mail app). */
  | { kind: "external" }
  /** A heading or footnote of this document, by its id. */
  | { kind: "anchor"; id: string }
  /** A Markdown document to open, and the heading to scroll to. */
  | { kind: "document"; path: string; fragment: string | null }
  /**
   * A note named with no extension, to look up as a wikilink is
   * ({@link resolveLinkTarget} turns it into a document or blocked).
   */
  | { kind: "note"; name: string; fragment: string | null }
  /** Not followed, and why. */
  | { kind: "blocked"; reason: string };

/** `s` percent-decoded, or as written when it is not valid encoding. */
function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * The absolute path `rel` (a link destination, `/`-separated, decoded)
 * names from the document at `docPath`, `.` and `..` resolved; `null` when
 * there is no document to resolve it from. A `..` never climbs past the
 * root, and a `/rooted` one stays on a Windows document's drive or share.
 */
export function resolveFromDocument(
  docPath: string | null,
  rel: string,
): string | null {
  const windows = docPath != null && /^[a-z]:\\|^\\\\/i.test(docPath);
  const sep = windows ? "\\" : "/";
  const drive = /^[a-z]:[\\/]/i.test(rel);
  const rooted = rel.startsWith("/");
  if (!drive && !rooted && !docPath) return null;
  const docParts = (docPath ?? "").split(/[\\/]/);
  // The root is never popped: "" before a leading `/`, a drive, or a UNC
  // share with the extra device/UNC components of a DOS device path (both
  // ? and . prefixes).
  const rootLength = drive
    ? 1
    : /^\\\\[?.]\\UNC[\\/][^\\/]+[\\/][^\\/]+[\\/]/i.test(docPath ?? "")
      ? 6
      : /^\\\\[^\\/]+[\\/][^\\/]+[\\/]/.test(docPath ?? "")
        ? 4
        : 1;
  // `/x.md` from a Windows document is on that document's drive or share:
  // it resolved to `\x.md`, which Windows reads on the app's own drive.
  const out = drive
    ? [rel.slice(0, 2)]
    : rooted
      ? windows
        ? docParts.slice(0, rootLength)
        : [""]
      : docParts.slice(0, -1);
  const rest = drive ? rel.slice(2) : rel;
  for (const seg of rest.split(/[\\/]/)) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length > rootLength) out.pop();
      continue;
    }
    out.push(seg);
  }
  if (out.length === 1) return `${out[0]}${sep}`;
  return out.join(sep);
}

/** Whether a link destination names a hidden folder or file (`.ssh/x`). */
function namesHidden(rel: string): boolean {
  return rel.split(/[\\/]/).some((s) => s.startsWith(".") && s !== "." && s !== "..");
}

/** `href` split at its first `#` (and with any `?query` off the path). */
function splitHref(href: string): { path: string; fragment: string | null } {
  const hash = href.indexOf("#");
  const beforeHash = hash < 0 ? href : href.slice(0, hash);
  const fragment = hash < 0 ? null : decode(href.slice(hash + 1));
  const query = beforeHash.indexOf("?");
  return { path: query < 0 ? beforeHash : beforeHash.slice(0, query), fragment };
}

/** What a click on a read-view link to `href` should do. */
export function linkTarget(
  href: string | undefined,
  docPath: string | null,
): LinkTarget {
  const h = (href ?? "").trim();
  if (h === "") return { kind: "blocked", reason: "The link has no destination." };
  if (h.startsWith("#")) return { kind: "anchor", id: decode(h.slice(1)) };
  if (EXTERNAL.test(h)) return { kind: "external" };
  if (SCHEME.test(h) || h.startsWith("//")) {
    // `//host/x.md` has no scheme to name: it printed the whole address.
    const scheme = h.startsWith("//") ? "//" : h.split(":")[0];
    return { kind: "blocked", reason: `Ashlr MD does not open ${scheme} links.` };
  }
  const { path, fragment } = splitHref(h);
  const rel = decode(path);
  if (rel === "") return { kind: "anchor", id: fragment ?? "" };
  const bare = isBareName(rel);
  if (!MARKDOWN_EXT.test(rel) && !bare) {
    return { kind: "blocked", reason: "Only Markdown documents open from links." };
  }
  if (namesHidden(rel)) {
    return {
      kind: "blocked",
      reason: "Links into hidden folders or files are not opened.",
    };
  }
  if (bare) {
    if (!docPath)
      return { kind: "blocked", reason: "Save the document to follow its links." };
    return { kind: "note", name: rel, fragment };
  }
  const abs = resolveFromDocument(docPath, rel);
  if (!abs)
    return { kind: "blocked", reason: "Save the document to follow its links." };
  return { kind: "document", path: abs, fragment };
}

/**
 * Extensions that make a link's last segment a file name rather than a
 * note's: the kinds a wikilink resolves to (`resolve_wikilinks`'s
 * MD_EXTENSIONS, LINKABLE_EXTENSIONS and TEXT_EXTENSIONS in
 * src-tauri/src/document.rs).
 */
const FILE_EXT = new Set([
  ...MARKDOWN_EXTENSIONS,
  ...["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "avif", "canvas", "pdf"],
  ...["txt", "text", "csv", "tsv"],
]);

/**
 * Whether a link path names a note with no extension (`Note`,
 * `notes/Plan`): its last segment has no `.` past its first character, or
 * what follows its last `.` is no extension a link resolves to, as a
 * note's name may hold a dot (`v1.2 plan`, `2024.01.05`), the rule
 * wikilinks follow. Any dot used to make it a file name, so
 * `[x](v1.2%20plan)` was refused. A path ending in a separator names a
 * folder, not a note.
 */
function isBareName(rel: string): boolean {
  const last = rel.split(/[\\/]/).pop() ?? "";
  if (last === "") return false;
  const dot = last.lastIndexOf(".");
  return dot <= 0 || !FILE_EXT.has(last.slice(dot + 1).toLowerCase());
}

/**
 * {@link linkTarget}, with a bare note name looked up as a wikilink is
 * (`resolve_wikilinks`: this folder, the vault root, then by name anywhere
 * in the vault, inside the vault only). Both a click and the hover preview
 * resolve links here, so they name the same file. A bare `[x](Note)` used
 * to be refused with a toast while its preview showed the note.
 */
export async function resolveLinkTarget(
  href: string | undefined,
  docPath: string | null,
): Promise<LinkTarget> {
  const target = linkTarget(href, docPath);
  if (target.kind !== "note") return target;
  const path = await resolveWikilink(target.name, docPath);
  if (!path) {
    return { kind: "blocked", reason: `No note named “${target.name}” was found.` };
  }
  return { kind: "document", path, fragment: target.fragment };
}

/**
 * What a toast says when the file a link names cannot be opened (it is not
 * there, say). The document holding the link stays in view.
 */
export function linkOpenError(path: string, error: string): string {
  const name = baseName(path);
  return `Could not open the link to ${name}: ${readErrorReason(path, error)}`;
}

type ImageSource =
  /** Shown as written (a web image). */
  | { kind: "remote"; src: string }
  /** A local image, read through Rust (`read_image_data_url`). */
  | { kind: "local"; path: string }
  /** Not shown, and why. */
  | { kind: "blocked"; reason: string };

/** Where the read view takes an image whose `src` is as written. */
export function imageSource(
  src: string | undefined,
  docPath: string | null,
): ImageSource {
  const s = (src ?? "").trim();
  if (s === "") return { kind: "blocked", reason: "The image has no source." };
  if (/^https?:/i.test(s)) return { kind: "remote", src: s };
  if (SCHEME.test(s) || s.startsWith("//")) {
    return {
      kind: "blocked",
      reason: "The image's address is not a file or a web URL.",
    };
  }
  const rel = decode(splitHref(s).path);
  if (!IMAGE_EXT.test(rel))
    return { kind: "blocked", reason: "Not an image type Ashlr MD shows." };
  if (namesHidden(rel)) {
    return { kind: "blocked", reason: "Images in hidden folders are not shown." };
  }
  const abs = resolveFromDocument(docPath, rel);
  if (!abs) return { kind: "blocked", reason: "Save the document to show its images." };
  return { kind: "local", path: abs };
}

/**
 * The URL an editor `<img>` shows for an image whose `src` is as written,
 * by the read view's rule ({@link imageSource}, MarkdownImage): a web image
 * as written, a local one read through Rust (`read_image_data_url`) as a
 * `data:` URL, and nothing (an empty string) for one that is refused or
 * missing. A `data:` or `blob:` image the editor holds already is kept. The
 * editor used the path as the src, which loads from the app's own origin,
 * so a relative image never showed while editing.
 */
export async function editorImageUrl(
  src: string,
  docPath: string | null,
  read: (path: string) => Promise<string>,
  remoteAllowed = true,
): Promise<string> {
  if (/^(data:image\/|blob:)/i.test(src.trim())) return src;
  const source = imageSource(src, docPath);
  // A web image is not fetched while remote images are blocked
  // (remoteImagesStore.ts).
  if (source.kind === "remote") return remoteAllowed ? source.src : "";
  if (source.kind === "blocked") return "";
  try {
    return await read(source.path);
  } catch {
    return "";
  }
}

/**
 * The element of the rendered document a `#fragment` names: its id as
 * written, as rehype-sanitize prefixes ids written in raw HTML or footnotes
 * (`user-content-`), or the slug a heading with that text gets
 * (`#My Heading` finds `my-heading`).
 *
 * An embedded note (`![[other]]`) is rendered with its own heading ids, so
 * a heading it shares with the document has its id twice. The one at
 * `root`'s own level (not inside a further embed) is taken: the first in
 * the page was, so a `#setup` link or the outline's "Setup" went to the
 * embed's heading when the embed came first.
 */
export function anchorElement(
  id: string,
  root: ParentNode = document,
): HTMLElement | null {
  if (id === "") return null;
  const level = root instanceof Element ? root.closest(".wikiembed") : null;
  const byId = (x: string) => {
    const all = Array.from(
      root.querySelectorAll<HTMLElement>(`[id="${CSS.escape(x)}"]`),
    );
    return all.find((el) => el.closest(".wikiembed") === level) ?? all[0] ?? null;
  };
  return (
    byId(id) ?? byId(`user-content-${id}`) ?? byId(new GithubSlugger().slug(id)) ?? null
  );
}

/**
 * The place a wikilink's `#fragment` names, as {@link scrollToFragment}
 * finds it: percent-decoded (`#My%20Heading`), and for a heading path
 * (`[[note#Parent#Child]]`, as Obsidian writes a subheading) its last
 * heading. A block reference (`^id`) is kept as it is. It was passed as
 * written, so the path's slug matched no heading.
 */
export function wikilinkFragment(fragment: string | null): string | null {
  if (fragment == null) return null;
  const decoded = decode(fragment).trim();
  if (decoded.startsWith("^")) return decoded;
  const last = decoded
    .split("#")
    .filter((s) => s.trim() !== "")
    .pop();
  return last?.trim() || null;
}

/**
 * Scroll to the heading or block `fragment` names once it is rendered (a
 * document opened from a link renders after the open resolves). Returns a
 * function that stops waiting. A block reference (`^id`) finds the block
 * remark-block-ids anchored; it used to be skipped, as blocks had no anchor.
 */
export function scrollToFragment(fragment: string): () => void {
  if (fragment === "") return () => {};
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    // The retry can outlive its caller's cleanup (and the DOM itself under
    // test teardown); bail instead of dereferencing a gone document.
    if (typeof document === "undefined") return;
    const el = anchorElement(fragment);
    if (el) {
      el.scrollIntoView({ behavior: smoothScrollBehavior(), block: "start" });
      return;
    }
    if (tries++ < 12) timer = setTimeout(tick, 60);
  };
  tick();
  return () => {
    if (timer !== null) clearTimeout(timer);
  };
}
