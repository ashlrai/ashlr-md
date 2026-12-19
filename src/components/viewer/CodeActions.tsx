/**
 * Header action buttons for a code block:
 *   - Copy (all languages)
 *   - Run (bash / sh / zsh only) — shows an inline "Run this command?" confirm,
 *     then calls `onRun(cmd)`. CodeBlock wires that to the `run_shell` Tauri
 *     command and renders the output; nothing runs without explicit confirmation.
 */

import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { clipboardError } from "../../lib/errorText";
import { toast } from "../../store/toastStore";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Languages for which the Run button is shown. */
const RUNNABLE_LANGS = new Set(["bash", "sh", "zsh", "shell"]);

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface CodeActionsProps {
  /** The raw code string (used for Copy and passed to onRun). */
  code: string;
  /** Language identifier (lowercased). */
  lang: string;
  /** Called with the code once the user confirms they want to run it. */
  onRun: (cmd: string) => void | Promise<void>;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function CodeActions({ code, lang, onRun }: CodeActionsProps) {
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const runRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);

  const isRunnable = RUNNABLE_LANGS.has(lang);

  // ── Copy ──────────────────────────────────────────────────────────────────

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1400);
    } catch (e) {
      // A refused copy used to do nothing at all: say why.
      toast.error(clipboardError(e));
    }
  }, [code]);

  // ── Run (confirm phase) ───────────────────────────────────────────────────

  const handleRunClick = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      if (!running) setConfirming(true);
    },
    [running],
  );

  // The question replaces the Run button, and the button replaces the
  // question once it is answered: keyboard focus follows each swap instead of
  // falling to the page. It lands on Cancel, so pressing Enter twice on Run
  // does not run the command.
  useEffect(() => {
    if (confirming) cancelRef.current?.focus({ preventScroll: true });
    else if (asked.current) runRef.current?.focus({ preventScroll: true });
    asked.current = confirming;
  }, [confirming]);

  const handleConfirm = useCallback(async () => {
    setConfirming(false);
    setRunning(true);
    try {
      await onRun(code);
    } finally {
      setRunning(false);
    }
  }, [code, onRun]);

  const handleCancel = useCallback(() => {
    setConfirming(false);
  }, []);

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="code-actions">
      {/* Run button — only for shell languages */}
      {isRunnable && !confirming && (
        <button
          ref={runRef}
          className={`run-btn${running ? " running" : ""}`}
          onClick={handleRunClick}
          type="button"
          // Not `disabled`: a disabled button cannot take the focus back.
          aria-disabled={running}
          title="Run this command in shell"
        >
          {running ? (
            <>
              <span className="run-spinner" aria-hidden="true" />
              Running…
            </>
          ) : (
            <>
              {/* Play triangle */}
              <svg
                viewBox="0 0 12 12"
                width="10"
                height="10"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M2.5 1.5 10 6l-7.5 4.5V1.5Z" />
              </svg>
              Run
            </>
          )}
        </button>
      )}

      {/* Inline confirm prompt */}
      {isRunnable && confirming && (
        <span className="run-confirm">
          <span className="run-confirm-label">Run this command?</span>
          <button className="run-confirm-yes" onClick={handleConfirm} type="button">
            Yes
          </button>
          <button
            ref={cancelRef}
            className="run-confirm-no"
            onClick={handleCancel}
            type="button"
          >
            Cancel
          </button>
        </span>
      )}

      {/* Copy button — always shown */}
      <button
        className={`copy-btn${copied ? " copied" : ""}`}
        onClick={handleCopy}
        type="button"
        title="Copy code"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
