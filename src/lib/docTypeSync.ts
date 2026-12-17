// Keeps `uiStore.currentDocType` in step with the open document.
//
// `classify` reads the whole document and takes about 75 ms on a 225 KB one.
// App ran it on every document-store update, including updates that left the
// text alone, and on every keystroke. Now it runs when the text changed, at
// once for a different document or tab, and after a short pause while typing.

import { useDocumentStore } from "../store/documentStore";
import { useUiStore } from "../store/uiStore";
import { classify } from "./docClassifier";

export const DOC_TYPE_TYPING_DELAY_MS = 300;

/** Classify the open document now and keep the result current. Returns the stop function. */
export function startDocTypeSync(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const apply = (content: string) =>
    useUiStore.getState().setCurrentDocType(classify(content));
  apply(useDocumentStore.getState().content);
  const unsub = useDocumentStore.subscribe((s, prev) => {
    if (s.content === prev.content) return;
    clearTimeout(timer);
    if (s.activeId !== prev.activeId || s.path !== prev.path) {
      apply(s.content);
      return;
    }
    timer = setTimeout(
      () => apply(useDocumentStore.getState().content),
      DOC_TYPE_TYPING_DELAY_MS,
    );
  });
  return () => {
    clearTimeout(timer);
    unsub();
  };
}
