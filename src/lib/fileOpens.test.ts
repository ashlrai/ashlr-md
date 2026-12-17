import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
let fileOpened: ((e: { payload: string[] }) => void) | undefined;
let linkRefused: (() => void) | undefined;
const unlistenMock = vi.fn();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: string[] }) => void) => {
    if (name === "file-opened") fileOpened = cb;
    if (name === "link-refused") linkRefused = () => cb({ payload: [] });
    return unlistenMock;
  }),
}));

import { useDocumentStore } from "../store/documentStore";
import { useToastStore } from "../store/toastStore";
import { listenForOpenedFiles, openOpenedFiles } from "./fileOpens";

/** Let the queued opens run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("listenForOpenedFiles", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    unlistenMock.mockReset();
    fileOpened = undefined;
    linkRefused = undefined;
    useToastStore.getState().clear();
  });

  it("opens a file that arrived after the mount drain but before the listener", async () => {
    const opened: string[] = [];
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "pending_files_listening" ? ["/late.md"] : null,
    );
    const unlisten = await listenForOpenedFiles(async (p) => {
      opened.push(p);
    });
    await settle();
    expect(invokeMock).toHaveBeenCalledWith("pending_files_listening");
    expect(opened).toEqual(["/late.md"]);
    // Both listeners (opened files, refused links) are stopped.
    unlisten();
    expect(unlistenMock).toHaveBeenCalledTimes(2);
  });

  const NOT_THERE =
    'Link not opened: "/n/gone.md" is not there (moved, renamed or deleted). Fix the link\'s path, or find the file with File > Open.';
  const BAD_MODE =
    "Link not opened: mode=write is not a view. Use mode=read or mode=edit, or leave mode out.";
  const shown = () =>
    useToastStore.getState().toasts.map((t) => ({ kind: t.kind, message: t.message }));

  it("says why a link that started the app was refused", async () => {
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "take_link_refusals"
        ? [NOT_THERE]
        : cmd === "pending_files_listening"
          ? []
          : null,
    );
    await listenForOpenedFiles(async () => {});
    expect(shown()).toEqual([{ kind: "error", message: NOT_THERE }]);
    // Long enough to read: the default toast is gone in 2.5 s.
    expect(useToastStore.getState().toasts[0].timeout).toBeGreaterThanOrEqual(8000);
  });

  it("says why a link refused while the app runs was not opened, once", async () => {
    let waiting: string[] = [];
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== "take_link_refusals")
        return cmd === "pending_files_listening" ? [] : null;
      const taken = waiting;
      waiting = [];
      return taken;
    });
    const opened: string[] = [];
    await listenForOpenedFiles(async (p) => {
      opened.push(p);
    });
    expect(shown()).toEqual([]);
    waiting = [NOT_THERE, BAD_MODE];
    linkRefused?.();
    await settle();
    linkRefused?.();
    await settle();
    expect(shown()).toEqual([
      { kind: "error", message: NOT_THERE },
      { kind: "error", message: BAD_MODE },
    ]);
    expect(opened).toEqual([]);
  });

  it("still opens files when the refusals cannot be read", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "take_link_refusals") throw new Error("no such command");
      return cmd === "pending_files_listening" ? ["/late.md"] : null;
    });
    const opened: string[] = [];
    await listenForOpenedFiles(async (p) => {
      opened.push(p);
    });
    await settle();
    expect(opened).toEqual(["/late.md"]);
    expect(shown()).toEqual([]);
  });

  it("does not open again a file the listener heard before the drain returned", async () => {
    const opened: string[] = [];
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== "pending_files_listening") return null;
      fileOpened?.({ payload: ["/both.md"] });
      return ["/both.md"];
    });
    await listenForOpenedFiles(async (p) => {
      opened.push(p);
    });
    await settle();
    expect(opened).toEqual(["/both.md"]);
  });

  it("opens live files once the listener is registered", async () => {
    const opened: string[] = [];
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === "pending_files_listening" ? [] : null,
    );
    await listenForOpenedFiles(async (p) => {
      opened.push(p);
    });
    fileOpened?.({ payload: ["/live.md"] });
    await settle();
    expect(opened).toEqual(["/live.md"]);
  });
});

describe("openOpenedFiles", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("opens every file of one event in order and takes each one's link requests", async () => {
    const opened: string[] = [];
    invokeMock.mockResolvedValue(null);
    await openOpenedFiles(["/a.md", "/b.md", "/c.md"], async (p) => {
      opened.push(p);
    });
    expect(opened).toEqual(["/a.md", "/b.md", "/c.md"]);
    for (const path of ["/a.md", "/b.md", "/c.md"]) {
      expect(invokeMock).toHaveBeenCalledWith("take_link_view_mode", { path });
      expect(invokeMock).toHaveBeenCalledWith("take_link_export", { path });
    }
  });

  it("applies a link's mode to its own file while it is active", async () => {
    useDocumentStore.setState({ path: null, viewMode: "read" });
    const modes: Record<string, string> = {};
    invokeMock.mockImplementation(async (cmd: string, args: { path: string }) =>
      cmd === "take_link_view_mode" && args.path === "/a.md" ? "edit" : null,
    );
    await openOpenedFiles(["/a.md", "/b.md"], async (p) => {
      if (p === "/b.md") modes["/a.md"] = useDocumentStore.getState().viewMode;
      useDocumentStore.setState({ path: p, viewMode: "read" });
    });
    expect(modes["/a.md"]).toBe("edit");
  });
});
