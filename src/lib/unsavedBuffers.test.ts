import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
const checkMock = vi.fn();
const askMock = vi.fn();
const relaunchMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: (...args: unknown[]) => askMock(...args),
  save: vi.fn(),
  message: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: () => checkMock() }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: () => relaunchMock() }));
vi.mock("../store/recentStore", () => ({
  isMissingFileError: () => false,
  useRecentStore: { getState: () => ({ add: vi.fn(), remove: vi.fn() }) },
}));

import { RECOVERED_VERSION, type Tab, useDocumentStore } from "../store/documentStore";
import { makeTab } from "./test-fixtures";
import {
  BUFFERS_KEY,
  collectBuffers,
  discardBuffers,
  flushBuffers,
  MAX_BUFFER_CHARS,
  readBuffers,
  restoreBuffers,
  restoreMessage,
  startKeepingBuffers,
  writeBuffers,
} from "./unsavedBuffers";
import { checkForUpdates } from "./updater";

const tab = makeTab;

function reset() {
  useDocumentStore.setState({
    path: null,
    fileName: "",
    content: "",
    diskContent: "",
    isDirty: false,
    externalChange: false,
    pendingDisk: null,
    diskVersion: null,
    pendingVersion: null,
    missing: false,
    error: null,
    tabs: [],
    activeId: null,
  });
}

/** Disk files the mocked `read_markdown_file` serves. */
let disk: Record<string, string> = {};

