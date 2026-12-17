/**
 * useDismissOnEscape — close a dialog, panel or sheet on Escape.
 *
 * Listens on `window` in the capture phase so the key beats inner key
 * handlers, stops it from reaching anything underneath, and ignores an
 * Escape that ends an IME composition (`isDismissEscape` — the Escape that
 * commits composed text must not also close the overlay).
 *
 * `useFocusTrap` deliberately leaves Esc to the component; this hook is the
 * one shared implementation of that for the overlays that want it.
 */

import { useEffect } from "react";
import { isDismissEscape } from "./keymap";

export function useDismissOnEscape(close: () => void): void {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isDismissEscape(e)) {
        e.stopPropagation();
        close();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close]);
}
