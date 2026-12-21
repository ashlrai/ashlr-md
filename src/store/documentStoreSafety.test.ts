import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const askMock = vi.fn();
const pickMock = vi.fn();
const messageMock = vi.fn();
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: (...args: unknown[]) => askMock(...args),
  save: (...args: unknown[]) => pickMock(...args),
  message: (...args: unknown[]) => messageMock(...args),
}));

vi.mock("./recentStore", async (importOriginal) => ({
  isMissingFileError: (await importOriginal<typeof import("./recentStore")>())
    .isMissingFileError,
  useRecentStore: { getState: () => ({ add: vi.fn(), remove: vi.fn() }) },
}));

import { useDocumentStore } from "./documentStore";
import { useToastStore } from "./toastStore";

// Behavior a user relies on to never lose text: closing, Save As and "keep
// mine" never drop edits when a dialog or the disk fails.

const settle = () => new Promise((r) => setTimeout(r, 0));
const store = () => useDocumentStore.getState();

function disk(files: Record<string, string>) {
  invokeMock.mockImplementation(
    (cmd: string, args?: { path?: string; content?: string; expected?: string }) => {
      const p = args?.path ?? "";
      if (cmd === "read_markdown_file") {
        if (!(p in files))
          return Promise.reject("No such file or directory (os error 2)");
        return Promise.resolve({
          path: p,
          file_name: p.split("/").pop(),
          content: files[p],
          size: files[p].length,
          version: `v:${files[p]}`,
        });
      }
      if (cmd === "write_markdown_file") {
        files[p] = args?.content ?? "";
        return Promise.resolve(`v:${files[p]}`);
      }
      return Promise.resolve();
    },
  );
}

beforeEach(() => {
  invokeMock.mockReset();
  askMock.mockReset();
  pickMock.mockReset();
  messageMock.mockReset();
  useToastStore.setState({ toasts: [] });
  useDocumentStore.setState(useDocumentStore.getInitialState(), true);
});

describe("closing a tab with unsaved changes", () => {
  async function openDirty() {
    disk({ "/a.md": "v0" });
    await store().openPath("/a.md");
    store().setContent("edited");
    return store().activeId as string;
  }

  it("closes after the user agrees to discard", async () => {
    const id = await openDirty();
    askMock.mockResolvedValueOnce(true);
    store().closeTab(id);
    await settle();
    expect(String(askMock.mock.calls[0][0])).toContain("a.md");
    expect(store().tabs).toHaveLength(0);
  });

  it("keeps the tab and its edits when the user declines", async () => {
    const id = await openDirty();
    askMock.mockResolvedValueOnce(false);
    store().closeTab(id);
    await settle();
    expect(store().tabs).toHaveLength(1);
    expect(store().content).toBe("edited");
  });

  it("keeps the tab when the dialog itself fails", async () => {
    const id = await openDirty();
    askMock.mockRejectedValueOnce(new Error("no dialog"));
    store().closeTab(id);
    await settle();
    expect(store().tabs).toHaveLength(1);
    expect(store().content).toBe("edited");
  });

  it("closes a clean tab without asking", async () => {
    disk({ "/a.md": "v0" });
    await store().openPath("/a.md");
    store().close();
    expect(askMock).not.toHaveBeenCalled();
    expect(store().tabs).toHaveLength(0);
    expect(store().path).toBeNull();
  });

  it("close() with nothing open leaves an empty window", () => {
    expect(() => store().close()).not.toThrow();
    expect(store().path).toBeNull();
    expect(store().tabs).toEqual([]);
  });
});

describe("Save As", () => {
  it("says so when nothing is open", async () => {
    expect(await store().saveAs()).toBe("no document is open");
    expect(pickMock).not.toHaveBeenCalled();
  });

  it("reports a picker that fails, and changes nothing", async () => {
    disk({ "/a.md": "v0" });
    await store().openPath("/a.md");
    pickMock.mockRejectedValueOnce("picker crashed");
    expect(await store().saveAs()).toBe("picker crashed");
    expect(useToastStore.getState().toasts).toMatchObject([
      {
        kind: "error",
        message:
          "Couldn’t save: picker crashed. Your text is still open here. Retry Save As, or use File > Save to write it in place.",
      },
    ]);
    expect(store().path).toBe("/a.md");
  });

  it("reports a cancelled picker", async () => {
    disk({ "/a.md": "v0" });
    await store().openPath("/a.md");
    pickMock.mockResolvedValueOnce(null);
    expect(await store().saveAs()).toBe("cancelled");
  });

  it("keeps the other tab's unsaved changes when no dialog can ask", async () => {
    const files = { "/a.md": "a", "/b.md": "b" };
    disk(files);
    await store().openPath("/b.md");
    store().setContent("b edited");
    await store().openPath("/a.md");
    pickMock.mockResolvedValueOnce("/b.md");
    askMock.mockRejectedValueOnce(new Error("no dialog"));
    expect(await store().saveAs()).toBe("cancelled");
    expect(files["/b.md"]).toBe("b");
    expect(store().tabs).toHaveLength(2);
  });

  it("reports and toasts a write that fails, leaving the tab on its file", async () => {
    disk({ "/a.md": "v0" });
    await store().openPath("/a.md");
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "write_markdown_file"
        ? Promise.reject("disk is full")
        : Promise.resolve(),
    );
    pickMock.mockResolvedValueOnce("/kept/a.md");
    const err = await store().saveAs();
    expect(err).toContain("disk is full");
    expect(store().path).toBe("/a.md");
    expect(useToastStore.getState().toasts.some((t) => /save/i.test(t.message))).toBe(
      true,
    );
  });
});

describe("external changes the user has not been asked about", () => {
  it("accept and dismiss with nothing pending only clear the flag", async () => {
    disk({ "/a.md": "v0" });
    await store().openPath("/a.md");
    store().setContent("mine");
    useDocumentStore.setState({ externalChange: true });
    store().dismissExternalChange();
    expect(store().externalChange).toBe(false);
    expect(store().content).toBe("mine");
    expect(store().isDirty).toBe(true);

    useDocumentStore.setState({ externalChange: true });
    store().acceptExternalChange();
    expect(store().externalChange).toBe(false);
    expect(store().content).toBe("mine");
    expect(store().tabs[0].externalChange).toBe(false);
  });
});
