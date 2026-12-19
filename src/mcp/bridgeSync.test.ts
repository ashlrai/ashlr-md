// Behavior tests for the PUSH half of the MCP bridge (useMcpBridge): what the
// app tells the Rust IPC server, and when. Agents read `/content`, `/recent`
// and `/vault` from that state, so a missed or stale push is a wrong answer
// to an agent. bridge.test.ts covers the PULL half (events).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const react = vi.hoisted(() => ({ cleanup: undefined as undefined | (() => void) }));

// Run the hook's effect synchronously and keep its cleanup.
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  return {
    ...real,
    useEffect: (fn: () => unknown) => {
      const c = fn();
      react.cleanup = typeof c === "function" ? (c as () => void) : undefined;
    },
    useRef: (init: unknown) => ({ current: init }),
  };
});

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => Promise.resolve(invokeMock(...args)),
}));

const unlisten = vi.hoisted(() => vi.fn());
const listenGate = vi.hoisted(() => ({ release: null as null | (() => void) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    () =>
      new Promise((resolve) => {
        // Resolve now, or hold until a test releases the gate.
        if (listenGate.release === null) resolve(unlisten);
        else {
          const prev = listenGate.release;
          listenGate.release = () => {
            prev();
            resolve(unlisten);
          };
        }
      }),
  ),
}));

import { useActivityStore } from "../store/activityStore";
import { useDocumentStore } from "../store/documentStore";
import { useRecentStore } from "../store/recentStore";
import { useMcpBridge } from "./bridge";

function calls(cmd: string): Record<string, unknown>[] {
  return invokeMock.mock.calls
    .filter(([c]) => c === cmd)
    .map(([, args]) => args as Record<string, unknown>);
}

function mount(): () => void {
  // biome-ignore lint/correctness/useHookAtTopLevel: mocked React runs the effect synchronously.
  useMcpBridge();
  const c = react.cleanup;
  if (!c) throw new Error("useMcpBridge registered no cleanup");
  return c;
}

let unmount: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
  unlisten.mockReset();
  listenGate.release = null;
  useDocumentStore.setState({ path: "/notes/a.md", content: "# A" });
  useRecentStore.setState({ recents: [] });
});

afterEach(() => {
  unmount?.();
  unmount = null;
  vi.useRealTimers();
});

describe("useMcpBridge: document state push", () => {
  it("pushes the open document once on mount", () => {
    unmount = mount();
    expect(calls("mcp_sync_state")).toEqual([
      { path: "/notes/a.md", content: "# A", recents: [] },
    ]);
  });

  it("sends a null path (not undefined) when no file is open", () => {
    useDocumentStore.setState({ path: null, content: "" });
    unmount = mount();
    expect(calls("mcp_sync_state")[0]).toMatchObject({ path: null, content: "" });
  });

  it("debounces a burst of edits into one push of the latest content", () => {
    unmount = mount();
    invokeMock.mockClear();
    for (const content of ["# A1", "# A12", "# A123"]) {
      useDocumentStore.setState({ content });
      vi.advanceTimersByTime(100);
    }
    expect(calls("mcp_sync_state")).toHaveLength(0);
    vi.advanceTimersByTime(200);
    expect(calls("mcp_sync_state")).toEqual([
      { path: "/notes/a.md", content: "# A123", recents: [] },
    ]);
  });

  it("does not resend an unchanged document when other store state changes", () => {
    unmount = mount();
    invokeMock.mockClear();
    useDocumentStore.setState({ viewMode: "source", isDirty: true });
    vi.advanceTimersByTime(300);
    // Edited and then reverted inside the debounce window: nothing to send.
    useDocumentStore.setState({ content: "# A2" });
    useDocumentStore.setState({ content: "# A" });
    vi.advanceTimersByTime(300);
    expect(calls("mcp_sync_state")).toHaveLength(0);
  });

  it("resends after a failed push", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    unmount = mount();
    invokeMock.mockClear();
    invokeMock.mockRejectedValueOnce(new Error("ipc closed"));
    useDocumentStore.setState({ content: "# B" });
    await vi.advanceTimersByTimeAsync(300);
    useDocumentStore.setState({ viewMode: "source" });
    await vi.advanceTimersByTimeAsync(300);
    expect(calls("mcp_sync_state")).toHaveLength(2);
    warn.mockRestore();
  });

  it("pushes a change to the recent files list", () => {
    unmount = mount();
    invokeMock.mockClear();
    const recents = [{ path: "/notes/b.md", fileName: "b.md", openedAt: 1 }];
    useRecentStore.setState({ recents } as never);
    vi.advanceTimersByTime(200);
    expect(calls("mcp_sync_state")).toEqual([
      { path: "/notes/a.md", content: "# A", recents },
    ]);
  });

  it("keeps running when the push fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invokeMock.mockRejectedValue(new Error("ipc closed"));
    unmount = mount();
    await vi.runAllTimersAsync();
    expect(warn).toHaveBeenCalledWith(
      "[mcp bridge] mcp_sync_state failed:",
      expect.any(Error),
    );
    warn.mockRestore();
  });
});

describe("useMcpBridge: vault push", () => {
  it("sends only path, name and dir for each file, plus the cut flags", () => {
    useActivityStore.setState({
      watchedDir: "/vault",
      files: [
        { path: "/vault/x.md", name: "x.md", dir: "/vault", mtimeMs: 5, size: 9 },
      ],
      truncated: false,
      scanCut: false,
      depthCut: undefined,
    } as never);
    unmount = mount();
    const [vault] = calls("mcp_sync_vault");
    expect(vault).toMatchObject({
      watchedDir: "/vault",
      files: [{ path: "/vault/x.md", name: "x.md", dir: "/vault" }],
      truncated: false,
      scanCut: false,
      // A missing flag is reported as a plain false.
      depthCut: false,
    });
    expect(typeof vault.limit).toBe("number");
  });

  it("debounces vault changes and pushes the latest folder", () => {
    unmount = mount();
    invokeMock.mockClear();
    useActivityStore.setState({ watchedDir: "/one" } as never);
    useActivityStore.setState({ watchedDir: "/two" } as never);
    vi.advanceTimersByTime(199);
    expect(calls("mcp_sync_vault")).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(calls("mcp_sync_vault").map((v) => v.watchedDir)).toEqual(["/two"]);
  });
});

describe("useMcpBridge: unmount", () => {
  it("stops pushing after unmount and cancels pending pushes", () => {
    const cleanup = mount();
    invokeMock.mockClear();
    useDocumentStore.setState({ content: "# pending" });
    cleanup();
    vi.advanceTimersByTime(1000);
    useDocumentStore.setState({ content: "# after" });
    vi.advanceTimersByTime(1000);
    expect(calls("mcp_sync_state")).toHaveLength(0);
  });

  it("removes every event listener, even ones that register after unmount", async () => {
    listenGate.release = () => {};
    const cleanup = mount();
    cleanup();
    expect(unlisten).not.toHaveBeenCalled();
    listenGate.release?.();
    await vi.runAllTimersAsync();
    // Eight mcp:// events: open, present, review, set-content, edit,
    // stream-edit, stream-edit-apply, export.
    expect(unlisten).toHaveBeenCalledTimes(8);
  });

  it("removes listeners that registered before unmount", async () => {
    const cleanup = mount();
    await vi.runAllTimersAsync();
    cleanup();
    expect(unlisten).toHaveBeenCalledTimes(8);
  });
});
