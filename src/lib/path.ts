/**
 * The last path component, handling both "/" and "\\" separators.
 * When `trimTrailing` is true, trailing separators are ignored first.
 */
export function baseName(path: string, trimTrailing = false): string {
  const source = trimTrailing ? path.replace(/[/\\]+$/, "") : path;
  return source.split(/[\\/]/).pop() || source;
}

/**
 * The extension (lowercase, no dot) of the last path component, or "" when it
 * has none: no dot at all, a leading dot (`.env` is a name, not an extension),
 * or a trailing dot (`name.`).
 */
export function extName(path: string): string {
  const last = baseName(path);
  const dot = last.lastIndexOf(".");
  if (dot <= 0) return "";
  return last.slice(dot + 1).toLowerCase();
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
