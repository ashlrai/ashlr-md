/**
 * The WYSIWYG editor's table menu (lib/tableEditor.ts edits the Markdown).
 * It gave the result to the document store only, so the editor kept the
 * old table, and the next typed edit wrote it back over the menu's change.
 */

import { TextSelection } from "@milkdown/kit/prose/state";
import { EditorView as ProseView } from "@milkdown/kit/prose/view";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

import { pollUntil } from "../../lib/test-utils";
import { useDocumentStore } from "../../store/documentStore";
import { MarkdownEditor } from "./MarkdownEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const wait = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

describe("WYSIWYG editor: the table menu", () => {
  let host: HTMLDivElement;
  let root: Root;
  // The editor's ProseMirror view, caught when the editor asks for focus.
  let view: ProseView | null;

  beforeEach(() => {
    view = null;
    vi.spyOn(ProseView.prototype, "hasFocus").mockImplementation(function (
      this: ProseView,
    ) {
      view = this;
      return true;
    });
    vi.spyOn(ProseView.prototype, "coordsAtPos").mockReturnValue({
      top: 100,
      bottom: 120,
      left: 10,
      right: 20,
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    act(() => root.unmount());
    host.remove();
  });

  /** Mount the editor on `raw` and return its view. */
  async function mount(raw: string): Promise<ProseView> {
    useDocumentStore.setState({ content: raw, diskContent: raw, isDirty: false });
    await act(async () =>
      root.render(createElement(MarkdownEditor, { initialContent: raw })),
    );
    await pollUntil(
      () => Boolean(view),
      async () => {
        await wait(25);
        document.dispatchEvent(new Event("selectionchange"));
      },
    );
    expect(view).not.toBeNull();
    return view as ProseView;
  }

  /** Put the cursor in the text `cellText` and press ⌘⇧T (Ctrl outside macOS). */
  async function openMenuAt(v: ProseView, cellText: string) {
    let cell = -1;
    v.state.doc.descendants((n, p) => {
      if (cell === -1 && n.isText && n.text === cellText) cell = p;
    });
    await act(async () => {
      v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, cell)));
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "T",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }

  const menuButton = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>(".table-context-menu button")].find(
      (b) => b.textContent === label,
    );

  const TABLE_DOC = "Intro text.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nOutro text.\n";

  it("opens from the keyboard in a table cell", async () => {
    // Its effect ran before the view was captured, found none and never
    // listened (a build has no StrictMode second run to hide that).
    const v = await mount(TABLE_DOC);
    await openMenuAt(v, "a");
    expect(menuButton("Insert row below")).toBeDefined();
  });

  it("opens the cell toolbar from a text node and dismisses it on an outside click", async () => {
    const v = await mount(TABLE_DOC);
    await openMenuAt(v, "a");
    const walker = document.createTreeWalker(v.dom, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && text.textContent !== "a") text = walker.nextNode();
    if (!text) throw new Error("Missing header cell text");

    await act(async () => {
      text.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(host.querySelector(".table-cell-toolbar")).not.toBeNull();

    await act(async () => {
      document.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(host.querySelector(".table-cell-toolbar")).toBeNull();
  });

  it("keeps the menu's change when the user types afterwards", async () => {
    // The menu gave its result to the document store only: the editor kept
    // the old table, and the next typed edit wrote it back over the change.
    const v = await mount(TABLE_DOC);
    await openMenuAt(v, "a");
    await act(async () => menuButton("Insert row below")?.click());
    const afterMenu = useDocumentStore.getState().content;
    expect(afterMenu.match(/^\|/gm)?.length).toBe(4);
    // The editor shows the new row too.
    expect(v.state.doc.child(1).childCount).toBe(3);
    await wait(400);
    // Showing it reports no change of its own.
    expect(useDocumentStore.getState().content).toBe(afterMenu);

    let outro = -1;
    v.state.doc.descendants((n, p) => {
      if (outro === -1 && n.isText && n.text?.startsWith("Outro")) outro = p;
    });
    await act(async () => {
      v.dispatch(v.state.tr.insertText("New ", outro, outro));
    });
    await wait(400);
    // The row the menu added is still there, as the menu wrote it, with the
    // typed text; the rest is as it was.
    expect(useDocumentStore.getState().content).toBe(
      afterMenu.replace("Outro text.", "New Outro text."),
    );
  });
  it("the wizard inserts a real table, not its Markdown as text", async () => {
    // It inserted `| Header 1 | ...` as typed text: a paragraph that the
    // editor saved with every pipe escaped.
    const v = await mount("Intro text.\n\nOutro text.\n");
    await openMenuAt(v, "Intro text.");
    const insert = [
      ...host.querySelectorAll<HTMLButtonElement>(".table-wizard-btn"),
    ].find((b) => b.textContent === "Insert");
    expect(insert).toBeDefined();
    await act(async () => insert?.click());
    expect(v.state.doc.child(1).type.name).toBe("table");
    expect(v.state.doc.child(2).textContent).toBe("Outro text.");
    await wait(400);
    const saved = useDocumentStore.getState().content;
    expect(saved).not.toContain("\\|");
    expect(saved).toMatch(/^Intro text\.\n\n\|.*\|\n\| *:?-+/);
    expect(saved.endsWith("\n\nOutro text.\n")).toBe(true);
  });

  /** Open the menu in the cell `cell`, press `label`, wait for the editor to settle. */
  async function pressMenu(cell: string, label: string) {
    const v = await mount(TABLE_DOC);
    await openMenuAt(v, cell);
    const button = menuButton(label);
    expect(button, label).toBeDefined();
    await act(async () => button?.click());
    await wait(100);
    return v;
  }

  const tableRows = () =>
    useDocumentStore
      .getState()
      .content.split("\n")
      .filter((l) => l.startsWith("|"))
      .map((l) => l.replace(/\s+/g, " ").trim());

  it.each([
    ["a", "Insert row above", 4],
    ["1", "Insert row above", 4],
    ["1", "Insert row below", 4],
    ["1", "Delete row", 2],
  ])("%s > %s leaves a table of %i lines, the menu closed", async (cell, label, lines) => {
    await pressMenu(cell, label);
    expect(tableRows()).toHaveLength(lines);
    expect(menuButton(label)).toBeUndefined();
    expect(useDocumentStore.getState().content).toContain("Outro text.");
  });

  it.each([
    ["Insert col left", 3, "| a | b |"],
    ["Insert col right", 3, "| a |"],
  ])("%s adds a column beside the cursor's", async (label, cols) => {
    await pressMenu("a", label);
    for (const row of tableRows()) expect(row.split("|").length - 2).toBe(cols);
    const [header] = tableRows();
    // The new, empty column is on the named side of "a".
    expect(label.endsWith("left") ? /^\| +\| a \|/ : /^\| a \| +\|/).toSatisfy(
      (re: RegExp) => re.test(header),
    );
  });

  it("Delete row from the keyboard removes the row the cursor is in, not the header", async () => {
    await pressMenu("1", "Delete row");
    const rows = tableRows();
    expect(rows[0]).toMatch(/^\| a \| b \|$/);
    expect(rows.join("\n")).not.toContain("| 1 |");
  });

  it("Delete row removes the second data row when the cursor is in it", async () => {
    const v = await mount("| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n");
    await openMenuAt(v, "3");
    await act(async () => menuButton("Delete row")?.click());
    await wait(100);
    const joined = tableRows().join("\n");
    expect(joined).toContain("| 1 | 2 |");
    expect(joined).not.toContain("| 3 | 4 |");
  });

  it("Insert row above puts the new row before the cursor's, not before the header", async () => {
    await pressMenu("1", "Insert row above");
    const rows = tableRows();
    expect(rows[0]).toMatch(/^\| a \| b \|$/);
    expect(rows[3]).toMatch(/^\| 1 \| 2 \|$/);
  });

  it("Delete col removes only the cursor's column", async () => {
    await pressMenu("b", "Delete col");
    expect(tableRows().join("\n")).toMatch(/^\| a \|\n\| -+ \|\n\| 1 \|$/);
  });

  it.each([
    ["left", /:-+/],
    ["center", /:-+:/],
    ["right", /-+:/],
  ])("Align %s sets only that column's marker", async (align, marker) => {
    await pressMenu("a", `Align ${align}`);
    const [, rule] = tableRows();
    const [first, second] = rule.split("|").slice(1, 3);
    expect(first).toMatch(marker);
    expect(second).not.toContain(":");
  });

  it("the cell toolbar aligns the column it was opened on", async () => {
    const v = await mount(TABLE_DOC);
    await openMenuAt(v, "b");
    const walker = document.createTreeWalker(v.dom, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && text.textContent !== "b") text = walker.nextNode();
    await act(async () => {
      text?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const align = host.querySelector<HTMLButtonElement>(
      '[aria-label="Align column center"]',
    );
    expect(align).not.toBeNull();
    await act(async () => align?.click());
    await wait(100);
    const [, rule] = tableRows();
    const [first, second] = rule.split("|").slice(1, 3);
    expect(first).not.toContain(":");
    expect(second).toMatch(/:-+:/);
  });

  describe("the table wizard", () => {
    const field = (label: string) =>
      [...host.querySelectorAll("label")]
        .find((l) => l.textContent?.startsWith(label))
        ?.querySelector("input") as HTMLInputElement;
    const setField = async (input: HTMLInputElement, value: string) => {
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set;
        set?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    it("builds the size asked for, and never fewer than one row or column", async () => {
      const v = await mount("Intro text.\n\nOutro text.\n");
      await openMenuAt(v, "Intro text.");
      await setField(field("Rows"), "3");
      await setField(field("Cols"), "0");
      expect(field("Cols").value).toBe("1");
      await setField(field("Cols"), "4");
      await act(async () =>
        [...host.querySelectorAll<HTMLButtonElement>(".table-wizard-btn")]
          .find((b) => b.textContent === "Insert")
          ?.click(),
      );
      await wait(400);
      const rows = tableRows();
      // Header, rule and the rows asked for; four columns each.
      expect(rows.length).toBeGreaterThanOrEqual(4);
      for (const row of rows) expect(row.split("|").length - 2).toBe(4);
      expect(host.querySelector(".table-wizard-modal")).toBeNull();
    });

    it("Cancel closes it and leaves the text alone", async () => {
      const v = await mount("Intro text.\n\nOutro text.\n");
      await openMenuAt(v, "Intro text.");
      await act(async () =>
        [...host.querySelectorAll<HTMLButtonElement>(".table-wizard-btn")]
          .find((b) => b.textContent === "Cancel")
          ?.click(),
      );
      expect(host.querySelector(".table-wizard-modal")).toBeNull();
      expect(useDocumentStore.getState().content).toBe("Intro text.\n\nOutro text.\n");
    });
  });
});
