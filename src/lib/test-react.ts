/**
 * test-react.ts — the React mount every component suite needs.
 *
 * Kept apart from test-utils.ts, which the global setup file loads for every
 * test: only suites that render pay for react-dom.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/** A `<div>` in the document body with a React root on it. */
export function mountRoot(): { host: HTMLDivElement; root: Root } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  return { host, root: createRoot(host) };
}

/** Unmounts `root` and takes its `host` out of the document. */
export function unmountRoot(host: HTMLElement, root: Root): void {
  act(() => root.unmount());
  host.remove();
}
