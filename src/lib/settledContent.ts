// The open document's text for whole-document summaries (word count, task
// progress, the agent-doc banner) that need not move with every keystroke.
//
// Each of those rescans the whole document: about 14 ms per keystroke on a
// 143 kB one, more than the incremental render of the edit itself. They now
// follow the text after the same typing pause as the doc-type classifier, and
// at once for a different document or tab.

import { useEffect, useState } from "react";
import { useDocumentStore } from "../store/documentStore";
import { DOC_TYPE_TYPING_DELAY_MS } from "./docTypeSync";

/** The open document's text, held at its last value while it is being typed. */
export function useSettledContent(): string {
  const content = useDocumentStore((s) => s.content);
  const doc = useDocumentStore((s) => `${s.activeId ?? ""}\0${s.path ?? ""}`);
  const [settled, setSettled] = useState({ doc, content });
  // A different document or tab shows its own text in this render, not the
  // previous document's after a pause (state adjusted during render, as
  // React's docs describe, so there is no stale frame).
  let current = settled;
  if (settled.doc !== doc) {
    current = { doc, content };
    setSettled(current);
  }
  useEffect(() => {
    if (current.content === content) return;
    const timer = setTimeout(
      () => setSettled({ doc, content }),
      DOC_TYPE_TYPING_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [doc, content, current.content]);
  return current.content;
}
