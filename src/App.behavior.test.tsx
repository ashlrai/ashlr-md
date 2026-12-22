/**
 * App is the one component every launch goes through: it opens the saved
 * session and any file the OS handed over, keeps the tab set saved, follows
 * the open file when it changes or is renamed on disk, takes dropped files and
 * applies the theme. Nothing mounted it in a test, so these pin what a person
 * sees, with the Tauri boundary and the heavy libraries stubbed.
 *
 * App keeps a module-level "launch open ran" promise, so each test loads a
 * fresh copy of the module graph (React included) with `vi.resetModules`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  unlisten: vi.fn(),
  dragHandler: undefined as ((e: { payload: unknown }) => void) | undefined,
  dragFails: false,
  shellProps: [] as { dragOver: boolean }[],
  openAtLaunch: vi.fn(),
  restoreBuffers: vi.fn(),
  keeping: { stop: vi.fn(), discard: vi.fn() },
  listenForOpenedFiles: vi.fn(),
  checkForUpdates: vi.fn(),
  runStartupEmbedIndex: vi.fn(),
  detectProvider: vi.fn(),
  installCloseGuard: vi.fn(),
  startDocTypeSync: vi.fn(),
  watchWikilinkChanges: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: m.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    m.listeners.set(name, cb);
    return m.unlisten;
  }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (cb: (e: { payload: unknown }) => void) => {
      if (m.dragFails) throw new Error("no webview");
      m.dragHandler = cb;
      return m.unlisten;
    },
  }),
}));
vi.mock("./components/layout/Shell", () => ({
  Shell: (props: { dragOver: boolean }) => {
    m.shellProps.push(props);
    return null;
  },
}));
vi.mock("./mcp/bridge", () => ({ useMcpBridge: () => {} }));
vi.mock("./ai/registry", () => ({ detectProvider: m.detectProvider }));
vi.mock("./lib/closeGuard", () => ({ installCloseGuard: m.installCloseGuard }));
vi.mock("./lib/docTypeSync", () => ({ startDocTypeSync: m.startDocTypeSync }));
vi.mock("./lib/fileOpens", () => ({
  listenForOpenedFiles: m.listenForOpenedFiles,
  openOpenedFiles: vi.fn(),
}));
vi.mock("./lib/session", async (orig) => ({
  ...(await orig<typeof import("./lib/session")>()),
  openAtLaunch: m.openAtLaunch,
}));
vi.mock("./lib/unsavedBuffers", async (orig) => ({
  ...(await orig<typeof import("./lib/unsavedBuffers")>()),
  restoreBuffers: m.restoreBuffers,
  startKeepingBuffers: () => m.keeping,
}));
vi.mock("./lib/startupEmbedIndex", () => ({
  runStartupEmbedIndex: m.runStartupEmbedIndex,
}));
vi.mock("./lib/updater", () => ({ checkForUpdates: m.checkForUpdates }));
vi.mock("./lib/wikilink", () => ({ watchWikilinkChanges: m.watchWikilinkChanges }));

type Loaded = Awaited<ReturnType<typeof load>>;

/** A fresh module graph: App, its stores, React and the mount helpers. */
async function load() {
  vi.resetModules();
  const { act } = await import("react");
  const { createElement } = await import("react");
  const { mountRoot, unmountRoot } = await import("./lib/test-react");
  const { default: App } = await import("./App");
  const { useDocumentStore } = await import("./store/documentStore");
  const { useSettingsStore } = await import("./store/settingsStore");
  const { useToastStore } = await import("./store/toastStore");
  const { useActivationStore } = await import("./store/activationStore");
  const { useDigestStore } = await import("./store/digestStore");
  const { useSessionStore } = await import("./store/sessionStore");
  const { useRecentStore } = await import("./store/recentStore");
  return {
    act,
    createElement,
    mountRoot,
    unmountRoot,
    App,
    useDocumentStore,
    useSettingsStore,
    useToastStore,
    useActivationStore,
    useDigestStore,
    useSessionStore,
    useRecentStore,
  };
}

