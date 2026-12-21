import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { useCallback, useEffect, useRef } from "react";
import { isDismissEscape } from "../../lib/keymap";
import { clipboardHasImage, handleImagePaste } from "../../lib/pasteImage";
import { buildSnippetExtension } from "../../lib/snippets";
import { setSourceView } from "../../lib/sourceSearchBridge";
import { useDocumentStore } from "../../store/documentStore";
import { useSettingsStore } from "../../store/settingsStore";
import "../../styles/editor.css";
import { type InlineAnchor, useInlineTransform } from "./inlineAi";

/**
 * Raw Markdown source editor (CodeMirror 6). Edits the FULL document content
 * losslessly — the escape hatch for footnotes, raw HTML, and anything the
 * WYSIWYG editor would normalize away.
 *
 * Inline AI: with a non-empty selection, a floating action menu offers
 * Rewrite / Fix grammar / Make concise / Expand, and `mod+I` runs Rewrite
 * directly. The selected range is replaced in place, streaming as deltas
 * arrive. Esc cancels (aborting the stream); on error the original text is
 * restored and a small inline message is shown.
 */

export function SourceEditor({ initialContent }: { initialContent: string }) {
  const parentRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const initialRef = useRef(initialContent);
  const theme = useSettingsStore((s) => s.theme);
  const customSnippets = useSettingsStore((s) => s.customSnippets);
  const snippetCompartment = useRef(new Compartment());

  const setContent = useDocumentStore((s) => s.setContent);
  const setContentRef = useRef(setContent);
  setContentRef.current = setContent;

  // Inline AI over the selection: the edit is one growing region, and the
  // store gets the document once the output (or the restored original) is in.
  const { setAnchor, setPhase, abortRef, runningRef, runTransformRef, overlay } =
    useInlineTransform(() => {
      const view = viewRef.current;
      if (!view) return null;
      const { from, to } = view.state.selection.main;
      if (from === to) return null;
      return {
        from,
        to,
        text: view.state.sliceDoc(from, to),
        // Keep the text put in selected so the anchor tracks it.
        replace: (start, end, insert) =>
          view.dispatch({
            changes: { from: start, to: end, insert },
            selection: { anchor: start, head: start + insert.length },
          }),
        settled: () => setContentRef.current(view.state.doc.toString()),
      };
    });

  // Compute the viewport anchor for the current selection, or null if empty.
  const anchorForSelection = useCallback((view: EditorView): InlineAnchor | null => {
    const { from, to } = view.state.selection.main;
    if (from === to) return null;
    const start = view.coordsAtPos(from);
    if (!start) return null;
    const MENU_H = 34;
    const MARGIN = 6;
    let top = start.top - MENU_H - MARGIN;
    if (top < 8) {
      const end = view.coordsAtPos(to);
      top = (end ?? start).bottom + MARGIN;
    }
    return { top, left: Math.max(8, start.left) };
  }, []);

  const anchorForSelectionRef = useRef(anchorForSelection);
  anchorForSelectionRef.current = anchorForSelection;

  // Create the editor once (per mount; Shell keys mounts by path + nonce).
  useEffect(() => {
    if (!parentRef.current) return;
    const view = new EditorView({
      parent: parentRef.current,
      state: EditorState.create({
        doc: initialRef.current,
        extensions: [
          lineNumbers(),
          history(),
          // Inline-AI keymap runs BEFORE the defaults so mod+I isn't swallowed.
          keymap.of([
            {
              key: "Mod-i",
              preventDefault: true,
              run: (v) => {
                if (v.state.selection.main.empty) return false;
                void runTransformRef.current("rewrite", "Rewriting");
                return true;
              },
            },
          ]),
          // Esc cancels a running transform, but not an Escape that ends an
          // IME composition (isDismissEscape). A keymap "Escape" binding
          // used to take that one too and cancel the rewrite (the WYSIWYG
          // editor already made this check). Highest precedence, so the
          // search panel's Escape does not run first.
          Prec.highest(
            EditorView.domEventHandlers({
              keydown: (event) => {
                if (!isDismissEscape(event) || !abortRef.current) return false;
                event.preventDefault();
                abortRef.current.abort();
                return true;
              },
            }),
          ),
          // Native find/replace panel (Mod-f, Mod-Alt-f) anchored at the top.
          search({ top: true }),
          highlightSelectionMatches(),
          keymap.of(searchKeymap),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          markdown(),
          // Snippet autocompletion — swappable compartment so user snippets can
          // be updated without rebuilding the full editor.
          snippetCompartment.current.of(buildSnippetExtension([])),
          // Paste an image → save it next to the doc and insert a relative
          // ![](assets/…) embed at the cursor. Non-image pastes fall through to
          // CodeMirror's default handling.
          EditorView.domEventHandlers({
            paste: (event, view) => {
              if (!clipboardHasImage(event.clipboardData)) return false;
              event.preventDefault();
              void handleImagePaste(event.clipboardData).then((markdownRef) => {
                if (!markdownRef) return;
                const { from, to } = view.state.selection.main;
                view.dispatch({
                  changes: { from, to, insert: markdownRef },
                  selection: { anchor: from + markdownRef.length },
                });
                setContentRef.current(view.state.doc.toString());
              });
              return true;
            },
          }),
          EditorView.lineWrapping,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) setContentRef.current(u.state.doc.toString());
            // Reflect selection changes in the inline menu, unless a transform
            // is mid-flight (its edits would otherwise re-trigger the menu).
            if (u.selectionSet || u.docChanged || u.geometryChanged) {
              if (runningRef.current) return;
              setAnchor(anchorForSelectionRef.current(u.view));
              setPhase({ kind: "menu" });
            }
          }),
          EditorView.theme({
            "&": { height: "100%" },
            ".cm-scroller": {
              fontFamily: "var(--mono-font)",
              fontSize: "13.5px",
              lineHeight: "1.65",
            },
            ".cm-content": { padding: "16px 0" },
            "&.cm-focused": { outline: "none" },
            // Match the search panel to the app chrome across themes.
            ".cm-panels": {
              background: "var(--surface)",
              color: "var(--text)",
              borderBottom: "1px solid var(--border)",
            },
            ".cm-panel.cm-search input, .cm-panel.cm-search button": {
              fontSize: "12px",
            },
            ".cm-textfield": {
              background: "var(--bg)",
              color: "var(--text)",
              border: "1px solid var(--border)",
            },
          }),
          themeCompartment.current.of([]),
        ],
      }),
    });
    viewRef.current = view;
    setSourceView(view); // expose to the find/replace commands
    view.focus();
    return () => {
      abortRef.current?.abort();
      setSourceView(null);
      view.destroy();
      viewRef.current = null;
    };
  }, [abortRef, runningRef, runTransformRef, setAnchor, setPhase]);

  // Swap the syntax theme without rebuilding the editor (keeps cursor/history).
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompartment.current.reconfigure(
        theme === "midnight" ? oneDark : [],
      ),
    });
  }, [theme]);

  // Hot-swap snippet completions when the user's custom snippet list changes.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: snippetCompartment.current.reconfigure(
        buildSnippetExtension(customSnippets),
      ),
    });
  }, [customSnippets]);

  return (
    <div className="source-editor" ref={parentRef}>
      {overlay}
    </div>
  );
}
