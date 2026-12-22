/**
 * HeadingAnchor.tsx — a hover-revealed "copy link" affordance on every heading.
 *
 * Reuses the slug id the renderer already put on the heading. Copies a
 * `mdopener://` deep link to the file at that heading when the document is
 * saved, or a plain `#slug` fragment for unsaved documents.
 */

import { type MouseEvent, useCallback } from "react";
import { useCopied } from "../../lib/useCopied";
import { useDocumentStore } from "../../store/documentStore";

export function HeadingAnchor({ slug }: { slug: string }) {
  const [copied, copyText] = useCopied();

  const copy = useCallback(
    (e: MouseEvent) => {
      e.preventDefault();
      const path = useDocumentStore.getState().path;
      const link = path
        ? `mdopener://open?path=${encodeURIComponent(path)}&heading=${encodeURIComponent(slug)}`
        : `#${slug}`;
      return copyText(link);
    },
    [slug, copyText],
  );

  return (
    <button
      type="button"
      className="heading-anchor"
      onClick={copy}
      aria-label="Copy link to this heading"
      title={copied ? "Copied!" : "Copy link to this heading"}
    >
      {copied ? "✓" : "#"}
    </button>
  );
}