let mounted: { host: HTMLElement; root: import("react-dom/client").Root; l: Loaded }[] =
  [];

async function mount(l: Loaded) {
  const { host, root } = l.mountRoot();
  mounted.push({ host, root, l });
  await l.act(async () => {
    root.render(l.createElement(l.App));
  });
  await l.act(async () => {
    await Promise.resolve();
  });
}

const flush = (l: Loaded) =>
  l.act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

const toasts = (l: Loaded) =>
  l.useToastStore.getState().toasts.map((t) => ({ kind: t.kind, text: t.message }));

const NO_RESTORE = { restored: [], gone: [], capped: 0 };

beforeEach(() => {
  m.listeners.clear();
  m.shellProps.length = 0;
  m.dragHandler = undefined;
  m.dragFails = false;
  for (const f of Object.values(m)) {
    if (typeof f === "function" && "mockReset" in f)
      (f as { mockReset(): void }).mockReset();
  }
  m.keeping.stop.mockReset();
  m.unlisten.mockReset();
  m.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "take_pending_files") return [];
    return undefined;
  });
  m.openAtLaunch.mockResolvedValue(NO_RESTORE);
  m.restoreBuffers.mockResolvedValue({ restored: [], recovered: [] });
  m.listenForOpenedFiles.mockResolvedValue(m.unlisten);
  m.installCloseGuard.mockResolvedValue(() => {});
  m.watchWikilinkChanges.mockResolvedValue(() => {});
  m.detectProvider.mockResolvedValue({ id: "none", capabilities: {} });
  m.startDocTypeSync.mockReturnValue(() => {});
  localStorage.clear();
});

afterEach(() => {
  for (const { host, root, l } of mounted) l.unmountRoot(host, root);
  mounted = [];
  vi.useRealTimers();
});

describe("App launch", () => {
  it("opens the queued files and the saved session, then listens for live opens", async () => {
    const l = await load();
    const openPath = vi.fn().mockResolvedValue(undefined);
    l.useDocumentStore.setState({ openPath });
    m.invoke.mockImplementation(async (cmd: string) =>
      cmd === "take_pending_files" ? ["/n/a.md", "/n/b.md"] : undefined,
    );
    await mount(l);

    expect(m.openAtLaunch).toHaveBeenCalledTimes(1);
    expect(m.openAtLaunch.mock.calls[0][0]).toEqual(["/n/a.md", "/n/b.md"]);
    expect(m.listenForOpenedFiles).toHaveBeenCalledWith(openPath);
  });

  it("restores unsaved text after the session callback runs and says so", async () => {
    const l = await load();
    m.openAtLaunch.mockImplementation(
      async (_p: string[], _open: unknown, restoreAfter: () => Promise<void>) => {
        await restoreAfter();
        return NO_RESTORE;
      },
    );
    m.restoreBuffers.mockResolvedValue({ restored: ["/n/a.md"], recovered: [] });
    await mount(l);

    expect(m.restoreBuffers).toHaveBeenCalledTimes(1);
    expect(toasts(l).length).toBe(1);
  });

  it("reports a launch that fails instead of leaving a blank window", async () => {
    const l = await load();
    m.openAtLaunch.mockRejectedValue(new Error("disk gone"));
    await mount(l);

    const [t] = toasts(l);
    expect(t.kind).toBe("error");
    expect(t.text).toContain("disk gone");
    // The window still renders.
    expect(m.shellProps.length).toBeGreaterThan(0);
  });

  it("warns, at error level, when saved tabs are gone", async () => {
    const l = await load();
    m.openAtLaunch.mockResolvedValue({ restored: [], gone: ["/n/old.md"], capped: 0 });
    await mount(l);

    const all = toasts(l);
    expect(all.length).toBe(1);
    expect(all[0].kind).toBe("error");
    expect(all[0].text).toContain("old.md");
  });

  it("saves the tab set only after the launch restore, not before", async () => {
    const l = await load();
    const save = vi.fn();
    l.useSessionStore.setState({ save });
    let finish!: (v: typeof NO_RESTORE) => void;
    m.openAtLaunch.mockReturnValue(new Promise((r) => (finish = r)));
    await mount(l);

    // A tab change while the restore is still running must not be persisted:
    // it would overwrite the session being restored.
    l.useDocumentStore.setState({ tabs: [] });
    expect(save).not.toHaveBeenCalled();

    await l.act(async () => {
      finish(NO_RESTORE);
      await Promise.resolve();
    });
    await flush(l);
    l.useDocumentStore.setState({
      tabs: [{ id: "t1", path: "/n/a.md", viewMode: "preview" } as never],
      activeId: "t1",
    });
    expect(save).toHaveBeenCalledWith(
      [{ path: "/n/a.md", viewMode: "preview" }],
      "/n/a.md",
    );
  });

  it("runs the launch open once however often App mounts (StrictMode)", async () => {
    const l = await load();
    await mount(l);
    await mount(l);

    expect(
      m.invoke.mock.calls.filter(([c]) => c === "take_pending_files"),
    ).toHaveLength(1);
    expect(m.openAtLaunch).toHaveBeenCalledTimes(1);
  });

  it("stops listening and keeping buffers when unmounted", async () => {
    const l = await load();
    await mount(l);
    const { host, root } = mounted.pop() as (typeof mounted)[number];
    l.unmountRoot(host, root);

    expect(m.keeping.stop).toHaveBeenCalled();
    expect(m.unlisten).toHaveBeenCalled();
  });
});

