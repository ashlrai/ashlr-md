/**
 * KaTeX, loaded the first time a document holds math.
 *
 * KaTeX is the largest module the read view uses (about 270 KB minified,
 * roughly 9 ms to evaluate) and most documents hold no math, so it stays out
 * of the startup chunk. The render pipeline and the Outline both run
 * synchronously: they call {@link mathRuntime}, and when it is not there yet
 * they call {@link loadMath}, show the TeX source, and run again once
 * {@link useMathReady} flips.
 */
import { useSyncExternalStore } from "react";

export interface MathRuntime {
  katex: typeof import("katex").default;
  rehypeKatex: typeof import("rehype-katex").default;
}

let runtime: MathRuntime | undefined;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

/** KaTeX and its rehype plugin, or undefined until {@link loadMath} resolves. */
export function mathRuntime(): MathRuntime | undefined {
  return runtime;
}

/** Load KaTeX, its rehype plugin and its stylesheet once. Safe to call on every render. */
export function loadMath(): Promise<void> {
  loading ??= Promise.all([
    import("katex"),
    import("rehype-katex"),
    import("katex/dist/katex.min.css"),
  ]).then(
    ([katex, rehypeKatex]) => {
      runtime = { katex: katex.default, rehypeKatex: rehypeKatex.default };
      for (const listener of [...listeners]) listener();
    },
    (error) => {
      // Math stays as TeX source; the next document that needs it retries.
      loading = undefined;
      console.error("KaTeX failed to load", error);
    },
  );
  return loading;
}

/**
 * Resolves once a load already asked for has finished and the page has
 * rendered with it, so an export right after opening a document does not
 * capture TeX source. Resolves at once when no document has held math.
 */
export async function mathSettled(): Promise<void> {
  if (!loading || runtime) return;
  await loading;
  // The listeners re-render synchronously; yield so that commit lands first.
  await new Promise((done) => setTimeout(done, 0));
}

/** True once KaTeX is loaded; a component that reads it re-renders when it is. */
export function useMathReady(): boolean {
  const ready = () => runtime !== undefined;
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready,
    ready,
  );
}
