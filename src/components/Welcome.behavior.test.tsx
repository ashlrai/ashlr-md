/**
 * The welcome screen — what every person sees with no document open, and the
 * routes out of it: watch a folder, open a file, reopen something recent, or
 * jump to the command palette. Exercised as a person would; the wiring is
 * asserted at the stores and the open dialog, not by reading internals.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

const { pickAndOpen } = vi.hoisted(() => ({ pickAndOpen: vi.fn() }));
vi.mock("../lib/openFile", () => ({ pickAndOpen }));

import { useDocumentStore } from "../store/documentStore";
import { useRecentStore } from "../store/recentStore";
import { useUiStore } from "../store/uiStore";
import { Welcome } from "./Welcome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const documentAtStart = useDocumentStore.getState();
const uiAtStart = useUiStore.getState();
const recentsAtStart = useRecentStore.getState().recents;

beforeEach(() => {
  pickAndOpen.mockClear();
  useUiStore.setState({
    activityOpen: false,
    commandPaletteOpen: false,
  });
  useRecentStore.setState({ recents: [] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDocumentStore.setState(documentAtStart, true);
  useUiStore.setState(uiAtStart, true);
  useRecentStore.setState({ recents: recentsAtStart });
});

async function render() {
  await act(async () => root.render(createElement(Welcome)));
}

function button(label: string): HTMLButtonElement {
  const el = [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(label),
  );
  expect(el, `button "${label}"`).toBeDefined();
  return el!;
}

describe("Welcome screen", () => {
  it("introduces the app and offers the two ways in", async () => {
    await render();
    expect(host.querySelector("h1")?.textContent).toBe("Ashlr MD");
    expect(host.textContent).toContain("agent’s Markdown");
    expect(button("Watch a folder")).toBeDefined();
    expect(button("Open a file")).toBeDefined();
  });

  it("opens the activity watcher on Watch a folder", async () => {
    await render();
    await act(async () => button("Watch a folder").click());
    expect(useUiStore.getState().activityOpen).toBe(true);
  });

  it("opens the file dialog on Open a file", async () => {
    await render();
    await act(async () => button("Open a file").click());
    expect(pickAndOpen).toHaveBeenCalledTimes(1);
  });

  it("opens the command palette from the shortcut hint", async () => {
    await render();
    const hint = host.querySelector<HTMLButtonElement>(".welcome-hint");
    expect(hint?.querySelector("kbd")).not.toBeNull();
    await act(async () => hint!.click());
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
  });

  it("lists no recents until a file has been opened before", async () => {
    await render();
    expect(host.querySelector(".recents")).toBeNull();
  });
});

describe("Welcome recents", () => {
  it("lists each recent by name with its folder, full path on hover", async () => {
    useRecentStore.setState({
      recents: [
        { path: "/Users/me/notes/plan.md", fileName: "plan.md", openedAt: 1 },
        { path: "/notes/todo.md", fileName: "todo.md", openedAt: 2 },
      ],
    });
    await render();

    const items = [...host.querySelectorAll<HTMLButtonElement>(".recent-item")];
    expect(items).toHaveLength(2);
    expect(items.map((el) => el.title)).toEqual([
      "/Users/me/notes/plan.md",
      "/notes/todo.md",
    ]);
    expect(items[0].querySelector(".recent-name")?.textContent).toBe("plan.md");
    // A deep folder is elided to its nearest two levels.
    expect(items[0].querySelector(".recent-dir")?.textContent).toBe("…/me/notes");
    expect(items[1].querySelector(".recent-dir")?.textContent).toBe("/notes");
  });

  it("reopens a recent at its path", async () => {
    const openPath = vi.fn().mockResolvedValue(null);
    useDocumentStore.setState({ openPath });
    useRecentStore.setState({
      recents: [{ path: "/a/b/plan.md", fileName: "plan.md", openedAt: 1 }],
    });
    await render();

    await act(async () =>
      host.querySelector<HTMLButtonElement>(".recent-item")!.click(),
    );
    expect(openPath).toHaveBeenCalledWith("/a/b/plan.md");
  });

  it("shows the folder of a recent kept as a Windows path", async () => {
    useRecentStore.setState({
      recents: [
        {
          path: "C:\\Users\\me\\docs\\plan.md",
          fileName: "plan.md",
          openedAt: 1,
        },
      ],
    });
    await render();

    expect(host.querySelector(".recent-dir")?.textContent).toBe("…/me/docs");
  });
});
