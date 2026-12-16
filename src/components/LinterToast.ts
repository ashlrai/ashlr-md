/**
 * LinterToast.ts -violation history and "Fix all" helpers for the linter.
 * The toast component that used these was never mounted and has been removed.
 */

import { applyAllFixes, type LintViolation } from "../lib/mdlint";

// ── Violation history (module-level singleton, cleared on document open) ──────

export interface LintHistoryEntry {
  ruleId: string;
  message: string;
  fixedAt: number;
  docSnippet: string;
}

const _violationHistory: LintHistoryEntry[] = [];

/** Read the full violation-fix history (for MCP and tests). */
export function getLintHistory(): readonly LintHistoryEntry[] {
  return _violationHistory;
}

/** Clear the history (called when a new document is opened). */
export function clearLintHistory(): void {
  _violationHistory.length = 0;
}

function appendHistory(v: LintViolation, docSnippet: string): void {
  _violationHistory.push({
    ruleId: v.ruleId,
    message: v.message,
    fixedAt: Date.now(),
    docSnippet,
  });
}

// ── Fix all ───────────────────────────────────────────────────────────────────

/**
 * Apply every fixable violation to `content` and record each in the history.
 * Each fix splices at offsets taken from `content`, so they are applied
 * through `applyAllFixes` (last offset first) rather than in document order,
 * where an earlier fix that changes the length would shift every later one.
 */
export function fixAllViolations(content: string, violations: LintViolation[]): string {
  for (const v of violations) {
    if (!v.fix) continue;
    const snippet = content.slice(
      Math.max(0, (v.range?.from.offset ?? 0) - 20),
      Math.min(content.length, (v.range?.to.offset ?? 0) + 20),
    );
    appendHistory(v, snippet);
  }
  return applyAllFixes(content, violations);
}
