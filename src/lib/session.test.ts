import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const recentAdd = vi.fn();
vi.mock("../store/recentStore", () => ({
  isMissingFileError: (e: unknown) => /\(os error 2\)/.test(String(e)),
  useRecentStore: { getState: () => ({ add: recentAdd, remove: vi.fn() }) },
}));

import { tabHoldsPath, useDocumentStore } from "../store/documentStore";
import { useSessionStore } from "../store/sessionStore";
import {
  capRestoredTabs,
  MAX_RESTORED_TABS,
  openAtLaunch,
  restoreSession,
  sessionRestoreMessage,
} from "./session";

/** A disk of readable `files`; `unreadable` exist but fail to read. */
function disk(files: Record<string, string>, unreadable: string[] = []) {
  invokeMock.mockImplementation(
    (cmd: string, args?: { path?: string; paths?: string[] }) => {
      if (cmd === "filter_existing") {
        return Promise.resolve(
          (args?.paths ?? []).filter((p) => p in files || unreadable.includes(p)),
        );
      }
      if (cmd === "read_markdown_file") {
        const p = args?.path ?? "";
        if (!(p in files))
          return Promise.reject("Could not read: not valid UTF-8 text");
        return Promise.resolve({
          path: p,
          file_name: p.split("/").pop(),
          content: files[p],
          size: files[p].length,
          version: "v",
          canonical_path: p,
        });
      }
      return Promise.resolve();
    },
  );
}