describe("App on-disk events", () => {
  it("re-reads the open file when it changes on disk", async () => {
    const l = await load();
    const refreshFromDisk = vi.fn().mockResolvedValue(undefined);
    l.useDocumentStore.setState({ refreshFromDisk });
    await mount(l);
    await flush(l);

    m.listeners.get("file-changed")?.({ payload: "/n/a.md" });
    expect(refreshFromDisk).toHaveBeenCalledWith("/n/a.md");
  });

  it("follows a rename instead of showing the file as gone", async () => {
    const l = await load();
    const followRename = vi.fn().mockResolvedValue(undefined);
    l.useDocumentStore.setState({ followRename });
    await mount(l);
    await flush(l);

    m.listeners.get("file-renamed")?.({ payload: { from: "/n/a.md", to: "/n/b.md" } });
    expect(followRename).toHaveBeenCalledWith("/n/a.md", "/n/b.md");
  });

  it("names the feature when an event listener cannot be registered", async () => {
    const l = await load();
    const ev = await import("@tauri-apps/api/event");
    vi.mocked(ev.listen).mockRejectedValue(new Error("ipc down"));
    await mount(l);
    await flush(l);

    const texts = toasts(l).map((t) => t.text);
    expect(texts.some((t) => t.includes("file changes"))).toBe(true);
    expect(texts.some((t) => t.includes("file renames"))).toBe(true);
  });
});

