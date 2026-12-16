/**
 * ReviewSummaryCard.tsx
 *
 * A scannable summary header shown above the Markdown body when a document is
 * detected as an agent review/findings report (see lib/reviewDoc.ts). It shows
 * severity counts as color-coded badges, the total finding count, and the
 * average confidence when present.
 *
 * Purely presentational + driven by the {@link ReviewSummary} that
 * `detectReviewDoc` returns. Rendered only when detection succeeds, so ordinary
 * documents are completely unaffected.
 */

import type { MouseEvent } from "react";
import { smoothScrollBehavior } from "../../lib/motion";
import { blockForLine } from "../../lib/revealLine";
import {
  type ReviewSummary,
  SEVERITY_LABEL,
  SEVERITY_ORDER,
  type Severity,
} from "../../lib/reviewDoc";

interface ReviewSummaryCardProps {
  summary: ReviewSummary;
}

/**
 * Scroll to the block of this document that holds source line `line` (blocks
 * carry the line they start on, see rehype-source-lines). A finding used to
 * link to a slug of its title, which is not the id of its heading (that is
 * slugged with the severity tag) and is no id at all for a list item or a
 * bold lead, so the entries went nowhere.
 */
function scrollToFinding(e: MouseEvent<HTMLElement>, line: number) {
  const body = e.currentTarget.closest(".markdown-body");
  const el = body && blockForLine(line, body);
  if (!el) return;
  el.scrollIntoView({ behavior: smoothScrollBehavior(), block: "start" });
  // Briefly flag the target so the user sees where they landed.
  el.classList.add("review-finding-flash");
  window.setTimeout(() => el.classList.remove("review-finding-flash"), 1200);
}

export function ReviewSummaryCard({ summary }: ReviewSummaryCardProps) {
  const present = SEVERITY_ORDER.filter(
    (s): s is Severity => (summary.counts[s] ?? 0) > 0,
  );

  return (
    <aside
      className="review-card"
      aria-label={`Review summary: ${summary.total} findings`}
    >
      <div className="review-card__head">
        <span className="review-card__icon" aria-hidden="true">
          ⬡
        </span>
        <span className="review-card__title">Review</span>
        <span className="review-card__total">{summary.total} findings</span>
        {summary.averageConfidence !== undefined && (
          <span
            className="review-card__confidence"
            title="Average confidence across findings"
          >
            {summary.averageConfidence}% confidence
          </span>
        )}
      </div>

      <ul className="review-card__badges">
        {present.map((sev) => (
          <li key={sev}>
            <span
              className="review-badge"
              data-severity={sev}
              title={`${summary.counts[sev]} ${SEVERITY_LABEL[sev]}`}
            >
              <span className="review-badge__count">{summary.counts[sev]}</span>
              <span className="review-badge__label">{SEVERITY_LABEL[sev]}</span>
            </span>
          </li>
        ))}
      </ul>

      <ol className="review-card__findings">
        {summary.findings.map((f) => (
          <li key={f.line} className="review-card__finding">
            <span
              className="review-card__finding-dot"
              data-severity={f.severity}
              aria-hidden="true"
            />
            <button
              type="button"
              className="review-card__finding-link"
              onClick={(e) => scrollToFinding(e, f.line)}
            >
              {f.title || SEVERITY_LABEL[f.severity]}
            </button>
            {f.confidence !== undefined && (
              <span className="review-card__finding-conf">{f.confidence}%</span>
            )}
          </li>
        ))}
      </ol>
    </aside>
  );
}
