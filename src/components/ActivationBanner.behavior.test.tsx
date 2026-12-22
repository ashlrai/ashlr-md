/**
 * The "watch this folder" nudge is the first-run path to the app's main loop
 * (agent output landing in a watched folder). It must show once, only to a new
 * user on an agent document, and must not run again after it is used or
 * dismissed. Driven as a person would: open a document, press a button.
 */
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { mountRoot, unmountRoot } from "../lib/test-react";
import { useActivationStore } from "../store/activationStore";
import { useActivityStore } from "../store/activityStore";
import { useDocumentStore } from "../store/documentStore";
import { useUiStore } from "../store/uiStore";
import { ActivationBanner } from "./ActivationBanner";

const PLAN = "# Migration plan\n\n- [ ] one\n- [x] two\n- [ ] three\n";
const PROSE = "# Notes\n\nJust some prose, no tasks.\n";

let host: HTMLDivElement;
let root: Root;

const banner = () => host.querySelector(".change-banner");
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label);

async function show(doc: { path: string | null; content: string }) {
  useDocumentStore.setState(doc);
  await act(async () => root.render(createElement(ActivationBanner)));
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  useActivationStore.setState({ activatedAt: null, agentPromptDismissed: false });
  useActivityStore.setState({ watchedDir: null });
  ({ host, root } = mountRoot());
});

afterEach(() => {
  unmountRoot(host, root);
});

describe("ActivationBanner", () => {
  it("offers to watch the folder of a plan to a first-time user", async () => {
    await show({ path: "/work/proj/plan.md", content: PLAN });
    expect(banner()?.textContent).toContain("agent plan");
    expect(button("Watch this folder")).toBeDefined();
  });

  it("stays away from ordinary prose and from a buffer with no file", async () => {
    await show({ path: "/work/proj/notes.md", content: PROSE });
    expect(banner()).toBeNull();
    await show({ path: null, content: PLAN });
    expect(banner()).toBeNull();
  });

  it("stays away once a folder is watched or the user has activated before", async () => {
    useActivityStore.setState({ watchedDir: "/work" });
    await show({ path: "/work/proj/plan.md", content: PLAN });
    expect(banner()).toBeNull();

    useActivityStore.setState({ watchedDir: null });
    useActivationStore.setState({ activatedAt: 123 });
    await act(async () => root.render(createElement(ActivationBanner)));
    expect(banner()).toBeNull();
  });

  it("watches the file's folder, opens the activity drawer and goes away for good", async () => {
    await show({ path: "/work/proj/plan.md", content: PLAN });
    useUiStore.setState({ activityOpen: false });
    await act(async () => button("Watch this folder")?.click());

    expect(invoke).toHaveBeenCalledWith("unwatch_directory");
    expect(useActivityStore.getState().watchedDir).toBe("/work/proj");
    expect(useActivationStore.getState().activatedAt).not.toBeNull();
    expect(useUiStore.getState().activityOpen).toBe(true);
    expect(banner()).toBeNull();
  });

  it("still watches when stopping a previous watch fails", async () => {
    invoke.mockRejectedValue(new Error("not watching"));
    await show({ path: "/work/proj/plan.md", content: PLAN });
    await act(async () => button("Watch this folder")?.click());

    expect(useActivityStore.getState().watchedDir).toBe("/work/proj");
  });

  it("is dismissed by Not now, and stays dismissed for that document and the next", async () => {
    await show({ path: "/work/proj/plan.md", content: PLAN });
    await act(async () => button("Not now")?.click());
    expect(banner()).toBeNull();
    expect(useActivationStore.getState().agentPromptDismissed).toBe(true);
    expect(useActivityStore.getState().watchedDir).toBeNull();

    await show({ path: "/work/other/plan2.md", content: PLAN });
    expect(banner()).toBeNull();
  });
});

describe("activationStore", () => {
  it("records the first run once and the previous launch each time", () => {
    const s = useActivationStore;
    s.setState({ firstRunAt: null, lastSeenAt: null });
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    s.getState().markFirstRun();
    vi.setSystemTime(2000);
    s.getState().markFirstRun();
    expect(s.getState().firstRunAt).toBe(1000);

    expect(s.getState().touchLastSeen()).toBeNull();
    vi.setSystemTime(3000);
    expect(s.getState().touchLastSeen()).toBe(2000);
    expect(s.getState().lastSeenAt).toBe(3000);
    vi.useRealTimers();
  });

  it("keeps the first activation time", () => {
    const s = useActivationStore;
    s.setState({ activatedAt: null });
    vi.useFakeTimers();
    vi.setSystemTime(5000);
    s.getState().markActivated();
    vi.setSystemTime(9000);
    s.getState().markActivated();
    expect(s.getState().activatedAt).toBe(5000);
    vi.useRealTimers();
  });
});