describe("restoreSession", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    recentAdd.mockReset();
    useDocumentStore.setState({ tabs: [], activeId: null, path: null, error: null });
    useSessionStore.getState().clear();
  });

  it("restores an empty saved session without opening documents", async () => {
    useSessionStore.getState().save([], null);
    const serialized = localStorage.getItem("mdopener-session");
    expect(serialized).not.toBeNull();
    useSessionStore.setState({
      savedTabs: [{ path: "/v/stale.md", viewMode: "read" }],
      activePath: "/v/stale.md",
    });
    localStorage.setItem("mdopener-session", serialized!);
    await useSessionStore.persist.rehydrate();

    await expect(restoreSession()).resolves.toEqual({ opened: 0, gone: [], capped: 0 });
    expect(useSessionStore.getState().savedTabs).toEqual([]);
    expect(useSessionStore.getState().activePath).toBeNull();
    expect(useDocumentStore.getState()).toMatchObject({
      tabs: [],
      activeId: null,
      path: null,
      error: null,
    });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("round-trips Unicode document names through persisted sessions", async () => {
    const names = ["日本語.md", "café.md", "cafe\u0301.md", "📝 notes.md"];
    const paths = names.map((name) => `/v/${name}`);
    disk(Object.fromEntries(paths.map((path) => [path, "content"])));
    const savedTabs = paths.map((path) => ({ path, viewMode: "read" as const }));
    useSessionStore.getState().save(savedTabs, paths[2]);

    const serialized = localStorage.getItem("mdopener-session");
    expect(serialized).not.toBeNull();
    expect(JSON.parse(serialized!).state).toMatchObject({
      savedTabs,
      activePath: paths[2],
    });
    useSessionStore.getState().clear();
    localStorage.setItem("mdopener-session", serialized!);
    await useSessionStore.persist.rehydrate();

    expect(await restoreSession()).toEqual({
      opened: names.length,
      gone: [],
      capped: 0,
    });
    const state = useDocumentStore.getState();
    expect(state.tabs.map((tab) => tab.fileName)).toEqual(names);
    expect(state.tabs.map((tab) => tab.path)).toEqual(paths);
    expect(state.path).toBe(paths[2]);
  });

  it("skips a file it cannot open, without changing another tab", async () => {
    // The failed file's view mode was applied to the tab active before it,
    // it counted as reopened, and its error covered the restored document.
    disk({ "/v/a.md": "A" }, ["/v/bad.md"]);
    useSessionStore.getState().save(
      [
        { path: "/v/a.md", viewMode: "source" },
        { path: "/v/bad.md", viewMode: "edit" },
      ],
      "/v/a.md",
    );
    expect((await restoreSession()).opened).toBe(1);
    const s = useDocumentStore.getState();
    expect(s.tabs.map((t) => t.path)).toEqual(["/v/a.md"]);
    expect(s.viewMode).toBe("source");
    expect(s.tabs[0].viewMode).toBe("source");
    expect(s.error).toBeNull();
  });

  it("reads a damaged session safely: bad entries dropped, unknown view modes read", async () => {
    disk({ "/v/a.md": "A", "/v/b.md": "B" });
    useSessionStore.setState({
      savedTabs: [
        { path: "/v/a.md", viewMode: "split" },
        null,
        { path: 7 },
        { path: "/v/a.md", viewMode: "edit" },
        { path: "/v/b.md", viewMode: "edit" },
      ] as never,
      activePath: 3 as never,
    });
    expect((await restoreSession()).opened).toBe(2);
    const s = useDocumentStore.getState();
    expect(s.tabs.map((t) => [t.path, t.viewMode])).toEqual([
      ["/v/a.md", "read"],
      ["/v/b.md", "edit"],
    ]);

    useSessionStore.setState({ savedTabs: { not: "a list" } as never });
    expect((await restoreSession()).opened).toBe(0);
  });

  it("reopens at most MAX_RESTORED_TABS, the active tab among them", async () => {
    const files: Record<string, string> = {};
    const saved = [];
    for (let i = 0; i < 30; i++) {
      files[`/v/${i}.md`] = String(i);
      saved.push({ path: `/v/${i}.md`, viewMode: "read" as const });
    }
    disk(files);
    useSessionStore.getState().save(saved, "/v/27.md");
    const r = await restoreSession();
    expect(r.opened).toBe(MAX_RESTORED_TABS);
    expect(r.capped).toBe(30 - MAX_RESTORED_TABS);
    const s = useDocumentStore.getState();
    expect(s.tabs).toHaveLength(MAX_RESTORED_TABS);
    expect(s.path).toBe("/v/27.md");
    expect(s.tabs[0].path).toBe("/v/0.md");
  });

  it("does not reorder Recents", async () => {
    disk({ "/v/a.md": "A", "/v/b.md": "B" });
    useSessionStore.getState().save(
      [
        { path: "/v/a.md", viewMode: "read" },
        { path: "/v/b.md", viewMode: "read" },
      ],
      "/v/a.md",
    );
    await restoreSession();
    expect(recentAdd).not.toHaveBeenCalled();
    // Opening a file as usual still puts it at the top.
    disk({ "/v/a.md": "A", "/v/b.md": "B", "/v/c.md": "C" });
    await useDocumentStore.getState().openPath("/v/c.md");
    expect(recentAdd).toHaveBeenCalledOnce();
  });

  it("names the files moved or deleted since", async () => {
    disk({ "/v/a.md": "A" });
    useSessionStore.getState().save(
      [
        { path: "/v/a.md", viewMode: "read" },
        { path: "/v/old/gone.md", viewMode: "read" },
      ],
      "/v/a.md",
    );
    const r = await restoreSession();
    expect(r).toEqual({ opened: 1, gone: ["gone.md"], capped: 0 });
    expect(sessionRestoreMessage(r)).toBe(
      'Reopened 1 document from your last session. "gone.md" was moved or deleted since, so it was not reopened.',
    );
  });

  it("re-activates the saved active path when it opened as another spelling of an open file", async () => {
    // A filesystem that ignores case: /v/A.md is /v/a.md, so it opens into
    // a.md's tab, and no tab has the path /v/A.md. The last tab opened
    // (b.md) used to stay active.
    invokeMock.mockImplementation(
      (cmd: string, args?: { path?: string; paths?: string[] }) => {
        if (cmd === "filter_existing") return Promise.resolve(args?.paths ?? []);
        if (cmd === "read_markdown_file") {
          const p = args?.path ?? "";
          return Promise.resolve({
            path: p,
            file_name: p.split("/").pop(),
            content: p.toLowerCase(),
            size: 1,
            version: "v",
            canonical_path: p.toLowerCase(),
            case_insensitive: true,
          });
        }
        return Promise.resolve();
      },
    );
    useSessionStore.getState().save(
      [
        { path: "/v/a.md", viewMode: "read" },
        { path: "/v/A.md", viewMode: "read" },
        { path: "/v/b.md", viewMode: "read" },
      ],
      "/v/A.md",
    );
    await restoreSession();
    const s = useDocumentStore.getState();
    expect(s.tabs.map((t) => t.path)).toEqual(["/v/a.md", "/v/b.md"]);
    expect(s.path).toBe("/v/a.md");
  });

  it("remembers the on-disk spelling of a file whose key is lowercased", async () => {
    // Opened as /v/README.md; the disk (and the Activity list) say Readme.md.
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "read_markdown_file") {
        const p = args?.path ?? "";
        return Promise.resolve({
          path: p,
          file_name: p.split("/").pop(),
          content: "x",
          size: 1,
          version: "v",
          canonical_path: "/v/Readme.md",
          case_insensitive: true,
        });
      }
      return Promise.resolve();
    });
    useDocumentStore.setState({ tabs: [], activeId: null, path: null });
    await useDocumentStore.getState().openPath("/v/README.md");
    const tab = useDocumentStore.getState().tabs[0];
    expect(tab.key).toBe("/v/readme.md");
    expect(tabHoldsPath(tab, "/v/Readme.md")).toBe(true);
    // A second spelling joins the same tab.
    await useDocumentStore.getState().openPath("/v/readme.MD");
    const again = useDocumentStore.getState().tabs;
    expect(again).toHaveLength(1);
    expect(tabHoldsPath(again[0], "/v/readme.MD")).toBe(true);
  });

  it("shows one document: tabs open in the background with their own view modes", async () => {
    const paths = ["/v/a.md", "/v/b.md", "/v/c.md"];
    disk(Object.fromEntries(paths.map((p) => [p, `# ${p}`])));
    useSessionStore.getState().save(
      [
        { path: paths[0], viewMode: "edit" },
        { path: paths[1], viewMode: "source" },
        { path: paths[2], viewMode: "read" },
      ],
      paths[1],
    );
    const shown: Array<string | null> = [];
    const stop = useDocumentStore.subscribe((s, p) => {
      if (s.activeId !== p.activeId) shown.push(s.path);
    });
    await restoreSession();
    stop();

    // One document was ever in view, and one file watch was issued.
    expect(shown).toEqual([paths[1]]);
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "watch_file")).toHaveLength(
      1,
    );
    const s = useDocumentStore.getState();
    expect(s.tabs.map((t) => [t.path, t.viewMode])).toEqual([
      [paths[0], "edit"],
      [paths[1], "source"],
      [paths[2], "read"],
    ]);
    expect(s.viewMode).toBe("source");
    expect(s.isLoading).toBe(false);
  });

  it("shows the last tab opened when no active path was saved", async () => {
    disk({ "/v/a.md": "a", "/v/b.md": "b" });
    useSessionStore.getState().save(
      [
        { path: "/v/a.md", viewMode: "read" },
        { path: "/v/b.md", viewMode: "edit" },
      ],
      null,
    );
    await restoreSession();
    expect(useDocumentStore.getState()).toMatchObject({
      path: "/v/b.md",
      viewMode: "edit",
      isLoading: false,
    });
  });

  it("starts every tab's read before the first one finishes, and opens tabs in saved order", async () => {
    const paths = ["/v/a.md", "/v/b.md", "/v/c.md"];
    useSessionStore.getState().save(
      paths.map((path) => ({ path, viewMode: "read" as const })),
      null,
    );
    let inFlight = 0;
    let peak = 0;
    invokeMock.mockImplementation(
      async (cmd: string, args?: { path?: string; paths?: string[] }) => {
        if (cmd === "filter_existing") return args?.paths ?? [];
        if (cmd !== "read_markdown_file") return undefined;
        const p = args?.path ?? "";
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        // The first file is the slowest: arrival order is not saved order.
        await new Promise((r) => setTimeout(r, p === paths[0] ? 20 : 1));
        inFlight -= 1;
        return {
          path: p,
          file_name: p.split("/").pop(),
          content: p,
          size: 1,
          version: "v",
          canonical_path: p,
        };
      },
    );
    expect((await restoreSession()).opened).toBe(3);
    expect(peak).toBe(3);
    expect(useDocumentStore.getState().tabs.map((t) => t.path)).toEqual(paths);
  });

  it("keeps the session when the existence check fails", async () => {
    invokeMock.mockRejectedValue(new Error("ipc down"));
    useSessionStore.getState().save([{ path: "/v/a.md", viewMode: "read" }], "/v/a.md");
    expect(await restoreSession()).toEqual({ opened: 0, gone: [], capped: 0 });
    expect(useSessionStore.getState().savedTabs).toHaveLength(1);
  });
});

