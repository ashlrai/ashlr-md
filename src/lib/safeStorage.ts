/** `localStorage`, or `null` when the browser withholds it (disabled storage, a sandboxed frame). */
export function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
