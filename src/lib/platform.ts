/**
 * platform.ts — which operating system the webview runs on.
 *
 * The one place that reads `navigator` for it. The AI setup hints, the
 * plain-words file errors and the shortcut engine each sniffed
 * `navigator.platform || navigator.userAgent` with their own copy.
 */

export type Platform = "windows" | "mac" | "other";

/** What the webview says it runs on; "" without a `navigator` (tests, SSR). */
function platformText(): string {
  if (typeof navigator === "undefined") return "";
  return navigator.platform || navigator.userAgent || "";
}

/** The desktop platform, read at call time. */
export function hostPlatform(): Platform {
  const p = platformText();
  return /Win/.test(p) ? "windows" : /Mac/.test(p) ? "mac" : "other";
}

/** Whether the app runs on macOS, read at call time. */
export function isMacPlatform(): boolean {
  return /Mac/.test(platformText());
}

/** Whether ⌘ is the command modifier: macOS, or an iOS or iPadOS keyboard. */
export function isApplePlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platformText());
}
