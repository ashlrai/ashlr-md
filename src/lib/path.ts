/**
 * The last path component, handling both "/" and "\\" separators.
 * When `trimTrailing` is true, trailing separators are ignored first.
 */
export function baseName(path: string, trimTrailing = false): string {
  const source = trimTrailing ? path.replace(/[/\\]+$/, "") : path;
  return source.split(/[\\/]/).pop() || source;
}

/**
 * The folder that holds `path`, or `null` when `path` has no separator. A
 * path with a backslash anywhere is read as a Windows path. A root-level
 * file ("/note.md") lives in the root, not nowhere.
 */
export function dirName(path: string): string | null {
  const sep = path.includes("\\") ? "\\" : "/";
  const i = path.lastIndexOf(sep);
  if (i < 0) return null;
  return i === 0 ? sep : path.slice(0, i);
}

/**
 * A Windows canonical path as other paths spell it: `canonicalize` adds a
 * verbatim prefix (`\\?\` before a drive, `\\?\UNC\` before a share), which
 * other paths do not carry. Other paths are returned unchanged.
 */
export function withoutVerbatimPrefix(path: string): string {
  if (path.startsWith("\\\\?\\UNC\\")) return `\\\\${path.slice(8)}`;
  if (path.startsWith("\\\\?\\")) return path.slice(4);
  return path;
}

/** The extensions Ashlr MD opens as Markdown (mirrors `MD_EXTENSIONS` in src-tauri). */
export const MARKDOWN_EXTENSIONS = ["md", "markdown", "mdown", "mkd", "mdx"] as const;

/** Matches a file name or path that ends in a Markdown extension. */
export const MARKDOWN_EXT = new RegExp(`\\.(${MARKDOWN_EXTENSIONS.join("|")})$`, "i");
