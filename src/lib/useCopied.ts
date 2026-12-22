/**
 * useCopied — the one copy-to-clipboard-and-say-so behavior behind every Copy
 * button: write the text, raise a `copied` flag for a moment, and when the
 * clipboard refuses, leave the flag down and say why in a toast.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "../store/toastStore";
import { clipboardError } from "./errorText";

/** How long a button says "Copied" unless the caller asks for longer. */
const COPIED_MS = 1400;

export function useCopied(
  ms: number = COPIED_MS,
): [copied: boolean, copy: (text: string) => Promise<void>] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        // A second copy restarts the moment instead of being cut short by
        // the first one's timer.
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), ms);
      } catch (e) {
        // A refused copy used to do nothing at all: say why.
        toast.error(clipboardError(e));
      }
    },
    [ms],
  );

  return [copied, copy];
}
