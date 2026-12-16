/** Small shared helpers. One implementation each; import from here. */

/** The last path component ("/" or "\" separated); the whole path when that is empty. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Clamp `v` to [lo, hi]. */
export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Escape text for literal use inside a RegExp. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
