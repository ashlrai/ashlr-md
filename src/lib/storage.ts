/**
 * Web-storage helpers that never throw: `localStorage`/`sessionStorage` can be
 * absent (tests, SSR) or throw on access (privacy mode), and every read/write
 * can throw a quota or security error.
 */

/** `localStorage` when it exists and can be reached, else null. */
export function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** `sessionStorage` when it exists and can be reached, else null. */
export function safeSessionStorage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * The JSON parsed from `key` in `storage` (localStorage by default), or null
 * when the key is absent, storage is unreachable, or the text is not JSON.
 */
export function readJson(
  key: string,
  storage: Storage | null = safeLocalStorage(),
): unknown {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/**
 * JSON-stringify `value` into `key` (localStorage by default); false when
 * storage is unreachable or the write fails (quota, security).
 */
export function writeJson(
  key: string,
  value: unknown,
  storage: Storage | null = safeLocalStorage(),
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
