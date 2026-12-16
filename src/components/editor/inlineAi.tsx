/**
 * The inline-AI overlay both editors (SourceEditor, MarkdownEditor) share:
 * the action menu over a selection, the running pill with token counts,
 * and the error with its next step (Retry, Open Preferences, Add credit,
 * Set up AI). Kept to one implementation — these used to be two copies
 * held identical by hand.
 */

import type { ActionId } from "../../ai/actions";
import {
  type AIErrorInfo,
  ANTHROPIC_BILLING_URL,
  aiErrorLine,
  describeAIError,
  NO_PROVIDER_MESSAGE,
} from "../../ai/errors";
import { INLINE_RETRY_DELAY_MS, NoProviderError } from "../../ai/inline";
import { useAIStore } from "../../store/aiStore";
import { useUiStore } from "../../store/uiStore";

/** Actions surfaced in the inline menu, in display order. */
export const INLINE_ACTIONS: { id: ActionId; label: string; icon: string }[] = [
  { id: "rewrite", label: "Rewrite", icon: "✨" },
  { id: "fix-grammar", label: "Fix grammar", icon: "✓" },
  { id: "concise", label: "Make concise", icon: "✂️" },
  { id: "expand", label: "Expand", icon: "➕" },
];

/** The viewport position where the menu/pill/error renders. */
export interface InlineAnchor {
  /** viewport-relative coords for fixed positioning */
  top: number;
  left: number;
}

export type InlinePhase =
  | { kind: "menu" }
  | { kind: "running"; label: string; inputTokens: number; outputTokens: number }
  | {
      kind: "error";
      message: string;
      /** The provider's raw error text, shown as the message's tooltip. */
      detail?: string;
      retryFn: (() => void) | null;
      /** No provider: offer to open the AI sidebar's setup panel. */
      setup?: boolean;
      /**
       * A refused key, an empty account or a refusing setting, which a
       * retry cannot fix: offer Preferences or the Add credit link (for a
       * setting, the message names the fix) instead of Retry.
       */
      fix?: AIErrorInfo["setup"];
    };

/** Estimate token count using the 1 token ≈ 4 chars heuristic. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/**
 * What a transform's failure or cancel leaves the overlay in: "dismiss"
 * closes it (an abort), else the error phase. No provider offers the AI
 * sidebar's setup panel. A refused key, an empty account or a refusing
 * setting fails a retry the same way, so it offers the step that fixes it
 * instead, as the AI sidebar does. Any other error offers one Retry —
 * which runs `retry` after a 500 ms pause (INLINE_RETRY_DELAY_MS) — when
 * `retry` is given. Nothing retries on its own, and a failed retry offers
 * none (this used to say "one automatic retry with exponential back-off
 * (500 ms -> 1 s)", which never happened, and computed a doubling delay
 * that only ever ran with retryCount 0).
 */
export function inlineFailurePhase(
  e: unknown,
  retry: (() => void) | null,
): InlinePhase | "dismiss" {
  if (e instanceof DOMException && e.name === "AbortError") return "dismiss";
  if (e instanceof NoProviderError) {
    return {
      kind: "error",
      message: NO_PROVIDER_MESSAGE,
      retryFn: null,
      setup: true,
    };
  }
  const { detail, setup: fix } = describeAIError(e);
  const retryFn = !fix && retry ? () => setTimeout(retry, INLINE_RETRY_DELAY_MS) : null;
  return { kind: "error", message: aiErrorLine(e), detail, retryFn, fix };
}

/**
 * The floating overlay anchored at `anchor` (nothing renders without one):
 * the action menu, the running pill, or the error with its next step.
 * `onAction` runs a menu action, `onAbort` cancels the stream, `onClose`
 * dismisses the overlay (the anchor is cleared and the menu reset).
 */
export function InlineAiOverlay({
  anchor,
  phase,
  onAction,
  onAbort,
  onClose,
}: {
  anchor: InlineAnchor | null;
  phase: InlinePhase;
  onAction: (id: ActionId, label: string) => void;
  onAbort: () => void;
  onClose: () => void;
}) {
  if (!anchor) return null;
  return (
    <div
      className="inline-ai"
      style={{ top: anchor.top, left: anchor.left }}
      // Keep the editor selection alive when interacting with the menu.
      onMouseDown={(e) => e.preventDefault()}
    >
      {phase.kind === "menu" && (
        <div
          className="inline-ai-menu"
          role="toolbar"
          aria-label="AI actions for selection"
        >
          {INLINE_ACTIONS.map((a, i) => (
            <span key={a.id} style={{ display: "contents" }}>
              {i > 0 && <span className="inline-ai-divider" aria-hidden="true" />}
              <button
                type="button"
                className="inline-ai-btn"
                title={a.label}
                onClick={() => onAction(a.id, a.label)}
              >
                <span aria-hidden="true">{a.icon}</span> {a.label}
              </button>
            </span>
          ))}
        </div>
      )}
      {phase.kind === "running" && (
        <div className="inline-ai-pill" aria-live="polite">
          <span className="inline-ai-spark" aria-hidden="true">
            ✨
          </span>
          {phase.label}…
          <span className="inline-ai-tokens" title="input and output token counts">
            {phase.inputTokens}↓→{phase.outputTokens}
          </span>
          <button
            type="button"
            className="inline-ai-cancel"
            title="Cancel (Esc)"
            aria-label="Abort generation"
            onClick={onAbort}
          >
            ✕ <span className="inline-ai-cancel-hint">Esc</span>
          </button>
        </div>
      )}
      {phase.kind === "error" && (
        <div className="inline-ai-error" role="alert">
          <span className="inline-ai-error-msg" title={phase.detail}>
            {phase.message}
          </span>
          {phase.retryFn && (
            <button
              type="button"
              className="inline-ai-retry"
              onClick={() => phase.retryFn?.()}
            >
              Retry
            </button>
          )}
          {phase.fix === "key" && (
            <button
              type="button"
              className="inline-ai-retry"
              onClick={() => {
                useUiStore.getState().openSettings();
                onClose();
              }}
            >
              Open Preferences
            </button>
          )}
          {phase.fix === "credit" && (
            <a
              className="inline-ai-retry"
              href={ANTHROPIC_BILLING_URL}
              target="_blank"
              rel="noreferrer"
            >
              Add credit
            </a>
          )}
          {/* The message says to set AI up in the sidebar, which it
              used to leave the user to find. */}
          {phase.setup && (
            <button
              type="button"
              className="inline-ai-retry"
              onClick={() => {
                useAIStore.getState().open_();
                onClose();
              }}
            >
              Set up AI
            </button>
          )}
        </div>
      )}
    </div>
  );
}
