/**
 * test-utils.tsx — shared mounts for the editor vitest suites.
 */

import { createElement } from "react";
import { useDocumentStore } from "../../store/documentStore";
import { MarkdownEditor } from "./MarkdownEditor";

/**
 * The same content/key subscription as Shell: external replacements remount
 * the mount-once Milkdown editor, ordinary typing does not.
 */
export function MountedEditor() {
  const { path, content, reloadNonce } = useDocumentStore();
  return createElement(MarkdownEditor, {
    key: `${path}-${reloadNonce}`,
    initialContent: content,
  });
}
