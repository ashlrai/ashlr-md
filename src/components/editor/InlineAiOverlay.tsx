/**
 * The inline-AI affordance both editors render over a selection: the action
 * menu, the streaming pill (label + token counts + cancel), and the error row
 * (message, retry, or the fix a retry cannot do). The editors own the state;
 * this only draws it.
 */

import type { ActionId } from "../../ai/actions";
import { type AIErrorInfo, ANTHROPIC_BILLING_URL } from "../../ai/errors";
import { useAIStore } from "../../store/aiStore";
import { useUiStore } from "../../store/uiStore";

/** Actions surfaced in the inline editor menu, in display order. */
const INLINE_ACTIONS: { id: ActionId; label: string; icon: string }[] = [
  { id: "rewrite", label: "Rewrite", icon: "✨" },
  { id: "fix-grammar", label: "Fix grammar", icon: "✓" },
  { id: "concise", label: "Make concise", icon: "✂️" },
  { id: "expand", label: "Expand", icon: "➕" },
];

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

/** The viewport anchor the overlay renders at (top/left of a selection). */
export interface InlineAiAnchor {
  top: number;
  left: number;
}

/** Estimate token count using the 1 token ≈ 4 chars heuristic. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function InlineAiOverlay({
  anchor,
  phase,
  onAction,
  onAbort,
  dismiss,
}: {
  /** Where the overlay renders; null hides it. */
  anchor: InlineAiAnchor | null;
  phase: InlinePhase;
  /** Run an action over the editor's selection. */
  onAction: (id: ActionId, label: string) => void;
  /** Abort the running generation. */
  onAbort: () => void;
  /** Close the overlay (a fix path took the user elsewhere). */
  dismiss: () => void;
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
                dismiss();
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
                dismiss();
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