beforeEach(() => {
  reset();
  disk = {};
  invokeMock.mockReset();
  checkMock.mockReset();
  askMock.mockReset();
  relaunchMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string, args: { path?: string }) => {
    if (cmd === "read_markdown_file") {
      const path = args.path as string;
      if (!(path in disk)) throw new Error("No such file or directory (os error 2)");
      return {
        path,
        file_name: path.split("/").pop(),
        content: disk[path],
        size: disk[path].length,
        version: "v1",
      };
    }
    return undefined;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const openPath = (p: string) => useDocumentStore.getState().openPath(p);

describe("collectBuffers", () => {
  it("keeps only dirty tabs, the active one from the live mirror", () => {
    useDocumentStore.setState({
      tabs: [tab("a"), tab("b", { isDirty: true, content: "b2" })],
      activeId: "a",
      path: "/d/a.md",
      fileName: "a.md",
      content: "a2",
      diskContent: "x",
      isDirty: true,
    });
    expect(collectBuffers(useDocumentStore.getState())).toEqual([
      { path: "/d/a.md", fileName: "a.md", content: "a2", base: "x" },
      { path: "/d/b.md", fileName: "b.md", content: "b2", base: "x" },
    ]);
  });

  it("skips a document past the size limit", () => {
    const big = "y".repeat(MAX_BUFFER_CHARS + 1);
    useDocumentStore.setState({
      tabs: [
        tab("a", { isDirty: true, content: big }),
        tab("b", { isDirty: true, content: "b2" }),
      ],
      activeId: null,
    });
    expect(collectBuffers(useDocumentStore.getState()).map((b) => b.path)).toEqual([
      "/d/b.md",
    ]);
  });
});

describe("readBuffers", () => {
  it("reads what was written and skips damaged entries", () => {
    writeBuffers([{ path: "/d/a.md", fileName: "a.md", content: "a2", base: "x" }]);
    expect(readBuffers()).toHaveLength(1);
    localStorage.setItem(
      BUFFERS_KEY,
      JSON.stringify({
        buffers: [
          { path: "/d/a.md", fileName: "a.md", content: "a2", base: "x" },
          { path: "/d/a.md", fileName: "a.md", content: "dup", base: "x" },
          { path: 3 },
          null,
        ],
      }),
    );
    expect(readBuffers().map((b) => b.content)).toEqual(["a2"]);
    localStorage.setItem(BUFFERS_KEY, "{not json");
    expect(readBuffers()).toEqual([]);
    writeBuffers([]);
    expect(localStorage.getItem(BUFFERS_KEY)).toBeNull();
  });
});

describe("writeBuffers", () => {
  it("reports whether the write happened", () => {
    const b = [{ path: "/d/a.md", fileName: "a.md", content: "a2", base: "x" }];
    expect(writeBuffers(b)).toBe(true);
    expect(writeBuffers([])).toBe(true);
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(writeBuffers(b)).toBe(false);
    expect(writeBuffers(b)).toBe(true);
    setItem.mockRestore();
    vi.stubGlobal("localStorage", undefined);
    expect(writeBuffers(b)).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("startKeepingBuffers", () => {
  it("leaves existing buffers unchanged when closing an unknown document", () => {
    useDocumentStore.setState({
      tabs: [
        tab("a", { isDirty: true, content: "a edited" }),
        tab("b", { isDirty: true, content: "b edited" }),
      ],
      activeId: null,
    });
    const keeper = startKeepingBuffers();
    flushBuffers();
    const before = readBuffers();
    expect(before).toEqual([
      { path: "/d/a.md", fileName: "a.md", content: "a edited", base: "x" },
      { path: "/d/b.md", fileName: "b.md", content: "b edited", base: "x" },
    ]);

    useDocumentStore.getState().closeTab("unknown");
    flushBuffers();
    expect(readBuffers()).toEqual(before);
    keeper.stop();
  });

  it("writes unsaved text after a pause, and flushes on demand", async () => {
    vi.useFakeTimers();
    disk["/d/a.md"] = "hello";
    await openPath("/d/a.md");
    const k = startKeepingBuffers();
    useDocumentStore.getState().setContent("hello world");
    expect(readBuffers()).toEqual([]);
    vi.advanceTimersByTime(600);
    expect(readBuffers()).toEqual([
      { path: "/d/a.md", fileName: "a.md", content: "hello world", base: "hello" },
    ]);
    useDocumentStore.getState().setContent("hello again");
    flushBuffers();
    expect(readBuffers()[0].content).toBe("hello again");
    // Back to the disk text: nothing unsaved, nothing kept.
    useDocumentStore.getState().setContent("hello");
    vi.advanceTimersByTime(600);
    expect(localStorage.getItem(BUFFERS_KEY)).toBeNull();
    k.stop();
  });

  it("a store change that leaves the text as it was writes nothing", async () => {
    vi.useFakeTimers();
    disk["/d/a.md"] = "hello";
    await openPath("/d/a.md");
    const k = startKeepingBuffers();
    useDocumentStore.getState().setContent("hello world");
    flushBuffers();
    const setItem = vi.spyOn(localStorage, "setItem");
    // Nor is the text turned into JSON to find that out: that was twice the
    // document's size in work after every pause in typing.
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      // View mode, loading: the store changes, the unsaved text does not.
      useDocumentStore.setState({ isLoading: true });
      vi.advanceTimersByTime(600);
      useDocumentStore.setState({ isLoading: false });
      flushBuffers();
      expect(setItem).not.toHaveBeenCalled();
      expect(stringify).not.toHaveBeenCalled();
      // The same text typed again, as a new string, is still the same text.
      useDocumentStore.setState({ content: ["hello", "world"].join(" ") });
      flushBuffers();
      expect(setItem).not.toHaveBeenCalled();
      useDocumentStore.getState().setContent("hello there");
      flushBuffers();
      expect(setItem).toHaveBeenCalledTimes(1);
      expect(stringify).toHaveBeenCalledTimes(1);
    } finally {
      stringify.mockRestore();
      setItem.mockRestore();
      k.stop();
    }
    expect(readBuffers()[0].content).toBe("hello there");
  });

  it("changing one buffer leaves the other untouched", async () => {
    vi.useFakeTimers();
    disk["/d/a.md"] = "a disk";
    disk["/d/b.md"] = "b disk";
    await openPath("/d/a.md");
    await openPath("/d/b.md");
    const idOf = (p: string) =>
      useDocumentStore.getState().tabs.find((t) => t.path === p)?.id as string;
    const k = startKeepingBuffers();

    // Edit b (the active tab): a stays clean and is not kept.
    useDocumentStore.getState().setContent("b edited");
    flushBuffers();
    expect(readBuffers()).toEqual([
      { path: "/d/b.md", fileName: "b.md", content: "b edited", base: "b disk" },
    ]);
    const a = () =>
      useDocumentStore.getState().tabs.find((t) => t.path === "/d/a.md") as Tab;
    expect(a().content).toBe("a disk");
    expect(a().isDirty).toBe(false);

    // Edit a next: b keeps its own text, and each is kept under its own path.
    useDocumentStore.getState().switchTab(idOf("/d/a.md"));
    useDocumentStore.getState().setContent("a edited");
    flushBuffers();
    expect(readBuffers()).toEqual([
      { path: "/d/a.md", fileName: "a.md", content: "a edited", base: "a disk" },
      { path: "/d/b.md", fileName: "b.md", content: "b edited", base: "b disk" },
    ]);

    // Undo a's edit: only a's kept text goes; b's stays.
    useDocumentStore.getState().setContent("a disk");
    flushBuffers();
    expect(readBuffers()).toEqual([
      { path: "/d/b.md", fileName: "b.md", content: "b edited", base: "b disk" },
    ]);
    const b = useDocumentStore.getState().tabs.find((t) => t.path === "/d/b.md") as Tab;
    expect(b.content).toBe("b edited");
    expect(b.isDirty).toBe(true);
    k.stop();
  });

  it("a failed write is not taken as done: the flush before a relaunch retries it", async () => {
    vi.useFakeTimers();
    disk["/d/a.md"] = "hello";
    await openPath("/d/a.md");
    const k = startKeepingBuffers();
    useDocumentStore.getState().setContent("edited");

    // The write fails (storage full, say): nothing is kept.
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    flushBuffers();
    expect(localStorage.getItem(BUFFERS_KEY)).toBeNull();

    // Storage works again: the next flush stores the text. The failure used
    // to be remembered as a write, and this flush was skipped.
    flushBuffers();
    expect(readBuffers()).toEqual([
      { path: "/d/a.md", fileName: "a.md", content: "edited", base: "hello" },
    ]);
    setItem.mockRestore();
    k.stop();
  });

  it("a failed debounced write is retried on the next change", async () => {
    vi.useFakeTimers();
    disk["/d/a.md"] = "hello";
    await openPath("/d/a.md");
    const k = startKeepingBuffers();
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    useDocumentStore.getState().setContent("edited");
    vi.advanceTimersByTime(600);
    expect(localStorage.getItem(BUFFERS_KEY)).toBeNull();

    // Storage works again: the next edit's flush keeps the new text.
    setItem.mockRestore();
    useDocumentStore.getState().setContent("edited more");
    vi.advanceTimersByTime(600);
    expect(readBuffers()).toEqual([
      { path: "/d/a.md", fileName: "a.md", content: "edited more", base: "hello" },
    ]);
    k.stop();
  });

  it("retries a failed debounced write before the updater relaunches", async () => {
    vi.useFakeTimers();
    disk["/d/a.md"] = "hello";
    await openPath("/d/a.md");
    const k = startKeepingBuffers();
    const setItem = vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    useDocumentStore.getState().setContent("edited");
    vi.advanceTimersByTime(600);
    expect(readBuffers()).toEqual([]);

    const install = vi.fn().mockResolvedValue(undefined);
    checkMock.mockResolvedValue({ version: "1.2.3", downloadAndInstall: install });
    askMock.mockResolvedValue(true);
    let atRelaunch: ReturnType<typeof readBuffers> | undefined;
    relaunchMock.mockImplementation(() => {
      atRelaunch = readBuffers();
    });
    await checkForUpdates();
    expect(relaunchMock).toHaveBeenCalledOnce();
    expect(install).toHaveBeenCalledOnce();
    expect(install.mock.invocationCallOrder[0]).toBeLessThan(
      relaunchMock.mock.invocationCallOrder[0],
    );
    expect(atRelaunch).toEqual([
      { path: "/d/a.md", fileName: "a.md", content: "edited", base: "hello" },
    ]);
    expect(setItem).toHaveBeenCalledTimes(2);
    k.stop();
  });

  it("retries a failed removal on pagehide so stale edits are not restored", async () => {
    vi.useFakeTimers();
    disk["/d/a.md"] = "hello";
    await openPath("/d/a.md");
    const k = startKeepingBuffers();
    useDocumentStore.getState().setContent("edited");
    flushBuffers();
    const removeItem = vi
      .spyOn(localStorage, "removeItem")
      .mockImplementationOnce(() => {
        throw new DOMException("unavailable", "SecurityError");
      });
    useDocumentStore.getState().setContent("hello");
    vi.advanceTimersByTime(600);
    expect(readBuffers()).toHaveLength(1);

    globalThis.dispatchEvent(new Event("pagehide"));
    expect(readBuffers()).toEqual([]);
    expect(removeItem).toHaveBeenCalledTimes(2);
    k.stop();
  });

  it("discard forgets the kept text and keeps nothing more", async () => {
    vi.useFakeTimers();
    disk["/d/a.md"] = "hello";
    await openPath("/d/a.md");
    startKeepingBuffers();
    useDocumentStore.getState().setContent("edited");
    flushBuffers();
    expect(readBuffers()).toHaveLength(1);
    discardBuffers();
    expect(localStorage.getItem(BUFFERS_KEY)).toBeNull();
    useDocumentStore.getState().setContent("edited again");
    vi.advanceTimersByTime(600);
    flushBuffers();
    expect(localStorage.getItem(BUFFERS_KEY)).toBeNull();
  });
});

describe("restoreBuffers", () => {
  it("puts unsaved text back in its tab, unsaved, and keeps the active tab", async () => {
    disk["/d/a.md"] = "a disk";
    disk["/d/b.md"] = "b disk";
    await openPath("/d/a.md");
    const active = useDocumentStore.getState().activeId;
    writeBuffers([
      { path: "/d/b.md", fileName: "b.md", content: "b edited", base: "b disk" },
    ]);
    const r = await restoreBuffers(openPath);
    expect(r).toEqual({ restored: ["b.md"], recovered: [] });
    const s = useDocumentStore.getState();
    expect(s.activeId).toBe(active);
    const b = s.tabs.find((t) => t.path === "/d/b.md") as Tab;
    expect(b.content).toBe("b edited");
    expect(b.isDirty).toBe(true);
    expect(b.externalChange).toBe(false);
  });

  it("restores two documents each with its own text", async () => {
    disk["/d/a.md"] = "a disk";
    disk["/d/b.md"] = "b disk";
    writeBuffers([
      { path: "/d/a.md", fileName: "a.md", content: "a edited", base: "a disk" },
      { path: "/d/b.md", fileName: "b.md", content: "b edited", base: "b disk" },
    ]);
    const r = await restoreBuffers(openPath);
    expect(r.restored.sort()).toEqual(["a.md", "b.md"]);
    const tabs = useDocumentStore.getState().tabs;
    const content = (p: string) =>
      collectBuffers(useDocumentStore.getState()).find((x) => x.path === p)?.content;
    expect(tabs).toHaveLength(2);
    expect(content("/d/a.md")).toBe("a edited");
    expect(content("/d/b.md")).toBe("b edited");
    // Changing b afterwards does not touch a.
    const bId = tabs.find((t) => t.path === "/d/b.md")?.id as string;
    useDocumentStore.getState().switchTab(bId);
    useDocumentStore.getState().setContent("b again");
    expect(content("/d/a.md")).toBe("a edited");
    expect(
      collectBuffers(useDocumentStore.getState()).find((x) => x.path === "/d/b.md")
        ?.content,
    ).toBe("b again");
  });

  it("offers the disk text when the file changed since the edits began", async () => {
    disk["/d/a.md"] = "changed elsewhere";
    writeBuffers([
      { path: "/d/a.md", fileName: "a.md", content: "mine", base: "original" },
    ]);
    await restoreBuffers(openPath);
    const s = useDocumentStore.getState();
    expect(s.content).toBe("mine");
    expect(s.isDirty).toBe(true);
    expect(s.externalChange).toBe(true);
    expect(s.pendingDisk).toBe("changed elsewhere");
  });

  it("skips text that was saved after all, and keeps a gone file's text", async () => {
    disk["/d/a.md"] = "saved";
    writeBuffers([
      { path: "/d/a.md", fileName: "a.md", content: "saved", base: "old" },
      { path: "/d/gone.md", fileName: "gone.md", content: "kept", base: "" },
    ]);
    const r = await restoreBuffers(openPath);
    expect(r).toEqual({ restored: [], recovered: ["gone.md"] });
    const tabs = useDocumentStore.getState().tabs;
    expect(tabs.find((t) => t.path === "/d/a.md")?.isDirty).toBe(false);
    expect(tabs.find((t) => t.path === "/d/gone.md")?.content).toBe("kept");
    expect(useDocumentStore.getState().error).toBeNull();
  });

  it("opens the text of a file that cannot be opened in a tab of its own", async () => {
    // It was reported and dropped: the unsaved text was gone.
    disk["/d/a.md"] = "a disk";
    await openPath("/d/a.md");
    const active = useDocumentStore.getState().activeId;
    writeBuffers([
      { path: "/d/gone.md", fileName: "gone.md", content: "only copy", base: "old" },
    ]);
    const r = await restoreBuffers(openPath);
    expect(r).toEqual({ restored: [], recovered: ["gone.md"] });
    const s = useDocumentStore.getState();
    // The tab that was active stays active, and the error is cleared.
    expect(s.activeId).toBe(active);
    expect(s.error).toBeNull();
    const gone = s.tabs.find((t) => t.path === "/d/gone.md") as Tab;
    expect(gone.content).toBe("only copy");
    expect(gone.isDirty).toBe(true);
    // Flagged as gone: the banner offers Save As, and closing asks first.
    expect(gone.missing).toBe(true);
    expect(gone.diskVersion).toBe(RECOVERED_VERSION);
    // It is kept for the next launch too.
    expect(collectBuffers(s)).toContainEqual({
      path: "/d/gone.md",
      fileName: "gone.md",
      content: "only copy",
      base: "",
    });
    // Shown, it says so.
    useDocumentStore.getState().switchTab(gone.id);
    expect(useDocumentStore.getState().missing).toBe(true);
    expect(useDocumentStore.getState().content).toBe("only copy");
  });

  it("with no tab open, the recovered text's tab is the one shown", async () => {
    writeBuffers([
      { path: "/d/gone.md", fileName: "gone.md", content: "only copy", base: "" },
    ]);
    await restoreBuffers(openPath);
    const s = useDocumentStore.getState();
    expect(s.tabs).toHaveLength(1);
    expect(s.path).toBe("/d/gone.md");
    expect(s.content).toBe("only copy");
    expect(s.missing).toBe(true);
    expect(s.isDirty).toBe(true);
  });

  it("a save of a recovered tab over a file found there again is refused", async () => {
    writeBuffers([
      { path: "/d/back.md", fileName: "back.md", content: "mine", base: "" },
    ]);
    await restoreBuffers(openPath);
    // The file is back (a sync client restored it), with other text.
    disk["/d/back.md"] = "theirs";
    useDocumentStore.getState().handleDiskUpdate("theirs", "v1");
    const s = useDocumentStore.getState();
    expect(s.missing).toBe(false);
    expect(s.externalChange).toBe(true);
    expect(s.pendingDisk).toBe("theirs");
    // A save names the recovered version, which no read matches.
    invokeMock.mockClear();
    await useDocumentStore.getState().save();
    const write = invokeMock.mock.calls.find((c) => c[0] === "write_markdown_file");
    expect(write?.[1]).toMatchObject({
      path: "/d/back.md",
      expected: RECOVERED_VERSION,
    });
  });
});

describe("restoreMessage", () => {
  it("says what came back and what did not, once", () => {
    expect(restoreMessage({ restored: [], recovered: [] })).toBeNull();
    expect(restoreMessage({ restored: ["a.md"], recovered: [] })).toEqual({
      kind: "info",
      text: 'Restored unsaved changes to "a.md"',
    });
    const m = restoreMessage({ restored: ["a.md"], recovered: ["1", "2", "3", "4"] });
    expect(m?.kind).toBe("error");
    expect(m?.text).toContain("Save As");
    expect(m?.text).toContain('"1", "2", "3" and 1 more');
    expect(m?.text).toContain('Restored unsaved changes to "a.md"');
  });
});
