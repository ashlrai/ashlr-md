import { TextSelection } from "@milkdown/kit/prose/state";
import { EditorView } from "@milkdown/kit/prose/view";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { pollUntil } from "../../lib/test-utils";
import { useDocumentStore } from "../../store/documentStore";
import { MarkdownEditor } from "./MarkdownEditor";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue("Example"),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Paste a bare URL into "Before  after." in a mounted editor, move the cursor away, and run `scenario` once the suggestion shows. */
async function withPastedUrl(
  scenario: (ctx: {
    view: EditorView;
    host: HTMLElement;
    accept: () => HTMLButtonElement | null;
  }) => Promise<void>,
) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const hasFocus = vi.spyOn(EditorView.prototype, "hasFocus").mockReturnValue(true);
  vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue({
    top: 100,
    bottom: 120,
    left: 10,
    right: 20,
  });

  try {
    const raw = "Before  after.\n";
    useDocumentStore.setState({ content: raw, diskContent: raw, isDirty: false });
    await act(async () =>
      root.render(createElement(MarkdownEditor, { initialContent: raw })),
    );
    const tick = () =>
      act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
    await pollUntil(
      () => hasFocus.mock.contexts.length > 0,
      async () => {
        await tick();
        document.dispatchEvent(new Event("selectionchange"));
      },
    );
    const view = hasFocus.mock.contexts[0];
    if (!(view instanceof EditorView)) throw new Error("Missing editor view");

    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "www.example.com");
    await act(async () => {
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 8)),
      );
      view.dom.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, clipboardData }),
      );
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)),
      );
    });
    expect(view.state.doc.textContent).toBe("Before www.example.com after.");

    const accept = () =>
      host.querySelector<HTMLButtonElement>(".link-suggestion-accept");
    await pollUntil(() => accept() !== null, tick);
    await scenario({ view, host, accept });
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    host.remove();
  }
}

it("accepts a link suggestion at the original paste position after the cursor moves", () =>
  withPastedUrl(async ({ view, host, accept }) => {
    const button = accept();
    if (!button) throw new Error("Missing link suggestion");
    await act(async () => button.click());

    expect(view.state.doc.textContent).toBe(
      "Before [Example](https://www.example.com) after.",
    );
    expect(accept()).toBeNull();
    expect(host.querySelector(".link-suggestion-pill")).toBeNull();
  }));

it("dismissing the suggestion keeps the URL as pasted", () =>
  withPastedUrl(async ({ view, host, accept }) => {
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".link-suggestion-dismiss")?.click(),
    );
    expect(accept()).toBeNull();
    expect(view.state.doc.textContent).toBe("Before www.example.com after.");
  }));

it("a click elsewhere dismisses the suggestion and keeps the URL as pasted", () =>
  withPastedUrl(async ({ view, accept }) => {
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(accept()).toBeNull();
    expect(view.state.doc.textContent).toBe("Before www.example.com after.");
  }));
