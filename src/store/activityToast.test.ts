/**
 * What the user is told when an agent writes a new Markdown file: one toast
 * per burst, a click that opens the file (or the activity drawer), and a
 * native notification only when the app is in the background and the user
 * allows them. Real toast, UI and settings stores; the file system, the
 * notifier and the document opener are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => vi.fn());
const openPath = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock("../lib/notify", () => ({ notifyAgentActivity: notify }));
vi.mock("../lib/activity", () => ({
  listMarkdownFiles: vi.fn(),
  scanMarkdownFiles: vi.fn(),
  ACTIVITY_EVENT: "activity://file",
}));
vi.mock("../lib/embedSearch", () => ({ embedIndex: vi.fn() }));
vi.mock("./documentStore", () => ({
  useDocumentStore: { getState: () => ({ openPath }) },
}));

import type { ActivityEvent } from "../lib/activity";
import { useActivityStore } from "./activityStore";
import { useSettingsStore } from "./settingsStore";
import { useToastStore } from "./toastStore";
import { useUiStore } from "./uiStore";

function created(name: string, mtimeMs = 1): ActivityEvent {
  return { path: `/w/${name}`, name, dir: "/w", mtimeMs, size: 1, kind: "created" };
}

const toasts = () => useToastStore.getState().toasts;
let focused = true;

describe("agent-written files: the toast and the notification", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    notify.mockClear();
    openPath.mockClear();
    focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    useToastStore.getState().clear();
    useUiStore.setState({ activityOpen: false });
    useSettingsStore.setState({ notificationsEnabled: true, autoEmbedIndex: false });
    useActivityStore.setState({ watchedDir: "/w", files: [], unseen: [] });
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("names a single new file, and clicking it opens that file and the drawer", () => {
    useActivityStore.getState().applyEvent(created("plan.md"));
    expect(toasts()).toHaveLength(0); // coalescing: nothing until the burst ends
    vi.advanceTimersByTime(700);
    expect(toasts().map((t) => t.message)).toEqual(["New: plan.md"]);

    toasts()[0].onClick?.();
    expect(openPath).toHaveBeenCalledWith("/w/plan.md");
    expect(useUiStore.getState().activityOpen).toBe(true);
  });

  it("counts a burst, and clicking it opens the drawer without opening any file", () => {
    for (const n of ["a.md", "b.md"])
      useActivityStore.getState().applyEvent(created(n));
    vi.advanceTimersByTime(700);
    expect(toasts().map((t) => t.message)).toEqual(["2 new files"]);

    toasts()[0].onClick?.();
    expect(useUiStore.getState().activityOpen).toBe(true);
    expect(openPath).not.toHaveBeenCalled();
  });

  it("stays quiet while the drawer is open, but not for an edit of a known file", () => {
    useUiStore.setState({ activityOpen: true });
    useActivityStore.getState().applyEvent(created("a.md"));
    vi.advanceTimersByTime(700);
    expect(toasts()).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
    expect(useActivityStore.getState().unseen).toEqual([]);

    useUiStore.setState({ activityOpen: false });
    useActivityStore.getState().applyEvent({ ...created("a.md", 2), kind: "modified" });
    useActivityStore.getState().applyEvent(created("a.md", 3)); // known path
    vi.advanceTimersByTime(700);
    expect(toasts()).toHaveLength(0);
  });

  it("sends a native notification only when the app is not focused", () => {
    useActivityStore.getState().applyEvent(created("a.md"));
    vi.advanceTimersByTime(700);
    expect(notify).not.toHaveBeenCalled(); // focused: the toast is enough

    focused = false;
    useActivityStore.getState().applyEvent(created("b.md"));
    vi.advanceTimersByTime(700);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("Ashlr MD", "b.md");
  });

  it("says how many files in the notification for a burst", () => {
    focused = false;
    for (const n of ["a.md", "b.md", "c.md"]) {
      useActivityStore.getState().applyEvent(created(n));
    }
    vi.advanceTimersByTime(700);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("Ashlr MD", "3 new files from your agent");
  });

  it("never notifies natively when the user turned notifications off", () => {
    focused = false;
    useSettingsStore.setState({ notificationsEnabled: false });
    useActivityStore.getState().applyEvent(created("a.md"));
    vi.advanceTimersByTime(700);
    expect(toasts()).toHaveLength(1); // the in-app toast still shows
    expect(notify).not.toHaveBeenCalled();
  });
});
