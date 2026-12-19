/**
 * DiffBlock in the read view, mounted for real: what a reader sees and what
 * the open document holds after they click Apply, Yes, Undo or Reject, or
 * press Alt+Y / Alt+N on a focused hunk. DiffBlock.test.ts covers the pure
 * helpers; this file drives the component against the real document store,
 * with only Tauri IPC and Shiki stubbed.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn<(cmd: string, args?: Record<string, unknown>) => unknown>();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invokeMock(cmd, args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
// Highlighting is async and irrelevant here: the plain <pre> fallback shows.
vi.mock("../../lib/shiki", () => ({
  highlightCode: vi.fn().mockResolvedValue(null),
}));

import { useDocumentStore } from "../../store/documentStore";
import { useToastStore } from "../../store/toastStore";
import { DiffBlock } from "./DiffBlock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "# Title\n\nalpha\nbeta\ngamma\n";

const ONE_HUNK = ["@@ -2,3 +2,3 @@", " alpha", "-beta", "+BETA", " gamma"].join("\n");

const TWO_HUNKS = [
  "@@ -2,2 +2,2 @@",
  " alpha",
  "-beta",
  "+BETA",
  "@@ -4,1 +4,1 @@",
  "-gamma",
  "+GAMMA",
].join("\n");

const FILE_HUNK = [
  "--- a/notes/other.md",
  "+++ b/notes/other.md",
  "@@ -1,1 +1,1 @@",
  "-old",
  "+new",
].join("\n");

function toasts(): string[] {
  return useToastStore.getState().toasts.map((t) => t.message);
}

describe("DiffBlock (mounted)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    invokeMock.mockReset();
    // write_markdown_file resolves to the new disk version.
    invokeMock.mockImplementation(async (cmd) =>
      cmd === "write_markdown_file" ? "v2" : undefined,
    );
    useDocumentStore.setState({
      path: "/docs/plan.md",
      fileName: "plan.md",
      content: DOC,
      diskContent: DOC,
      isDirty: false,
      missing: false,
    });
    useToastStore.setState({ toasts: [] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function render(code: string) {
    await act(async () => {
      root.render(createElement(DiffBlock, { code }));
    });
  }

  function button(label: string, scope: ParentNode = host): HTMLButtonElement {
    const found = [...scope.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    );
    if (!found) throw new Error(`no "${label}" button`);
    return found;
  }

  async function click(el: HTMLElement) {
    await act(async () => {
      el.click();
    });
  }

  async function press(init: KeyboardEventInit) {
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
    });
  }

  it("shows a diff with no hunk header as a plain code block, with no actions", async () => {
    await render("just some text\nnot a diff");
    expect(host.querySelector(".diff-hunk")).toBeNull();
    expect(host.querySelector("button.diff-apply-btn")).toBeNull();
    expect(host.textContent).toContain("just some text");
  });

  it("renders one section per hunk with its header and the reconstructed lines", async () => {
    await render(TWO_HUNKS);
    const hunks = host.querySelectorAll(".diff-hunk");
    expect(hunks).toHaveLength(2);
    expect(hunks[0]?.querySelector(".diff-hunk-header-text")?.textContent).toBe(
      "@@ -2,2 +2,2 @@",
    );
    expect(hunks[0]?.querySelector("pre")?.textContent).toBe(
      "@@ -2,2 +2,2 @@\n alpha\n-beta\n+BETA",
    );
    // "Copy all" is only offered when there is more than one hunk.
    expect(button("Copy all", hunks[0] as HTMLElement)).toBeTruthy();
  });

  it("asks before applying, and Cancel leaves the document alone", async () => {
    await render(ONE_HUNK);
    await click(button("Apply"));
    expect(host.querySelector(".diff-confirm-label")?.textContent).toBe(
      "Apply to this document?",
    );
    await click(button("Cancel"));
    expect(host.querySelector(".diff-confirm")).toBeNull();
    expect(useDocumentStore.getState().content).toBe(DOC);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("Apply then Yes patches the open document, saves it and marks the hunk applied", async () => {
    await render(ONE_HUNK);
    await click(button("Apply"));
    await click(button("Yes"));
    expect(useDocumentStore.getState().content).toBe("# Title\n\nalpha\nBETA\ngamma\n");
    expect(invokeMock).toHaveBeenCalledWith(
      "write_markdown_file",
      expect.objectContaining({
        path: "/docs/plan.md",
        content: "# Title\n\nalpha\nBETA\ngamma\n",
      }),
    );
    expect(host.querySelector(".diff-applied-label")?.textContent).toBe("Applied");
    expect(host.querySelector(".diff-hunk--applied")).not.toBeNull();
    expect(toasts()).toContain("Hunk applied");
  });

  it("Undo after Apply restores the original text and offers Apply again", async () => {
    await render(ONE_HUNK);
    await click(button("Apply"));
    await click(button("Yes"));
    await click(button("Undo"));
    expect(useDocumentStore.getState().content).toBe(DOC);
    expect(host.querySelector(".diff-applied-label")).toBeNull();
    expect(button("Apply")).toBeTruthy();
    expect(toasts()).toContain("Hunk undone");
  });

  it("Reject marks the hunk rejected without touching the document", async () => {
    await render(ONE_HUNK);
    await click(button("Reject"));
    expect(host.querySelector(".diff-rejected-label")?.textContent).toBe("Rejected");
    expect(host.querySelector("button.diff-apply-btn")).toBeNull();
    expect(useDocumentStore.getState().content).toBe(DOC);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("explains a hunk whose lines are no longer in the document", async () => {
    useDocumentStore.setState({ content: "# Title\n\nsomething else\n" });
    await render(ONE_HUNK);
    await click(button("Apply"));
    await click(button("Yes"));
    expect(toasts()).toContain(
      "Patch not found: the document no longer contains the lines it replaces, so it may already be applied or edited. Reload the diff from the current text.",
    );
    expect(useDocumentStore.getState().content).toBe("# Title\n\nsomething else\n");
    expect(host.querySelector(".diff-applied-label")).toBeNull();
  });

  it("refuses a hunk that matches the document in more than one place", async () => {
    const twice = "alpha\nbeta\ngamma\n\nalpha\nbeta\ngamma\n";
    useDocumentStore.setState({ content: twice });
    await render(ONE_HUNK);
    await click(button("Apply"));
    await click(button("Yes"));
    expect(toasts()).toContain(
      "Patch anchor is ambiguous: those lines appear more than once. Add unchanged lines above and below the change so it matches one place.",
    );
    expect(useDocumentStore.getState().content).toBe(twice);
  });

  it("applies a hunk for another file through apply_file_patch, from the open document's folder", async () => {
    invokeMock.mockImplementation(async (cmd) =>
      cmd === "apply_file_patch" ? "/docs/notes/other.md" : undefined,
    );
    await render(FILE_HUNK);
    await click(button("Apply"));
    expect(host.querySelector(".diff-confirm-label")?.textContent).toBe(
      "Apply to notes/other.md?",
    );
    await click(button("Yes"));
    expect(invokeMock).toHaveBeenCalledWith("apply_file_patch", {
      baseDir: "/docs",
      target: "notes/other.md",
      find: "old",
      replace: "new",
    });
    expect(toasts()).toContain("Hunk applied to other.md");
    expect(useDocumentStore.getState().content).toBe(DOC);
    expect(host.querySelector(".diff-applied-label")).not.toBeNull();
  });

  it("reports a refused file patch and keeps the hunk actionable", async () => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "apply_file_patch") throw new Error("target escapes the folder");
      return undefined;
    });
    await render(FILE_HUNK);
    await click(button("Apply"));
    await click(button("Yes"));
    expect(toasts()).toContain(
      "Apply failed: target escapes the folder. Reload the diff from the current text, then apply again.",
    );
    expect(host.querySelector(".diff-applied-label")).toBeNull();
    expect(button("Apply").disabled).toBe(false);
  });

  it("will not patch another file when no document is open to locate it from", async () => {
    useDocumentStore.setState({ path: null });
    await render(FILE_HUNK);
    await click(button("Apply"));
    await click(button("Yes"));
    expect(toasts()).toContain(
      "Open a document first: the patch names its file relative to the open one. Open the document, then apply again.",
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("copies the hunk as unified-diff text", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await render(ONE_HUNK);
    await click(button("Copy"));
    expect(writeText).toHaveBeenCalledWith(ONE_HUNK);
    expect(button("Copied")).toBeTruthy();
    writeText.mockRestore();
  });

  it("Copy all puts every hunk on the clipboard, one after another", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await render(TWO_HUNKS);
    await click(button("Copy all", host.querySelector(".diff-hunk") as HTMLElement));
    expect(writeText).toHaveBeenCalledWith(TWO_HUNKS);
    expect(button("Copied all")).toBeTruthy();
    writeText.mockRestore();
  });

  it("says why when the clipboard refuses a copy, and claims no copy", async () => {
    // A refused copy used to do nothing at all.
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("NotAllowedError: write not allowed"));
    await render(TWO_HUNKS);
    const first = host.querySelector(".diff-hunk") as HTMLElement;
    await click(button("Copy", first));
    await click(button("Copy all", first));
    expect(host.textContent).not.toContain("Copied");
    const why =
      "Couldn't copy to the clipboard: NotAllowedError: write not allowed. Click the window to focus it, then copy again.";
    expect(toasts()).toEqual([why, why]);
    writeText.mockRestore();
  });

  it("will not undo a hunk whose added text was edited since, and keeps it applied", async () => {
    await render(ONE_HUNK);
    await click(button("Apply"));
    await click(button("Yes"));
    invokeMock.mockClear();
    // The reader changed the applied line by hand.
    act(() =>
      useDocumentStore.getState().setContent("# Title\n\nalpha\nBeta!\ngamma\n"),
    );
    await click(button("Undo"));
    expect(toasts()).toContain(
      "Undo failed: the text this hunk added is no longer in the document, so it may already be undone or edited. Undo it by hand, or reload the diff.",
    );
    expect(useDocumentStore.getState().content).toBe(
      "# Title\n\nalpha\nBeta!\ngamma\n",
    );
    expect(host.querySelector(".diff-applied-label")?.textContent).toBe("Applied");
    expect(invokeMock).not.toHaveBeenCalledWith(
      "write_markdown_file",
      expect.anything(),
    );
  });

  it("shows the highlighted hunk once highlighting is ready, and the plain text if it fails", async () => {
    const { highlightCode } = await import("../../lib/shiki");
    vi.mocked(highlightCode)
      .mockResolvedValueOnce('<pre class="shiki"><code>lit</code></pre>')
      .mockRejectedValueOnce(new Error("no grammar"));
    await render(TWO_HUNKS);
    const [first, second] = [...host.querySelectorAll(".diff-hunk")];
    expect(first?.querySelector("pre.shiki")?.textContent).toBe("lit");
    expect(first?.querySelector("pre.code-plain")).toBeNull();
    expect(second?.querySelector("pre.code-plain")?.textContent).toBe(
      "@@ -4,1 +4,1 @@\n-gamma\n+GAMMA",
    );
  });

  it("Alt+Y on a focused hunk opens the confirm prompt; Alt+N rejects", async () => {
    await render(TWO_HUNKS);
    const [first, second] = [...host.querySelectorAll<HTMLElement>(".diff-hunk")];
    act(() => first?.focus());
    await press({ key: "y", code: "KeyY", altKey: true });
    expect(first?.querySelector(".diff-confirm")).not.toBeNull();
    // The other hunk does not react to a shortcut aimed at the focused one.
    expect(second?.querySelector(".diff-confirm")).toBeNull();

    act(() => second?.focus());
    await press({ key: "n", code: "KeyN", altKey: true });
    expect(second?.querySelector(".diff-rejected-label")).not.toBeNull();
    expect(useDocumentStore.getState().content).toBe(DOC);
  });

  it("ignores Alt+Y when no hunk has focus, and Ctrl+Alt+Y on a focused one", async () => {
    await render(ONE_HUNK);
    await press({ key: "y", code: "KeyY", altKey: true });
    expect(host.querySelector(".diff-confirm")).toBeNull();
    act(() => host.querySelector<HTMLElement>(".diff-hunk")?.focus());
    await press({ key: "y", code: "KeyY", altKey: true, ctrlKey: true, metaKey: true });
    expect(host.querySelector(".diff-confirm")).toBeNull();
  });
});

describe("DiffBlock hunk shortcuts on macOS", () => {
  // keymap.ts reads the platform once at import, so load a fresh module
  // graph under a mac `navigator.platform` (as keymap.mac.test.ts does).
  it("Option+Y (key ¥) and Option+N (dead key) act on the focused hunk", async () => {
    vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel", userAgent: "" });
    vi.resetModules();
    try {
      const { DiffBlock: MacDiffBlock } = await import("./DiffBlock");
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        root.render(createElement(MacDiffBlock, { code: TWO_HUNKS }));
      });
      const [first, second] = [...host.querySelectorAll<HTMLElement>(".diff-hunk")];
      act(() => first?.focus());
      await act(async () => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "¥", code: "KeyY", altKey: true }),
        );
      });
      expect(first?.querySelector(".diff-confirm")).not.toBeNull();

      act(() => second?.focus());
      await act(async () => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Dead", code: "KeyN", altKey: true }),
        );
      });
      expect(second?.querySelector(".diff-rejected-label")).not.toBeNull();
      act(() => root.unmount());
      host.remove();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
