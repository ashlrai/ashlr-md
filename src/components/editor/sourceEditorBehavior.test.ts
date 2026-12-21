/**
 * What a user gets from the raw Markdown editor: typing reaches the document
 * store, Mod-I rewrites the selection in place (streaming, one undo step), a
 * failed or cancelled rewrite puts the original text back, and a pasted image
 * becomes an embed while pasted text is left to CodeMirror.
 */
import { undo } from "@codemirror/commands";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

type Transform = (opts: {
  text: string;
  onDelta?: (d: string) => void;
  signal?: AbortSignal;
}) => Promise<string>;
const transform = vi.fn<Transform>();
vi.mock("../../ai/inline", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../ai/inline")>();
  return { ...real, runInlineTransform: (o: Parameters<Transform>[0]) => transform(o) };
});

const pasted = vi.fn<(c: unknown) => Promise<string | null>>();
vi.mock("../../lib/pasteImage", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/pasteImage")>();
  return { ...real, handleImagePaste: (c: unknown) => pasted(c) };
});

import { getSourceView } from "../../lib/sourceSearchBridge";
import { useDocumentStore } from "../../store/documentStore";
import { SourceEditor } from "./SourceEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

async function mount(doc: string) {
  await act(async () =>
    root.render(createElement(SourceEditor, { initialContent: doc })),
  );
  const view = getSourceView();
  if (!view) throw new Error("source view not registered");
  // happy-dom fires `selectionchange` synchronously inside CodeMirror's own
  // update, which re-enters the view. Detach CM's DOM observer so only the
  // dispatched transactions change the document.
  const observer = (
    view as unknown as {
      observer: { stop(): void; removeWindowListeners(w: Window): void };
    }
  ).observer;
  observer.stop();
  observer.removeWindowListeners(window);
  return view;
}

async function rewrite(view: NonNullable<ReturnType<typeof getSourceView>>) {
  await act(async () => {
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "i",
        keyCode: 73,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

function pasteEvent(items: { kind: string; type: string }[]) {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: { items, getData: () => "" } });
  return e;
}

beforeEach(() => {
  transform.mockReset();
  pasted.mockReset();
  useDocumentStore.setState({ content: "", diskContent: "", isDirty: false });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("source editor", () => {
  it("mirrors typing into the document store and marks it dirty", async () => {
    const view = await mount("hello");
    act(() => view.dispatch({ changes: { from: 5, insert: " world" } }));
    expect(useDocumentStore.getState().content).toBe("hello world");
    expect(useDocumentStore.getState().isDirty).toBe(true);
  });

  it("Mod-I rewrites the selection in place and commits it as one undo step", async () => {
    transform.mockImplementation(async ({ onDelta }) => {
      onDelta?.("Hel");
      onDelta?.("lo");
      return "Hello";
    });
    const view = await mount("hi there");
    act(() => view.dispatch({ selection: { anchor: 0, head: 2 } }));
    await rewrite(view);

    expect(transform.mock.calls[0][0].text).toBe("hi");
    expect(view.state.doc.toString()).toBe("Hello there");
    expect(useDocumentStore.getState().content).toBe("Hello there");

    act(() => {
      undo(view);
    });
    expect(view.state.doc.toString()).toBe("hi there");
  });

  it("does nothing for Mod-I with no selection or a blank one", async () => {
    const view = await mount("a   b");
    await rewrite(view);
    act(() => view.dispatch({ selection: { anchor: 1, head: 4 } }));
    await rewrite(view);
    expect(transform).not.toHaveBeenCalled();
  });

  it("restores the original text when the model fails mid-stream", async () => {
    transform.mockImplementation(async ({ onDelta }) => {
      onDelta?.("partial");
      throw new Error("boom");
    });
    const view = await mount("keep me please");
    act(() => view.dispatch({ selection: { anchor: 0, head: 7 } }));
    await rewrite(view);
    expect(view.state.doc.toString()).toBe("keep me please");
    expect(useDocumentStore.getState().content).toBe("keep me please");
  });

  it("does not double the selection when the model fails before any output", async () => {
    transform.mockRejectedValue(new Error("offline"));
    const view = await mount("keep me please");
    act(() => view.dispatch({ selection: { anchor: 0, head: 7 } }));
    await rewrite(view);
    expect(view.state.doc.toString()).toBe("keep me please");
  });

  it("inserts a pasted image's embed at the cursor and leaves text pastes to CodeMirror", async () => {
    pasted.mockResolvedValue("![](assets/x.png)");
    const view = await mount("ab");
    act(() => view.dispatch({ selection: { anchor: 1 } }));

    const text = pasteEvent([{ kind: "string", type: "text/plain" }]);
    await act(async () => {
      view.contentDOM.dispatchEvent(text);
    });
    expect(pasted).not.toHaveBeenCalled();

    const image = pasteEvent([{ kind: "file", type: "image/png" }]);
    await act(async () => {
      view.contentDOM.dispatchEvent(image);
    });
    expect(image.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("a![](assets/x.png)b");
    expect(useDocumentStore.getState().content).toBe("a![](assets/x.png)b");
  });

  it("inserts nothing when the image could not be saved", async () => {
    pasted.mockResolvedValue(null);
    const view = await mount("ab");
    await act(async () => {
      view.contentDOM.dispatchEvent(pasteEvent([{ kind: "file", type: "image/png" }]));
    });
    expect(view.state.doc.toString()).toBe("ab");
  });
});
