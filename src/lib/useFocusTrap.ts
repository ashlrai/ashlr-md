/**
 * useFocusTrap — accessibility helper for modal dialogs/overlays.
 *
 * Given a ref to the overlay container, this hook:
 *   1. Remembers the element that had focus when the overlay opened.
 *   2. Moves focus to the first focusable element inside (or the container
 *      itself if it's programmatically focusable, e.g. `tabIndex={-1}`).
 *   3. Traps Tab / Shift+Tab so focus cycles within the overlay instead of
 *      escaping to the page behind it.
 *   4. Restores focus to the original trigger element on unmount/close.
 *
 * It intentionally does NOT handle Escape-to-close — components own their own
 * close semantics (some stop propagation, some don't), so Esc stays local.
 *
 * Mirrors the focus-management pattern already used in SettingsPanel/
 * ExportDialog/CommandPalette, consolidated so every modal gets full Tab
 * cycling + focus restore without duplicating the logic.
 */

import { type RefObject, useEffect } from "react";

/** CSS selector for elements that can receive keyboard focus. */
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not(:disabled)",
  "textarea:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    // Skip elements hidden from layout (display:none / visibility:hidden give
    // a zero-size client rect).
    (el) => el.offsetWidth > 0 || el.offsetHeight > 0 || el === document.activeElement,
  );
}

/**
 * Open traps, innermost last. Only the innermost one handles Tab, so a dialog
 * opened over another (an action run from the command palette) keeps focus.
 */
const openTraps: HTMLElement[] = [];

export function useFocusTrap(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const container = ref.current;
    if (!container) return;

    // Remember what to restore focus to when we close.
    const previouslyFocused = document.activeElement as HTMLElement | null;

    // Move focus inside the overlay.
    (getFocusable(container)[0] ?? container).focus();

    // Listen on the document, not the container: once focus has fallen to
    // the page (a click on a blank part of the dialog drops it on <body>),
    // a Tab is not dispatched to the container at all, and used to walk
    // straight into the app behind the modal.
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Tab" || e.defaultPrevented || !container) return;
      if (openTraps[openTraps.length - 1] !== container) return;
      const focusables = getFocusable(container);
      if (focusables.length === 0) {
        // Nothing focusable inside — keep focus pinned to the container.
        e.preventDefault();
        container.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const activeEl = document.activeElement;
      // Focus on the container itself, or outside it, is not on any control:
      // the next Tab goes to the first, a Shift+Tab to the last.
      const between = activeEl === container || !container.contains(activeEl);

      if (e.shiftKey) {
        if (activeEl === first || between) {
          e.preventDefault();
          last.focus();
        }
      } else if (activeEl === last || between) {
        e.preventDefault();
        first.focus();
      }
    }

    openTraps.push(container);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      openTraps.splice(openTraps.lastIndexOf(container), 1);
      // Restore focus to the trigger if it's still in the document and focusable.
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus?.();
      }
    };
  }, [ref]);
}
