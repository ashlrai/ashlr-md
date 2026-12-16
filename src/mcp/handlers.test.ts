/**
 * handlers.test.ts — orchestration tests ensuring all handler modules
 * integrate correctly with bridge.ts.
 *
 * These tests verify that:
 *  1. Every mcp:// listener is registered when bridge mounts (handlers are wired)
 *  2. Each handler module's exported function is callable and registers the right event
 *  3. The bridge remains a thin wiring layer — no handler logic leaks back into it
 *
 * Handler behavior is exercised here through the registered event listeners,
 * including refusals, large documents, and preview lifecycle transitions.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── React mock — run useEffect synchronously ─────────────────────────────────

const effectCleanups: Array<() => void> = [];

vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  return {
    ...real,
    useEffect: (fn: () => unknown, _deps?: unknown[]) => {
      const cleanup = fn();
      if (typeof cleanup === "function") effectCleanups.push(cleanup as () => void);
    },
    useRef: (init: unknown) => ({ current: init }),
  };
});

// ─── Tauri core ───────────────────────────────────────────────────────────────

const invokeMock = vi.fn().mockResolvedValue(undefined);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

// ─── Tauri event listen ───────────────────────────────────────────────────────

type Payload = Record<string, unknown>;
type ListenerFn = (event: { payload: Payload }) => void | Promise<void>;
const listenHandlers = new Map<string, ListenerFn>();
const unlistenMock = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: ListenerFn) => {
    listenHandlers.set(event, handler);
    return Promise.resolve(unlistenMock);
  }),
}));

// ─── Store stubs ──────────────────────────────────────────────────────────────

vi.mock("../store/recentStore", () => ({
  isMissingFileError: (e: unknown) => /\(os error 2\)/.test(String(e)),
  useRecentStore: {
    getState: () => ({ recents: [], add: vi.fn(), remove: vi.fn() }),
    subscribe: vi.fn(() => vi.fn()),
  },
}));

vi.mock("../store/activityStore", () => ({
  MAX_FILES: 200,
  useActivityStore: {
    getState: () => ({ watchedDir: null, files: [] }),
    subscribe: vi.fn(() => vi.fn()),
  },
}));

vi.mock("../store/toastStore", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock("../store/sessionPersistenceStore", () => ({
  syncDocToSession: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../lib/export", () => ({
  exportPdf: vi.fn().mockResolvedValue(undefined),
  exportDocx: vi.fn().mockResolvedValue(undefined),
  exportHtml: vi.fn().mockResolvedValue(undefined),
  exportEpub: vi.fn().mockResolvedValue(undefined),
  buildStandaloneHtml: vi.fn(),
  buildStandaloneHtmlWithActiveTemplate: vi.fn(),
  cloneWithoutInjectedChrome: vi.fn((el: Element) => el),
}));

// ─── Import bridge after mocks ────────────────────────────────────────────────

import { useDocumentStore } from "../store/documentStore";
import { useReviewStore } from "../store/reviewStore";
import { useUiStore } from "../store/uiStore";
import { useMcpBridge } from "./bridge";
import editHandlersSrc from "./handlers/edit.ts?raw";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function mountBridge(): void {
  // biome-ignore lint/correctness/useHookAtTopLevel: test harness mounts the hook against a mocked React whose useEffect runs synchronously.
  useMcpBridge();
}

function resetStores(): void {
  useDocumentStore.setState({
    path: "/test.md",
    fileName: "test.md",
    content: "# Hello\n\nWorld.",
    diskContent: "# Hello\n\nWorld.",
    size: 20,
    isLoading: false,
    error: null,
    viewMode: "read",
    isDirty: false,
    externalChange: false,
    pendingDisk: null,
    reloadNonce: 0,
    tabs: [],
    activeId: null,
    pendingOps: [],
  });
  useUiStore.setState({ exportOpen: false, exportFormat: null, zenMode: false });
  useReviewStore.setState({ pending: null, draftComment: "" } as unknown as Parameters<
    typeof useReviewStore.setState
  >[0]);
}

beforeEach(() => {
  listenHandlers.clear();
  invokeMock.mockClear();
  unlistenMock.mockClear();
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === "read_markdown_file") {
      return Promise.resolve({
        path: "/opened.md",
        file_name: "opened.md",
        content: "# Opened",
        size: 8,
      });
    }
    return Promise.resolve(undefined);
  });
  resetStores();
});

afterEach(() => {
  for (const cleanup of effectCleanups.splice(0)) cleanup();
  vi.clearAllMocks();
});

// ════════════════════════════════════════════════════════════════════════════
// Wiring: every listener registered from handler modules
// ════════════════════════════════════════════════════════════════════════════

describe("handlers integration — bridge wires all handler modules", () => {
  it("registers every mcp:// event listener on mount", () => {
    mountBridge();

    const expected = [
      // conversation
      "mcp://open",
      "mcp://present",
      // review
      "mcp://review",
      // edit
      "mcp://set-content",
      "mcp://edit",
      "mcp://stream-edit",
      "mcp://stream-edit-apply",
      // export
      "mcp://export",
    ];

    for (const ev of expected) {
      expect(listenHandlers.has(ev), `listener for "${ev}" not registered`).toBe(true);
    }
    expect(listenHandlers.size).toBe(expected.length);
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Bridge push sync — Rust state sync on mount (not handler logic)
// ════════════════════════════════════════════════════════════════════════════

describe("handlers integration — bridge push sync", () => {
  it("calls mcp_sync_state on mount", () => {
    mountBridge();
    const syncCall = invokeMock.mock.calls.find((c) => c[0] === "mcp_sync_state");
    expect(syncCall).toBeDefined();
    expect(syncCall![1]).toMatchObject({ path: "/test.md" });
  });

  it("calls mcp_sync_vault on mount", () => {
    mountBridge();
    const vaultCall = invokeMock.mock.calls.find((c) => c[0] === "mcp_sync_vault");
    expect(vaultCall).toBeDefined();
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Smoke tests: each handler responds correctly (handler modules are callable)
// ════════════════════════════════════════════════════════════════════════════

async function fireEvent(eventName: string, payload: Payload): Promise<void> {
  const handler = listenHandlers.get(eventName);
  if (!handler) throw new Error(`No listener for "${eventName}"`);
  await handler({ payload });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("handlers integration — smoke tests per module", () => {
  // export module
  it("export handler: opens dialog for pdf format", async () => {
    useDocumentStore.setState({ path: "/doc.md" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    await fireEvent("mcp://export", { format: "pdf" });
    expect(useUiStore.getState().exportOpen).toBe(true);
  });

  it("export handler: writes to outputPath without the dialog", async () => {
    const { exportHtml, exportDocx } = await import("../lib/export");
    useDocumentStore.setState({ path: "/doc.md", fileName: "doc.md" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    await fireEvent("mcp://export", { format: "html", outputPath: "/out/doc.html" });
    expect(vi.mocked(exportHtml)).toHaveBeenCalledWith("doc", "/out/doc.html", {
      newFile: false,
    });
    await fireEvent("mcp://export", { format: "docx", outputPath: "/out/doc.docx" });
    expect(vi.mocked(exportDocx)).toHaveBeenCalledWith("doc", "/out/doc.docx", {
      newFile: false,
    });
    expect(useUiStore.getState().exportOpen).toBe(false);
  });

  it("export handler: overwrite false asks for a write that replaces nothing", async () => {
    // The agent's existence check came before the write, and a file put
    // there in between was replaced.
    const { exportEpub } = await import("../lib/export");
    useDocumentStore.setState({ path: "/doc.md", fileName: "doc.md" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    await fireEvent("mcp://export", {
      format: "epub",
      outputPath: "/out/doc.epub",
      overwrite: false,
    });
    expect(vi.mocked(exportEpub)).toHaveBeenCalledWith("doc", "/out/doc.epub", {
      newFile: true,
    });
  });

  it("export handler: with no document open names open_file as the next step", async () => {
    useDocumentStore.setState({ path: null } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    invokeMock.mockClear();
    await fireEvent("mcp://export", {
      editId: "export_0",
      format: "html",
      outputPath: "/out/doc.html",
    });
    expect(invokeMock).toHaveBeenCalledWith("mcp_edit_result", {
      editId: "export_0",
      ok: false,
      replaced: 0,
      error:
        'No document is open to export. Call open_file with the document\'s `path` and mode "read", then retry.',
    });
  });

  it("export handler: reports a headless export's outcome to the waiting request", async () => {
    const { exportHtml } = await import("../lib/export");
    useDocumentStore.setState({ path: "/doc.md", fileName: "doc.md" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    invokeMock.mockClear();
    await fireEvent("mcp://export", {
      editId: "export_1",
      format: "html",
      outputPath: "/out/doc.html",
    });
    expect(invokeMock).toHaveBeenCalledWith("mcp_edit_result", {
      editId: "export_1",
      ok: true,
      replaced: 1,
      error: null,
    });

    vi.mocked(exportHtml).mockRejectedValueOnce(
      "Switch to Read view before exporting.",
    );
    invokeMock.mockClear();
    await fireEvent("mcp://export", {
      editId: "export_2",
      format: "html",
      outputPath: "/out/doc.html",
    });
    expect(invokeMock).toHaveBeenCalledWith("mcp_edit_result", {
      editId: "export_2",
      ok: false,
      replaced: 0,
      // The app's own message names a toggle the agent cannot click; the
      // agent is told the call that switches the view.
      error:
        'Export failed in the app: the document is not in Read view, which a headless export renders. Call open_file with its path and mode "read", then retry.',
    });

    vi.mocked(exportHtml).mockRejectedValueOnce("Disk full");
    invokeMock.mockClear();
    await fireEvent("mcp://export", {
      editId: "export_2b",
      format: "html",
      outputPath: "/out/doc.html",
    });
    expect(invokeMock).toHaveBeenCalledWith("mcp_edit_result", {
      editId: "export_2b",
      ok: false,
      replaced: 0,
      error: "Export failed in the app: Disk full",
    });

    useDocumentStore.setState({ path: null } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    invokeMock.mockClear();
    await fireEvent("mcp://export", {
      editId: "export_3",
      format: "html",
      outputPath: "/out/doc.html",
    });
    expect(invokeMock).toHaveBeenCalledWith(
      "mcp_edit_result",
      expect.objectContaining({ editId: "export_3", ok: false }),
    );
  });

  // edit module
  it("edit handler: applies find/replace to live document", async () => {
    useDocumentStore.setState({ path: "/doc.md", content: "hello world" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    invokeMock.mockClear();
    invokeMock.mockImplementation(() => Promise.resolve(undefined));
    await fireEvent("mcp://edit", {
      editId: "e1",
      find: "hello world",
      replace: "hi earth",
    });
    expect(useDocumentStore.getState().content).toBe("hi earth");
    const result = invokeMock.mock.calls.find((c) => c[0] === "mcp_edit_result");
    expect(result![1]).toMatchObject({ ok: true });
  });

  // review module
  it("review handler: registers review in store", async () => {
    mountBridge();
    await fireEvent("mcp://review", {
      reviewId: "rev1",
      path: "/plan.md",
      content: null,
      timeoutMs: 30000,
    });
    expect(useReviewStore.getState().pending?.reviewId).toBe("rev1");
  });

  // conversation module
  it("conversation handler: mcp://open invokes read_markdown_file", async () => {
    mountBridge();
    invokeMock.mockClear();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "read_markdown_file")
        return Promise.resolve({
          path: "/new.md",
          file_name: "new.md",
          content: "hi",
          size: 2,
        });
      return Promise.resolve(undefined);
    });
    await fireEvent("mcp://open", { path: "/new.md" });
    const call = invokeMock.mock.calls.find((c) => c[0] === "read_markdown_file");
    expect(call).toBeDefined();
  });

  it("conversation handler: mcp://present enters zen mode when doc is open", async () => {
    useDocumentStore.setState({ path: "/doc.md" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    await fireEvent("mcp://present", { path: null });
    expect(useUiStore.getState().zenMode).toBe(true);
  });

  it("conversation handler: a thrown open failure reaches the agent in plain words", async () => {
    // A raw "Permission denied (os error 13)" used to be the whole answer;
    // the agent now gets why in plain words and what to do next.
    const original = useDocumentStore.getState().openPath;
    useDocumentStore.setState({
      openPath: () =>
        Promise.reject(
          "Could not read /n.md: Permission denied (os error 13)",
        ) as Promise<string | null>,
    } as unknown as Parameters<typeof useDocumentStore.setState>[0]);
    mountBridge();
    try {
      await fireEvent("mcp://open", { editId: "o1", path: "/n.md" });
    } finally {
      useDocumentStore.setState({ openPath: original });
    }
    const call = invokeMock.mock.calls.find((c) => c[0] === "mcp_edit_result");
    expect(call).toBeDefined();
    const reply = call![1] as { editId: string; ok: boolean; error: string };
    expect(reply.editId).toBe("o1");
    expect(reply.ok).toBe(false);
    expect(reply.error).toContain("Opening /n.md failed in app");
    expect(reply.error).toContain("you do not have permission");
    expect(reply.error).toContain("chmod");
  });
});

// ════════════════════════════════════════════════════════════════════════════
// An edit that asked to be saved reports a failed save
// ════════════════════════════════════════════════════════════════════════════

describe("handlers integration — edits with save: true", () => {
  function failWrites(): void {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "write_markdown_file"
        ? Promise.reject("Permission denied")
        : Promise.resolve(undefined),
    );
  }

  function reply(cmd: string): Record<string, unknown> {
    const call = invokeMock.mock.calls.find((c) => c[0] === cmd);
    expect(call).toBeDefined();
    return call![1] as Record<string, unknown>;
  }

  beforeEach(() => {
    useDocumentStore.setState({
      path: "/doc.md",
      content: "hello world",
      diskContent: "hello world",
    } as Parameters<typeof useDocumentStore.setState>[0]);
    mountBridge();
    invokeMock.mockClear();
    invokeMock.mockImplementation(() => Promise.resolve(undefined));
  });

  it("edit: a successful save is reported as ok", async () => {
    await fireEvent("mcp://edit", {
      editId: "e1",
      find: "hello",
      replace: "hi",
      save: true,
    });
    expect(invokeMock.mock.calls.some((c) => c[0] === "write_markdown_file")).toBe(
      true,
    );
    expect(reply("mcp_edit_result")).toMatchObject({ ok: true, replaced: 1 });
  });

  it("edit: a failed save is not reported as ok", async () => {
    failWrites();
    await fireEvent("mcp://edit", {
      editId: "e1",
      find: "hello",
      replace: "hi",
      save: true,
    });
    // The edit itself is applied to the open document; only the save failed.
    expect(useDocumentStore.getState().content).toBe("hi world");
    const r = reply("mcp_edit_result");
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("not saved");
    expect(String(r.error)).toContain("Permission denied");
  });

  it("edit, stream-edit and stream-edit-apply: a buffer with no file is refused", async () => {
    // The app opens only files, so a state with no path is the welcome
    // screen whatever its buffer holds. The edits refused it only when the
    // buffer was also empty, so an edit was applied out of sight and, with
    // `save: true`, reported as "applied but not saved".
    const want = "No document is open in Ashlr MD; open one first (open_file).";
    useDocumentStore.setState({ path: null, content: "hello world" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    for (const save of [false, true]) {
      invokeMock.mockClear();
      await fireEvent("mcp://edit", {
        editId: "e1",
        find: "hello",
        replace: "hi",
        save,
      });
      expect(reply("mcp_edit_result")).toMatchObject({
        editId: "e1",
        ok: false,
        replaced: 0,
        error: want,
      });
    }
    for (const preview of [true, false]) {
      invokeMock.mockClear();
      await fireEvent("mcp://stream-edit", {
        editId: "s1",
        find: "hello",
        replace: "hi",
        preview,
        previewLines: 5,
      });
      expect(reply("mcp_stream_edit_preview")).toMatchObject({
        ok: false,
        error: want,
      });
    }
    invokeMock.mockClear();
    await fireEvent("mcp://stream-edit-apply", {
      editId: "a1",
      find: "hello",
      replace: "hi",
      save: true,
    });
    expect(reply("mcp_stream_edit_apply_result")).toMatchObject({
      ok: false,
      replaced: 0,
      error: want,
    });
    expect(useDocumentStore.getState().content).toBe("hello world");
    expect(invokeMock.mock.calls.some((c) => c[0] === "write_markdown_file")).toBe(
      false,
    );
  });

  it("edit: with no document open says so, not that `find` is missing", async () => {
    useDocumentStore.setState({ path: null, content: "" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    await fireEvent("mcp://edit", { editId: "e1", find: "hello", replace: "hi" });
    const r = reply("mcp_edit_result");
    expect(r).toMatchObject({ editId: "e1", ok: false, replaced: 0 });
    expect(r.error).toBe(
      "No document is open in Ashlr MD; open one first (open_file).",
    );
  });

  it("stream-edit and stream-edit-apply: with no document open say so", async () => {
    // Both used to answer "`find` string not found in the document.", as
    // edit did, which sent the agent looking for its text.
    useDocumentStore.setState({ path: null, content: "" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    for (const preview of [true, false]) {
      invokeMock.mockClear();
      await fireEvent("mcp://stream-edit", {
        editId: "s1",
        find: "hello",
        replace: "hi",
        preview,
        previewLines: 5,
      });
      const r = reply("mcp_stream_edit_preview");
      expect(r).toMatchObject({ editId: "s1", ok: false });
      // Nothing was searched, so no count is sent (it used to be a made-up 0).
      expect(r).not.toHaveProperty("matchCount");
      expect(r.error).toBe(
        "No document is open in Ashlr MD; open one first (open_file).",
      );
    }
    invokeMock.mockClear();
    await fireEvent("mcp://stream-edit-apply", {
      editId: "a1",
      find: "hello",
      replace: "hi",
      save: true,
    });
    const r = reply("mcp_stream_edit_apply_result");
    expect(r).toMatchObject({ editId: "a1", ok: false, replaced: 0 });
    expect(r.error).toBe(
      "No document is open in Ashlr MD; open one first (open_file).",
    );
    expect(useDocumentStore.getState().content).toBe("");
    expect(invokeMock.mock.calls.some((c) => c[0] === "write_markdown_file")).toBe(
      false,
    );
  });

  it("stream-edit and stream-edit-apply: another path names open_file", async () => {
    // The mismatch message used to stop at "is not the currently open
    // document." with no next step.
    const want =
      "Path mismatch: '/other.md' is not the currently open document. Open it first with open_file.";
    const before = useDocumentStore.getState().content;
    invokeMock.mockClear();
    await fireEvent("mcp://stream-edit", {
      editId: "p1",
      path: "/other.md",
      find: "Hello",
      replace: "Hi",
      preview: true,
      previewLines: 5,
    });
    expect(reply("mcp_stream_edit_preview")).toMatchObject({ ok: false, error: want });
    invokeMock.mockClear();
    await fireEvent("mcp://stream-edit-apply", {
      editId: "p2",
      path: "/other.md",
      find: "Hello",
      replace: "Hi",
    });
    expect(reply("mcp_stream_edit_apply_result")).toMatchObject({
      ok: false,
      error: want,
    });
    expect(useDocumentStore.getState().content).toBe(before);
  });

  it("set-content: reports the replaced content as ok", async () => {
    await fireEvent("mcp://set-content", { editId: "c1", content: "new body" });
    expect(useDocumentStore.getState().content).toBe("new body");
    expect(reply("mcp_edit_result")).toMatchObject({ editId: "c1", ok: true });
  });

  it("set-content: a CRLF document keeps its line breaks and byte order mark", async () => {
    // The agent writes LF with no mark: replacing a CRLF file changed every
    // line of it on save and dropped its mark.
    const set = (content: string) =>
      useDocumentStore.setState({ content } as Parameters<
        typeof useDocumentStore.setState
      >[0]);
    set("\uFEFF# A\r\n\r\nold\r\n");
    await fireEvent("mcp://set-content", { editId: "c1", content: "# B\n\nnew\n" });
    expect(useDocumentStore.getState().content).toBe("\uFEFF# B\r\n\r\nnew\r\n");
    // Content with line breaks of its own, and a mixed or LF document, are
    // written as given.
    set("# A\r\n");
    await fireEvent("mcp://set-content", { editId: "c2", content: "x\r\ny\nz" });
    expect(useDocumentStore.getState().content).toBe("x\r\ny\nz");
    set("a\r\nb\nc");
    await fireEvent("mcp://set-content", { editId: "c3", content: "x\ny" });
    expect(useDocumentStore.getState().content).toBe("x\ny");
  });

  it("set-content: a successful save is reported as ok", async () => {
    await fireEvent("mcp://set-content", { editId: "c1", content: "new", save: true });
    expect(invokeMock.mock.calls.some((c) => c[0] === "write_markdown_file")).toBe(
      true,
    );
    expect(reply("mcp_edit_result")).toMatchObject({ editId: "c1", ok: true });
  });

  it("set-content: a failed save is not reported as ok", async () => {
    failWrites();
    await fireEvent("mcp://set-content", { editId: "c1", content: "new", save: true });
    expect(useDocumentStore.getState().content).toBe("new");
    const r = reply("mcp_edit_result");
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("not saved");
    expect(String(r.error)).toContain("Permission denied");
  });

  it("set-content: with no document open it is refused, not applied unseen", async () => {
    // The window shows its welcome screen with no document: the content would
    // go into a buffer nobody can see, and the agent was told ok.
    useDocumentStore.setState({ path: null, content: "" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    for (const save of [false, true]) {
      invokeMock.mockClear();
      await fireEvent("mcp://set-content", { editId: "c1", content: "new", save });
      const r = reply("mcp_edit_result");
      expect(r).toMatchObject({ editId: "c1", ok: false, replaced: 0 });
      expect(String(r.error)).toContain("No document is open");
      expect(useDocumentStore.getState().content).toBe("");
      expect(invokeMock.mock.calls.some((c) => c[0] === "write_markdown_file")).toBe(
        false,
      );
    }
  });

  it("edit: a reply that fails to send is not followed by a contradicting one", async () => {
    // The edit was applied; a second "Edit failed" reply would tell the agent
    // it was not, and a retry would apply it twice.
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "mcp_edit_result"
        ? Promise.reject("window closing")
        : Promise.resolve(undefined),
    );
    await fireEvent("mcp://edit", { editId: "e1", find: "hello", replace: "hi" });
    expect(useDocumentStore.getState().content).toBe("hi world");
    const replies = invokeMock.mock.calls.filter((c) => c[0] === "mcp_edit_result");
    expect(replies).toHaveLength(1);
    expect(replies[0][1]).toMatchObject({ editId: "e1", ok: true, replaced: 1 });
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("edit: a save is of the edited tab, whichever tab is active when it lands", async () => {
    // Two tabs; the user switches to the other while the edited file is
    // written. The save succeeded but was read back from the now-active tab's
    // baseline, so the agent was told it failed.
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "read_markdown_file") {
        const p = args?.path ?? "";
        return Promise.resolve({
          path: p,
          file_name: p.slice(1),
          content: p === "/a.md" ? "hello world" : "other",
          size: 5,
          version: `v:${p}`,
          canonical_path: p,
        });
      }
      if (cmd === "write_markdown_file") {
        const store = useDocumentStore.getState();
        const other = store.tabs.find((t) => t.id !== store.activeId);
        if (other) store.switchTab(other.id);
        return Promise.resolve("v:written");
      }
      return Promise.resolve(undefined);
    });
    useDocumentStore.setState({ path: null, tabs: [], activeId: null });
    await useDocumentStore.getState().openPath("/b.md");
    await useDocumentStore.getState().openPath("/a.md");
    invokeMock.mockClear();
    await fireEvent("mcp://edit", {
      editId: "e1",
      find: "hello",
      replace: "hi",
      save: true,
    });
    const write = invokeMock.mock.calls.find((c) => c[0] === "write_markdown_file");
    expect(write?.[1]).toMatchObject({ path: "/a.md", content: "hi world" });
    expect(reply("mcp_edit_result")).toMatchObject({
      ok: true,
      replaced: 1,
      error: null,
    });
    const s = useDocumentStore.getState();
    expect(s.path).toBe("/b.md");
    const a = s.tabs.find((t) => t.path === "/a.md");
    expect(a?.diskContent).toBe("hi world");
    expect(a?.isDirty).toBe(false);
  });

  it("stream-edit-apply: a failed save is not reported as ok", async () => {
    failWrites();
    await fireEvent("mcp://stream-edit-apply", {
      editId: "s1",
      find: "hello",
      replace: "hi",
      matchIndex: 0,
      save: true,
    });
    const r = reply("mcp_stream_edit_apply_result");
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("not saved");
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Open and present report what the window did
// ════════════════════════════════════════════════════════════════════════════

describe("handlers integration — open and present report the outcome", () => {
  function reply(): Record<string, unknown> {
    const call = invokeMock.mock.calls.find((c) => c[0] === "mcp_edit_result");
    expect(call).toBeDefined();
    return call![1] as Record<string, unknown>;
  }

  function failReads(): void {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "read_markdown_file"
        ? Promise.reject("Could not read /gone.md: No such file or directory")
        : Promise.resolve(undefined),
    );
  }

  beforeEach(() => {
    mountBridge();
    invokeMock.mockClear();
  });

  it("open: reports ok once the document is open", async () => {
    await fireEvent("mcp://open", { editId: "o1", path: "/opened.md", mode: "edit" });
    expect(useDocumentStore.getState().path).toBe("/opened.md");
    expect(useDocumentStore.getState().viewMode).toBe("edit");
    expect(reply()).toMatchObject({ editId: "o1", ok: true, error: null });
  });

  it("open: a failed read is reported with its reason", async () => {
    failReads();
    await fireEvent("mcp://open", { editId: "o1", path: "/gone.md" });
    expect(useDocumentStore.getState().path).toBe("/test.md");
    const r = reply();
    expect(r).toMatchObject({ editId: "o1", ok: false });
    expect(String(r.error)).toContain("No such file or directory");
  });

  it("open: a failed read of the document already open is reported", async () => {
    // The open document is not in a tab of that path, so openPath reads it;
    // the outcome used to be inferred from `path`, which still named it.
    failReads();
    await fireEvent("mcp://open", { editId: "o1", path: "/test.md" });
    const r = reply();
    expect(r).toMatchObject({ editId: "o1", ok: false });
    expect(String(r.error)).toContain("No such file or directory");
  });

  it("open: switching to a tab is ok even after an earlier failure", async () => {
    // A failed save leaves `error` set; re-opening the open tab does not
    // read the file, so that old error is not this open's outcome.
    useDocumentStore.setState({
      path: "/a.md",
      error: "Could not write /a.md",
      tabs: [{ id: "t1", path: "/a.md" }],
      activeId: "t1",
    } as unknown as Parameters<typeof useDocumentStore.setState>[0]);
    failReads();
    await fireEvent("mcp://open", { editId: "o1", path: "/a.md" });
    expect(reply()).toMatchObject({ editId: "o1", ok: true, error: null });
  });

  it("open: a throwing openPath is still answered", async () => {
    const openPath = vi
      .spyOn(useDocumentStore.getState(), "openPath")
      .mockRejectedValue(new Error("boom"));
    await fireEvent("mcp://open", { editId: "o1", path: "/x.md" });
    openPath.mockRestore();
    const r = reply();
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain("boom");
  });

  it("open: with no editId (a review opening its file) nothing is replied", async () => {
    failReads();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await fireEvent("mcp://open", { path: "/gone.md", mode: "read" });
    warn.mockRestore();
    expect(invokeMock.mock.calls.some((c) => c[0] === "mcp_edit_result")).toBe(false);
  });

  it("present: a failed open is reported and zen mode is not entered", async () => {
    failReads();
    await fireEvent("mcp://present", { editId: "p1", path: "/gone.md" });
    expect(useUiStore.getState().zenMode).toBe(false);
    const r = reply();
    expect(r).toMatchObject({ editId: "p1", ok: false });
    expect(String(r.error)).toContain("No such file or directory");
  });

  it("present: reports ok once the document is presented", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "read_markdown_file"
        ? Promise.resolve({
            path: "/talk.md",
            file_name: "talk.md",
            content: "# T",
            size: 3,
          })
        : Promise.resolve(undefined),
    );
    await fireEvent("mcp://present", { editId: "p1", path: "/talk.md" });
    expect(useUiStore.getState().zenMode).toBe(true);
    expect(reply()).toMatchObject({ editId: "p1", ok: true });
  });

  it("present: with no document open the failure is reported", async () => {
    useDocumentStore.setState({ path: null } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    await fireEvent("mcp://present", { editId: "p1", path: null });
    expect(useUiStore.getState().zenMode).toBe(false);
    expect(reply()).toMatchObject({
      editId: "p1",
      ok: false,
      error:
        "No document is open to present. Pass `path` to present_document, or call open_file with the document's `path` first.",
    });
  });
});

// ════════════════════════════════════════════════════════════════════════════
// stream-edit answers even when applying throws
// ════════════════════════════════════════════════════════════════════════════

describe("handlers integration — stream-edit failures are replied", () => {
  it("preview: false with a find that is not unique counts its occurrences", async () => {
    useDocumentStore.setState({ path: "/doc.md", content: "a b a b a" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    invokeMock.mockClear();
    await fireEvent("mcp://stream-edit", {
      editId: "s2",
      find: "a",
      replace: "c",
      preview: false,
    });
    const call = invokeMock.mock.calls.find((c) => c[0] === "mcp_stream_edit_preview");
    expect(call).toBeDefined();
    const r = call![1] as Record<string, unknown>;
    expect(r).toMatchObject({ editId: "s2", ok: false, matchCount: 3 });
    expect(String(r.error)).toContain("not unique (3 matches)");
    expect(useDocumentStore.getState().content).toBe("a b a b a");
  });

  it("preview: false replies with the error when applying throws", async () => {
    useDocumentStore.setState({ path: "/doc.md", content: "hello world" } as Parameters<
      typeof useDocumentStore.setState
    >[0]);
    mountBridge();
    invokeMock.mockClear();
    const setContent = vi
      .spyOn(useDocumentStore.getState(), "setContent")
      .mockImplementation(() => {
        throw new Error("editor gone");
      });
    await fireEvent("mcp://stream-edit", {
      editId: "s1",
      find: "hello",
      replace: "hi",
      preview: false,
    });
    setContent.mockRestore();
    const call = invokeMock.mock.calls.find((c) => c[0] === "mcp_stream_edit_preview");
    expect(call).toBeDefined();
    const r = call![1] as Record<string, unknown>;
    expect(r).toMatchObject({ editId: "s1", ok: false });
    expect(String(r.error)).toContain("editor gone");
    expect(r).not.toHaveProperty("matchCount");
  });
});

// ════════════════════════════════════════════════════════════════════════════
// edit handlers carry no answer for a document with no file
// ════════════════════════════════════════════════════════════════════════════

describe("handlers integration: no fallback for a document with no file", () => {
  // Every edit refuses a state with no file ("No document is open") before
  // it saves or checks a preview, so the "has no file yet" save reason and
  // the "an unsaved document" names in a stale-preview refusal could not be
  // reached. They are gone, and the preview path is typed as a file
  // (bridge.test.ts checks the stale-preview refusal names both files).
  it("edit.ts has no answer for a document with no file", () => {
    expect(editHandlersSrc).not.toContain("has no file yet");
    expect(editHandlersSrc).not.toContain("an unsaved document");
    expect(editHandlersSrc).toMatch(
      /interface StreamEditPreview \{[^}]*\bpath: string;/,
    );
  });
});

describe("handler behavior tables", () => {
  function result(command = "mcp_edit_result") {
    const replies = invokeMock.mock.calls.filter(([cmd]) => cmd === command);
    expect(replies).toHaveLength(1);
    return replies[0][1];
  }

  beforeEach(() => {
    mountBridge();
    invokeMock.mockClear();
  });

  it.each([
    ["mcp://edit", "mcp_edit_result", "", "must not be empty"],
    ["mcp://edit", "mcp_edit_result", "absent", "not found"],
    ["mcp://edit", "mcp_edit_result", "a", "not unique"],
    ["mcp://stream-edit", "mcp_stream_edit_preview", "", "must not be empty"],
    ["mcp://stream-edit", "mcp_stream_edit_preview", "absent", "not found"],
    ["mcp://stream-edit-apply", "mcp_stream_edit_apply_result", "", "required"],
    ["mcp://stream-edit-apply", "mcp_stream_edit_apply_result", "absent", "not found"],
  ])("%s refuses find '%s' without changing the document", async (event, command, find, error) => {
    useDocumentStore.setState({ content: "a b a" });
    await fireEvent(event, { editId: "invalid", find, replace: "new" });
    expect(result(command)).toMatchObject({
      ok: false,
      error: expect.stringContaining(error),
    });
    expect(useDocumentStore.getState().content).toBe("a b a");
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "write_markdown_file")).toBe(
      false,
    );
  });

  it.each([-1, 2, 0.5])("refuses invalid occurrence index %s", async (matchIndex) => {
    useDocumentStore.setState({ content: "a b a" });
    await fireEvent("mcp://stream-edit-apply", {
      editId: "index",
      find: "a",
      replace: "c",
      matchIndex,
    });
    expect(result("mcp_stream_edit_apply_result")).toMatchObject({
      ok: false,
      replaced: 0,
      matchIndex,
    });
    expect(useDocumentStore.getState().content).toBe("a b a");
  });

  it.each([
    "mcp://edit",
    "mcp://stream-edit",
    "mcp://stream-edit-apply",
  ])("%s catches malformed find input", async (event) => {
    const command =
      event === "mcp://edit"
        ? "mcp_edit_result"
        : event === "mcp://stream-edit"
          ? "mcp_stream_edit_preview"
          : "mcp_stream_edit_apply_result";
    const before = useDocumentStore.getState().content;
    await fireEvent(event, { editId: "malformed", find: 42, replace: "c" });
    expect(result(command)).toMatchObject({
      ok: false,
      error: expect.stringContaining("failed"),
    });
    expect(useDocumentStore.getState().content).toBe(before);
  });

  it.each([
    "mcp://edit",
    "mcp://stream-edit",
    "mcp://stream-edit-apply",
    "mcp://set-content",
  ])("%s preserves an oversized document", async (event) => {
    const padding = "x".repeat(2 * 1024 * 1024);
    useDocumentStore.setState({ content: `${padding}needle` });
    await fireEvent(event, {
      editId: `large-${event}`,
      find: "needle",
      replace: "updated",
      content: `${padding}updated`,
      preview: false,
    });
    const command =
      event === "mcp://stream-edit"
        ? "mcp_stream_edit_preview"
        : event === "mcp://stream-edit-apply"
          ? "mcp_stream_edit_apply_result"
          : "mcp_edit_result";
    expect(result(command)).toMatchObject({ ok: true });
    expect(useDocumentStore.getState().content).toBe(`${padding}updated`);
  });

  it.each([
    "missing",
    "path",
    "find",
    "replace",
    "consumed",
  ])("refuses a %s preview", async (reason) => {
    useDocumentStore.setState({ content: "a b a" });
    const originalEditId = `preview-${reason}`;
    if (reason !== "missing") {
      await fireEvent("mcp://stream-edit", {
        editId: originalEditId,
        find: "a",
        replace: "c",
      });
      expect(result("mcp_stream_edit_preview")).toMatchObject({
        ok: true,
        matchCount: 2,
        candidates: [
          expect.objectContaining({ matchIndex: 0, startLine: 1, rank: 1 }),
          expect.objectContaining({ matchIndex: 1, startLine: 1, rank: 2 }),
        ],
      });
    }
    const payload = {
      editId: "apply",
      originalEditId,
      find: reason === "find" ? "b" : "a",
      replace: reason === "replace" ? "d" : "c",
      matchIndex: 1,
    };
    if (reason === "path") useDocumentStore.setState({ path: "/other.md" });
    if (reason === "consumed") {
      invokeMock.mockClear();
      await fireEvent("mcp://stream-edit-apply", payload);
      expect(result("mcp_stream_edit_apply_result")).toMatchObject({
        ok: true,
        replaced: 1,
      });
      expect(useDocumentStore.getState().content).toBe("a b c");
    }
    const before = useDocumentStore.getState().content;
    invokeMock.mockClear();
    await fireEvent("mcp://stream-edit-apply", payload);
    expect(result("mcp_stream_edit_apply_result")).toMatchObject({
      ok: false,
      replaced: 0,
      error: expect.stringContaining("editId"),
    });
    expect(useDocumentStore.getState().content).toBe(before);
  });

  it.each([
    "pdf",
    "docx",
    "html",
    "epub",
  ])("routes %s exports and preselects its dialog", async (format) => {
    const exporters = await import("../lib/export");
    const exporter = {
      pdf: exporters.exportPdf,
      docx: exporters.exportDocx,
      html: exporters.exportHtml,
      epub: exporters.exportEpub,
    }[format];
    await fireEvent("mcp://export", { format });
    expect(useUiStore.getState()).toMatchObject({
      exportOpen: true,
      exportFormat: format,
    });
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "mcp_edit_result")).toBe(
      false,
    );
    await fireEvent("mcp://export", {
      editId: "export",
      format,
      outputPath: `/out/file.${format}`,
      overwrite: false,
    });
    expect(exporter).toHaveBeenCalledWith(
      ...(format === "pdf"
        ? ["test"]
        : ["test", `/out/file.${format}`, { newFile: true }]),
    );
    expect(result()).toMatchObject({ ok: true, replaced: 1 });
  });

  it.each([
    null,
    "",
    "# Review",
    "x".repeat(2 * 1024 * 1024),
  ])("registers review content without losing bytes (case %#)", async (content) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(123456);
    try {
      await fireEvent("mcp://review", {
        reviewId: "review-table",
        path: content === null ? "/review.md" : null,
        content,
        timeoutMs: 30000,
      });
      expect(useReviewStore.getState().pending).toEqual({
        reviewId: "review-table",
        path: content === null ? "/review.md" : null,
        content,
        timeoutMs: 30000,
        registeredAt: 123456,
      });
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    "read",
    "edit",
    "source",
    undefined,
  ])("open handles mode %s", async (mode) => {
    useDocumentStore.setState({ viewMode: "edit" });
    await fireEvent("mcp://open", { editId: "open-mode", path: "/opened.md", mode });
    expect(result()).toMatchObject({ ok: true });
    expect(useDocumentStore.getState().viewMode).toBe(
      mode === "read" ? "read" : "edit",
    );
  });

  it.each([
    "mcp://open",
    "mcp://present",
  ])("%s answers once when opening throws", async (event) => {
    const open = vi
      .spyOn(useDocumentStore.getState(), "openPath")
      .mockRejectedValueOnce(new Error("invalid path"));
    try {
      await fireEvent(event, { editId: "throw", path: "/invalid.md" });
      expect(result()).toMatchObject({
        ok: false,
        error: expect.stringContaining("invalid path"),
      });
      expect(useUiStore.getState().zenMode).toBe(false);
    } finally {
      open.mockRestore();
    }
  });
});

describe("handler reply and preview boundaries", () => {
  beforeEach(() => {
    mountBridge();
    invokeMock.mockClear();
  });

  it.each([
    "mcp://open",
    "mcp://export",
    "mcp://set-content",
  ])("%s does not send a second reply after transport failure", async (event) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    invokeMock.mockImplementation((command: string) =>
      command === "mcp_edit_result"
        ? Promise.reject(new Error("transport closed"))
        : Promise.resolve(undefined),
    );
    try {
      await fireEvent(event, {
        editId: "reply-failure",
        path: "/test.md",
        format: "html",
        outputPath: "/out/test.html",
        content: "updated",
      });
      expect(
        invokeMock.mock.calls.filter(([cmd]) => cmd === "mcp_edit_result"),
      ).toHaveLength(1);
      expect(error).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });

  it("answers malformed set-content without replacing the buffer", async () => {
    useDocumentStore.setState({ content: "original\r\n" });
    await fireEvent("mcp://set-content", { editId: "invalid-content", content: null });
    expect(useDocumentStore.getState().content).toBe("original\r\n");
    expect(invokeMock).toHaveBeenCalledWith(
      "mcp_edit_result",
      expect.objectContaining({
        ok: false,
        replaced: 0,
        error: expect.stringContaining("Replacing the content failed"),
      }),
    );
  });

  it("evicts the oldest preview while keeping the newest usable", async () => {
    useDocumentStore.setState({ content: "hello" });
    for (let index = 0; index < 65; index++) {
      await fireEvent("mcp://stream-edit", {
        editId: `bounded-${index}`,
        find: "hello",
        replace: "hi",
      });
    }
    for (const index of [0, 64]) {
      invokeMock.mockClear();
      await fireEvent("mcp://stream-edit-apply", {
        editId: `bounded-apply-${index}`,
        originalEditId: `bounded-${index}`,
        find: "hello",
        replace: "hi",
      });
      expect(invokeMock).toHaveBeenCalledWith(
        "mcp_stream_edit_apply_result",
        expect.objectContaining({ ok: index === 64, replaced: index === 64 ? 1 : 0 }),
      );
      expect(useDocumentStore.getState().content).toBe(index === 64 ? "hi" : "hello");
    }
  });
});