describe("openAtLaunch", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useDocumentStore.setState({ tabs: [], activeId: null, path: null, error: null });
    useSessionStore.getState().clear();
  });

  const openAll = async (paths: string[]) => {
    for (const p of paths) await useDocumentStore.getState().openPath(p);
  };

  it("reopens the saved tabs when the app is opened with a file, which stays active", async () => {
    // A launch with a file skipped the restore, and the first save then
    // replaced the saved tabs with that file alone.
    disk({ "/v/a.md": "A", "/v/b.md": "B", "/v/c.md": "C" });
    useSessionStore.getState().save(
      [
        { path: "/v/a.md", viewMode: "read" },
        { path: "/v/b.md", viewMode: "edit" },
      ],
      "/v/a.md",
    );
    const r = await openAtLaunch(["/v/c.md"], openAll);
    expect(r.opened).toBe(2);
    const s = useDocumentStore.getState();
    expect(s.tabs.map((t) => t.path)).toEqual(["/v/a.md", "/v/b.md", "/v/c.md"]);
    expect(s.path).toBe("/v/c.md");
    expect(s.tabs[1].viewMode).toBe("edit");
  });

  it("does not open a launch file twice when it was in the session", async () => {
    disk({ "/v/a.md": "A", "/v/b.md": "B" });
    useSessionStore.getState().save(
      [
        { path: "/v/a.md", viewMode: "read" },
        { path: "/v/b.md", viewMode: "read" },
      ],
      "/v/b.md",
    );
    await openAtLaunch(["/v/a.md"], openAll);
    const s = useDocumentStore.getState();
    expect(s.tabs.map((t) => t.path)).toEqual(["/v/a.md", "/v/b.md"]);
    expect(s.path).toBe("/v/a.md");
  });

  it("runs afterRestore between the saved tabs and the launch files", async () => {
    disk({ "/v/a.md": "A", "/v/c.md": "C" });
    useSessionStore.getState().save([{ path: "/v/a.md", viewMode: "read" }], "/v/a.md");
    const order: string[] = [];
    await openAtLaunch(
      ["/v/c.md"],
      async (paths) => {
        order.push(`open ${paths.join(",")}`);
        await openAll(paths);
      },
      async () => {
        order.push(`after restore: ${useDocumentStore.getState().path}`);
      },
    );
    expect(order).toEqual(["after restore: /v/a.md", "open /v/c.md"]);
    expect(useDocumentStore.getState().path).toBe("/v/c.md");
  });

  it("restores the session as before when the app is opened without a file", async () => {
    disk({ "/v/a.md": "A", "/v/b.md": "B" });
    useSessionStore.getState().save(
      [
        { path: "/v/a.md", viewMode: "read" },
        { path: "/v/b.md", viewMode: "read" },
      ],
      "/v/a.md",
    );
    const openFiles = vi.fn(openAll);
    await openAtLaunch([], openFiles);
    expect(openFiles).not.toHaveBeenCalled();
    expect(useDocumentStore.getState().path).toBe("/v/a.md");
  });
});

describe("capRestoredTabs / sessionRestoreMessage", () => {
  const tabs = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ path: `/${i}`, viewMode: "read" as const }));

  it("keeps the first tabs, swapping in the active one last", () => {
    expect(capRestoredTabs(tabs(3), "/2", 5)).toHaveLength(3);
    expect(capRestoredTabs(tabs(6), "/1", 3).map((t) => t.path)).toEqual([
      "/0",
      "/1",
      "/2",
    ]);
    expect(capRestoredTabs(tabs(6), "/5", 3).map((t) => t.path)).toEqual([
      "/0",
      "/1",
      "/5",
    ]);
  });

  it("says nothing for an empty restore, and lists at most three names", () => {
    expect(sessionRestoreMessage({ opened: 0, gone: [], capped: 0 })).toBeNull();
    const m = sessionRestoreMessage({
      opened: 2,
      gone: ["a", "b", "c", "d"],
      capped: 1,
    });
    expect(m).toContain("Reopened 2 documents");
    expect(m).toContain("1 more tab was left closed");
    expect(m).toContain('"a", "b", "c" and 1 more were moved or deleted since');
  });
});
