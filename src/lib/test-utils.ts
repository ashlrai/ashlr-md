/**
 * test-utils.ts — reusable mock factories for the vitest harness.
 *
 * Exported factories let individual test files create isolated mock instances
 * of browser storage APIs without duplicating boilerplate.
 *
 * Usage:
 *   import { createMockLocalStorage } from "../lib/test-utils";
 *
 *   const ls = createMockLocalStorage();
 *   Object.defineProperty(globalThis, "localStorage", { value: ls, ... });
 */

// ---------------------------------------------------------------------------
// createMockLocalStorage / createMockSessionStorage
// ---------------------------------------------------------------------------

/**
 * Creates a Map-backed Storage object that fully satisfies the Storage
 * interface.  The internal Map is exposed as `_store` so tests can inspect
 * or clear it directly without going through the Web API surface.
 */
export function createMockLocalStorage(): Storage & { _store: Map<string, string> } {
  const _store = new Map<string, string>();

  const mock: Storage & { _store: Map<string, string> } = {
    _store,
    get length() {
      return _store.size;
    },
    key(index: number): string | null {
      const keys = Array.from(_store.keys());
      return index >= 0 && index < keys.length ? (keys[index] ?? null) : null;
    },
    getItem(key: string): string | null {
      return _store.has(key) ? (_store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      _store.set(key, String(value));
    },
    removeItem(key: string): void {
      _store.delete(key);
    },
    clear(): void {
      _store.clear();
    },
  };

  return mock;
}

// Alias — sessionStorage has the same interface.
export const createMockSessionStorage = createMockLocalStorage;

// ---------------------------------------------------------------------------
// pollUntil
// ---------------------------------------------------------------------------

/**
 * Runs `step` until `done()` is true or `timeoutMs` of wall time has passed.
 * Use it instead of a fixed iteration count: "40 tries of 25 ms" is a one
 * second deadline in practice, and it expires when a loaded CI host starves
 * the editor mount. The deadline is generous because a passing run never
 * waits for it; callers assert on the outcome afterwards.
 */
export async function pollUntil(
  done: () => boolean,
  step: () => Promise<void>,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done() && Date.now() < deadline) await step();
}

// ---------------------------------------------------------------------------
// cpuMs
// ---------------------------------------------------------------------------

/**
 * Runs `fn` and returns the process CPU time it used in milliseconds.
 * Complexity guards ("this must not go quadratic") use this instead of
 * `performance.now()`: wall time includes time spent descheduled on a busy
 * host, CPU time does not, so the budget measures the algorithm only.
 */
export function cpuMs(fn: () => void): number {
  const before = process.cpuUsage();
  fn();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000;
}

// ---------------------------------------------------------------------------
// makeSSEStream / makeErrorResponse
// ---------------------------------------------------------------------------

/** A chat-completions SSE response that streams `deltas`, then `[DONE]`. */
export function makeSSEStream(deltas: string[], status = 200): Response {
  const lines = deltas
    .map((d) => `data: ${JSON.stringify({ choices: [{ delta: { content: d } }] })}\n\n`)
    .concat(["data: [DONE]\n\n"]);

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });

  return new Response(body, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/** A plain (non-streaming) error response with `status`. */
export function makeErrorResponse(status: number): Response {
  return new Response(JSON.stringify({ error: "fail" }), { status });
}
