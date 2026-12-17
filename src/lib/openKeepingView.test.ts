/**
 * openKeepingView: the open behind a recent, a search hit, a command palette
 * result and a related note. Its contract, as a user sees it:
 *   - a file that opens becomes the active tab, and nothing is toasted;
 *   - a file that cannot be read leaves the open document in view (no error
 *     page replaces it) and a toast names the file and says why in plain words;
 *   - the raw read error is still handed back to the caller.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(),
  save: vi.fn(),
  message: vi.fn(),
}));

import { useDocumentStore } from "../store/documentStore";
import { useRecentStore } from "../store/recentStore";
import { useToastStore } from "../store/toastStore";
import { openKeepingView } from "./openKeepingView";

const GONE = "Could not read /notes/gone.md: No such file or directory (os error 2)";

function file(path: string, content: string) {
  return {
    path,
    file_name: path.split("/").pop(),
    content,
    size: content.length,
    canonical_path: path,
  };
}

/** Disk with `files`; any other read fails with `error`. */
function disk(files: Record<string, string>, error = GONE) {
  invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
    if (cmd !== "read_markdown_file") return Promise.resolve();
    const p = args?.path ?? "";
    return p in files ? Promise.resolve(file(p, files[p])) : Promise.reject(error);
  });
}

function toasts() {
  return useToastStore
    .getState()
    .toasts.map((t) => ({ kind: t.kind, message: t.message }));
}

beforeEach(() => {
  invokeMock.mockReset();
  useToastStore.getState().clear();
  useRecentStore.setState({ recents: [] });
  useDocumentStore.setState({
    path: null,
    fileName: "",
    content: "",
    diskContent: "",
    isLoading: false,
    error: null,
    tabs: [],
    activeId: null,
  });
});

describe("openKeepingView", () => {
  it("opens a readable file as the active tab and says nothing", async () => {
    disk({ "/notes/plan.md": "# Plan\n" });

    await expect(openKeepingView("/notes/plan.md")).resolves.toBeNull();

    const doc = useDocumentStore.getState();
    expect(doc.path).toBe("/notes/plan.md");
    expect(doc.content).toBe("# Plan\n");
    expect(doc.error).toBeNull();
    expect(toasts()).toEqual([]);
  });

  it("keeps the open document in view when the file is gone, and toasts why", async () => {
    disk({ "/notes/open.md": "still here\n" });
    await openKeepingView("/notes/open.md");

    const error = await openKeepingView("/notes/gone.md");

    // The raw error goes back to the caller (it may log it or hand it on).
    expect(error).toBe(GONE);
    const doc = useDocumentStore.getState();
    expect(doc.path).toBe("/notes/open.md");
    expect(doc.content).toBe("still here\n");
    expect(doc.error).toBeNull();
    expect(doc.isLoading).toBe(false);
    expect(doc.tabs.map((t) => t.path)).toEqual(["/notes/open.md"]);
    // One toast: the file's name (not the whole path) and a plain reason,
    // without the backend's own "Could not read <path>:" lead repeated.
    expect(toasts()).toEqual([
      {
        kind: "error",
        message:
          "Could not open gone.md: it is not there (moved, renamed or deleted). " +
          "Check where it is now, then try again.",
      },
    ]);
  });

  it("drops a recent that no longer exists, so it is not offered again", async () => {
    useRecentStore.getState().add("/notes/gone.md", "gone.md", 1);
    expect(useRecentStore.getState().recents).toHaveLength(1);
    disk({});

    await openKeepingView("/notes/gone.md");

    expect(useRecentStore.getState().recents.map((r) => r.path)).not.toContain(
      "/notes/gone.md",
    );
  });

  it("shows an error it has no plain words for as the backend said it", async () => {
    disk({}, "Could not read /notes/odd.md: it is not UTF-8 text");

    await openKeepingView("/notes/odd.md");

    expect(toasts().map((t) => t.message)).toEqual([
      "Could not open odd.md: it is not UTF-8 text",
    ]);
  });

  it("switches to a file already open instead of opening a second tab", async () => {
    disk({ "/notes/a.md": "A\n", "/notes/b.md": "B\n" });
    await openKeepingView("/notes/a.md");
    await openKeepingView("/notes/b.md");

    await expect(openKeepingView("/notes/a.md")).resolves.toBeNull();

    const doc = useDocumentStore.getState();
    expect(doc.path).toBe("/notes/a.md");
    expect(doc.content).toBe("A\n");
    expect(doc.tabs.map((t) => t.path)).toEqual(["/notes/a.md", "/notes/b.md"]);
    expect(toasts()).toEqual([]);
  });
});
