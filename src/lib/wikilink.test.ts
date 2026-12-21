// resolveWikilink: results are cached per (vault, dir, target); a found path
// is kept until invalidated, a miss only briefly, and an IPC failure never.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invokeMock(...a),
}));
const handlers = new Map<string, () => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (e: string, cb: () => void) => {
    handlers.set(e, cb);
    return () => handlers.delete(e);
  }),
}));
vi.mock("./vault", () => ({ effectiveVaultRoot: vi.fn(async () => "/vault") }));

import { useDocumentStore } from "../store/documentStore";
import {
  invalidateWikilinkCache,
  resolveWikilink,
  watchWikilinkChanges,
} from "./wikilink";

beforeEach(() => {
  vi.useFakeTimers();
  invalidateWikilinkCache();
  invokeMock.mockReset();
  handlers.clear();
  useDocumentStore.setState({ path: "/vault/notes/a.md" });
});
afterEach(() => vi.useRealTimers());

describe("resolveWikilink", () => {
  it("asks Rust with the doc's directory and the vault root", async () => {
    invokeMock.mockResolvedValue(["/vault/b.md"]);
    expect(await resolveWikilink("b")).toBe("/vault/b.md");
    expect(invokeMock).toHaveBeenCalledWith("resolve_wikilinks", {
      baseDir: "/vault/notes",
      targets: ["b"],
      vaultRoot: "/vault",
    });
  });

  it("resolves from fromPath when given, and from root-level and Windows paths", async () => {
    invokeMock.mockResolvedValue(["/x"]);
    await resolveWikilink("t", "/note.md");
    expect(invokeMock.mock.calls[0][1].baseDir).toBe("/");
    await resolveWikilink("t", "C:\\v\\n\\a.md");
    expect(invokeMock.mock.calls[1][1].baseDir).toBe("C:\\v\\n");
  });

  it("returns null without asking Rust when there is no document", async () => {
    useDocumentStore.setState({ path: null });
    expect(await resolveWikilink("b")).toBeNull();
    expect(await resolveWikilink("b", null)).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("caches a hit until the cache is invalidated", async () => {
    invokeMock.mockResolvedValue(["/vault/b.md"]);
    await resolveWikilink("b");
    vi.advanceTimersByTime(60 * 60 * 1000);
    await resolveWikilink("b");
    expect(invokeMock).toHaveBeenCalledTimes(1);
    invalidateWikilinkCache();
    await resolveWikilink("b");
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("caches a miss only briefly so a newly created note is found", async () => {
    invokeMock.mockResolvedValueOnce([null]).mockResolvedValueOnce(["/vault/new.md"]);
    expect(await resolveWikilink("new")).toBeNull();
    expect(await resolveWikilink("new")).toBeNull();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5001);
    expect(await resolveWikilink("new")).toBe("/vault/new.md");
  });

  it("does not cache an IPC failure", async () => {
    invokeMock
      .mockRejectedValueOnce(new Error("cold"))
      .mockResolvedValueOnce(["/vault/b.md"]);
    expect(await resolveWikilink("b")).toBeNull();
    expect(await resolveWikilink("b")).toBe("/vault/b.md");
  });

  it("asks once for the links a document resolves together", async () => {
    invokeMock.mockImplementation(async (_cmd: string, args: { targets: string[] }) =>
      args.targets.map((t) => (t === "gone" ? null : `/vault/${t}.md`)),
    );
    // As a rendered document's links do: all at once, one of them twice,
    // and an embedded note's from its own folder.
    const found = await Promise.all([
      resolveWikilink("b"),
      resolveWikilink("gone"),
      resolveWikilink("c"),
      resolveWikilink("b"),
      resolveWikilink("d", "/vault/sub/embedded.md"),
    ]);
    expect(found).toEqual([
      "/vault/b.md",
      null,
      "/vault/c.md",
      "/vault/b.md",
      "/vault/d.md",
    ]);
    expect(invokeMock.mock.calls).toEqual([
      [
        "resolve_wikilinks",
        { baseDir: "/vault/notes", targets: ["b", "gone", "c"], vaultRoot: "/vault" },
      ],
      [
        "resolve_wikilinks",
        { baseDir: "/vault/sub", targets: ["d"], vaultRoot: "/vault" },
      ],
    ]);
    // Each answer is cached under its own target.
    await Promise.all([resolveWikilink("b"), resolveWikilink("c")]);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("fails every link of a batch whose call fails, and caches none", async () => {
    invokeMock.mockImplementationOnce(() => {
      throw new Error("no IPC yet");
    });
    expect(await Promise.all([resolveWikilink("b"), resolveWikilink("c")])).toEqual([
      null,
      null,
    ]);
    invokeMock.mockResolvedValue(["/vault/b.md", "/vault/c.md"]);
    expect(await Promise.all([resolveWikilink("b"), resolveWikilink("c")])).toEqual([
      "/vault/b.md",
      "/vault/c.md",
    ]);
  });
});

describe("watchWikilinkChanges", () => {
  it("drops the cache once for a burst of file events, and stops on cleanup", async () => {
    invokeMock.mockResolvedValue(["/vault/b.md"]);
    await resolveWikilink("b");
    const stop = await watchWikilinkChanges();
    expect([...handlers.keys()].sort()).toEqual([
      "activity://file",
      "file-changed",
      "file-renamed",
    ]);
    handlers.get("file-changed")?.();
    handlers.get("activity://file")?.();
    await resolveWikilink("b");
    expect(invokeMock).toHaveBeenCalledTimes(1); // still inside the settle window
    vi.advanceTimersByTime(300);
    await resolveWikilink("b");
    expect(invokeMock).toHaveBeenCalledTimes(2);
    stop();
    expect(handlers.size).toBe(0);
  });
});