describe("App drag and drop", () => {
  const dragOver = (_l: Loaded) => m.shellProps.at(-1)?.dragOver;

  it("shows the drop state while dragging and clears it on leave", async () => {
    const l = await load();
    await mount(l);
    await flush(l);
    expect(dragOver(l)).toBe(false);

    await l.act(async () => m.dragHandler?.({ payload: { type: "over" } }));
    expect(dragOver(l)).toBe(true);
    await l.act(async () => m.dragHandler?.({ payload: { type: "leave" } }));
    expect(dragOver(l)).toBe(false);
  });

  it("opens the Markdown file among the dropped paths, not the first one", async () => {
    const l = await load();
    const openPath = vi.fn().mockResolvedValue(undefined);
    l.useDocumentStore.setState({ openPath });
    await mount(l);
    await flush(l);

    await l.act(async () =>
      m.dragHandler?.({
        payload: { type: "drop", paths: ["/n/pic.png", "/n/Notes.MD"] },
      }),
    );
    expect(openPath).toHaveBeenCalledWith("/n/Notes.MD");
    expect(dragOver(l)).toBe(false);
  });

  it("falls back to the first path so the open error explains a non-Markdown drop", async () => {
    const l = await load();
    const openPath = vi.fn().mockRejectedValue(new Error("not a Markdown file"));
    l.useDocumentStore.setState({ openPath });
    await mount(l);
    await flush(l);

    await l.act(async () =>
      m.dragHandler?.({ payload: { type: "drop", paths: ["/n/pic.png"] } }),
    );
    await flush(l);
    expect(openPath).toHaveBeenCalledWith("/n/pic.png");
    const last = toasts(l).at(-1);
    expect(last?.kind).toBe("error");
    expect(last?.text).toContain("Could not open the dropped file");
    expect(last?.text).toContain("not a Markdown file");
  });

  it("ignores an empty drop", async () => {
    const l = await load();
    const openPath = vi.fn();
    l.useDocumentStore.setState({ openPath });
    await mount(l);
    await flush(l);

    await l.act(async () => m.dragHandler?.({ payload: { type: "drop", paths: [] } }));
    expect(openPath).not.toHaveBeenCalled();
  });

  it("says so when drag and drop cannot be set up", async () => {
    const l = await load();
    m.dragFails = true;
    await mount(l);
    await flush(l);

    expect(toasts(l).some((t) => t.text.includes("dropped files"))).toBe(true);
  });
});

describe("App chrome", () => {
  it("applies the theme and typography to the document root", async () => {
    const l = await load();
    l.useSettingsStore.setState({ theme: "midnight", fontSize: 19, contentWidth: 777 });
    await mount(l);

    const root = document.documentElement;
    expect(root.dataset.theme).toBe("midnight");
    expect(root.style.getPropertyValue("--content-font-size")).toBe("19px");
    expect(root.style.getPropertyValue("--content-width")).toBe("777px");

    await l.act(async () =>
      l.useSettingsStore.setState({ theme: "sepia", fontSize: 15 }),
    );
    expect(root.dataset.theme).toBe("sepia");
    expect(root.style.getPropertyValue("--content-font-size")).toBe("15px");
  });

  it("checks for updates, detects the AI provider and indexes shortly after launch, not at once", async () => {
    vi.useFakeTimers();
    const l = await load();
    await mount(l);

    expect(m.checkForUpdates).not.toHaveBeenCalled();
    expect(m.runStartupEmbedIndex).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2600);
    expect(m.detectProvider).toHaveBeenCalledTimes(1);
    expect(m.checkForUpdates).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(m.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(m.runStartupEmbedIndex).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(m.runStartupEmbedIndex).toHaveBeenCalledTimes(1);
  });

  it("cancels the delayed startup work when closed before it fires", async () => {
    vi.useFakeTimers();
    const l = await load();
    await mount(l);
    const { host, root } = mounted.pop() as (typeof mounted)[number];
    l.unmountRoot(host, root);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(m.checkForUpdates).not.toHaveBeenCalled();
    expect(m.detectProvider).not.toHaveBeenCalled();
    expect(m.runStartupEmbedIndex).not.toHaveBeenCalled();
  });

  it("builds the digest from the previous launch, and not on the first run", async () => {
    const l = await load();
    const generate = vi.fn();
    l.useDigestStore.setState({ generate });
    l.useActivationStore.setState({ touchLastSeen: () => null });
    await mount(l);
    expect(generate).not.toHaveBeenCalled();

    const l2 = await load();
    const generate2 = vi.fn();
    l2.useDigestStore.setState({ generate: generate2 });
    l2.useActivationStore.setState({ touchLastSeen: () => 1234 });
    await mount(l2);
    expect(generate2).toHaveBeenCalledWith(1234);
  });
});
