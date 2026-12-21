/** Clamp `n` to the inclusive range [lo, hi]. */
export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** True for a non-null, non-array object (parsed JSON, persisted state). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The plural ending for a count: "" for 1, else "s" ("1 word", "2 words"). */
export function plural(n: number): string {
  return n === 1 ? "" : "s";
}

/** `n` with its noun: "1 node", "2 nodes". For nouns that take a plain "s". */
export function counted(n: number, one: string): string {
  return `${n} ${one}${plural(n)}`;
}
