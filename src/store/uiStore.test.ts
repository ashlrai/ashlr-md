import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "./uiStore";

function reset() {
  useUiStore.setState(useUiStore.getInitialState(), true);
}

/** Every flag the store holds, set away from its default. */
const EVERYTHING_OPEN = {
  exportOpen: true,
  exportFormat: "pdf",
  settingsOpen: true,
  shortcutsOpen: true,
  commandPaletteOpen: true,
  activityOpen: true,
  outlineOpen: true,
  searchOpen: true,
  findOpen: true,
  zenMode: true,
  currentDocType: "PLAN",
} as const;

describe("uiStore", () => {
  beforeEach(reset);

  it("starts with every overlay closed and a generic document", () => {
    expect(useUiStore.getState()).toMatchObject({
      exportOpen: false,
      exportFormat: null,
      settingsOpen: false,
      shortcutsOpen: false,
      commandPaletteOpen: false,
      activityOpen: false,
      outlineOpen: false,
      searchOpen: false,
      findOpen: false,
      zenMode: false,
      currentDocType: "GENERIC",
    });
  });

  it("reset restores all UI state defaults after changes", () => {
    useUiStore.setState(EVERYTHING_OPEN);

    reset();

    expect(
      Object.entries(useUiStore.getState()).filter(([, v]) => typeof v !== "function"),
    ).toEqual(
      Object.entries(useUiStore.getInitialState()).filter(
        ([, v]) => typeof v !== "function",
      ),
    );
    useUiStore.getState().openSettings();
    expect(useUiStore.getState().settingsOpen).toBe(true);
  });

  // ── Export dialog ───────────────────────────────────────────────────────

  it("openExport remembers the format an agent or command asked for", () => {
    useUiStore.getState().openExport("docx");
    expect(useUiStore.getState()).toMatchObject({
      exportOpen: true,
      exportFormat: "docx",
    });
  });

  it("openExport with no format opens the dialog with nothing pre-selected", () => {
    useUiStore.getState().openExport("epub");
    useUiStore.getState().openExport();
    expect(useUiStore.getState()).toMatchObject({
      exportOpen: true,
      exportFormat: null,
    });
    useUiStore.getState().openExport(null);
    expect(useUiStore.getState().exportFormat).toBeNull();
  });

  it("closeExport forgets the format, so the next open does not inherit it", () => {
    useUiStore.getState().openExport("html");
    useUiStore.getState().closeExport();
    expect(useUiStore.getState()).toMatchObject({
      exportOpen: false,
      exportFormat: null,
    });
  });

  // ── Settings panel ──────────────────────────────────────────────────────

  it("openSettings / closeSettings toggle the settings panel", () => {
    expect(useUiStore.getState().settingsOpen).toBe(false);
    useUiStore.getState().openSettings();
    expect(useUiStore.getState().settingsOpen).toBe(true);
    useUiStore.getState().closeSettings();
    expect(useUiStore.getState().settingsOpen).toBe(false);
  });

  // ── Shortcut sheet ──────────────────────────────────────────────────────

  it("opening the shortcut sheet closes the command palette it was run from", () => {
    useUiStore.getState().openCommandPalette();
    useUiStore.getState().openShortcuts();
    expect(useUiStore.getState()).toMatchObject({
      shortcutsOpen: true,
      commandPaletteOpen: false,
    });
    useUiStore.getState().closeShortcuts();
    expect(useUiStore.getState()).toMatchObject({
      shortcutsOpen: false,
      commandPaletteOpen: false,
    });
  });

  // ── Find bar ────────────────────────────────────────────────────────────

  it("openFind / closeFind toggle the in-document find bar", () => {
    useUiStore.getState().openFind();
    expect(useUiStore.getState().findOpen).toBe(true);
    useUiStore.getState().closeFind();
    expect(useUiStore.getState().findOpen).toBe(false);
  });

  it("opening and closing find leaves every other overlay as it was", () => {
    useUiStore.setState({ ...EVERYTHING_OPEN, findOpen: false });
    const before = { ...useUiStore.getState() };

    useUiStore.getState().openFind();
    expect(useUiStore.getState()).toEqual({ ...before, findOpen: true });

    useUiStore.getState().closeFind();
    expect(useUiStore.getState()).toEqual(before);
  });

  // ── Activity / Outline / Search share the left dock ─────────────────────

  const DOCK = [
    { flag: "activityOpen", toggle: "toggleActivity", close: "closeActivity" },
    { flag: "outlineOpen", toggle: "toggleOutline", close: "closeOutline" },
    { flag: "searchOpen", toggle: "toggleSearch", close: "closeSearch" },
  ] as const;
  const dock = () => {
    const s = useUiStore.getState();
    return {
      activityOpen: s.activityOpen,
      outlineOpen: s.outlineOpen,
      searchOpen: s.searchOpen,
    };
  };
  const ALL_CLOSED = { activityOpen: false, outlineOpen: false, searchOpen: false };

  it.each(DOCK)("$toggle opens its panel in place of the other two", ({
    flag,
    toggle,
  }) => {
    useUiStore.setState({ activityOpen: true, outlineOpen: true, searchOpen: true });
    useUiStore.setState({ [flag]: false });
    useUiStore.getState()[toggle]();
    expect(dock()).toEqual({ ...ALL_CLOSED, [flag]: true });
  });

  it.each(DOCK)("$toggle on an open panel leaves the dock empty", ({
    flag,
    toggle,
  }) => {
    useUiStore.setState({ [flag]: true });
    useUiStore.getState()[toggle]();
    expect(dock()).toEqual(ALL_CLOSED);
  });

  it.each(DOCK)("$close closes its own panel and no other", ({ flag, close }) => {
    useUiStore.setState({ activityOpen: true, outlineOpen: true, searchOpen: true });
    useUiStore.getState()[close]();
    expect(dock()).toEqual({
      activityOpen: true,
      outlineOpen: true,
      searchOpen: true,
      [flag]: false,
    });
  });

  it("only one dock panel is open after any run of toggles", () => {
    for (const { toggle } of [...DOCK, ...DOCK].reverse()) {
      useUiStore.getState()[toggle]();
      expect(Object.values(dock()).filter(Boolean).length).toBeLessThanOrEqual(1);
    }
  });

  it("openActivity closes outline and search", () => {
    useUiStore.setState({ outlineOpen: true, searchOpen: true });
    useUiStore.getState().openActivity();
    expect(dock()).toEqual({ ...ALL_CLOSED, activityOpen: true });
  });

  it("the dock does not touch overlays outside it", () => {
    useUiStore.setState({ zenMode: true, findOpen: true, settingsOpen: true });
    useUiStore.getState().toggleSearch();
    expect(useUiStore.getState()).toMatchObject({
      zenMode: true,
      findOpen: true,
      settingsOpen: true,
    });
  });

  // ── Zen mode ────────────────────────────────────────────────────────────

  it("toggleZen flips distraction-free mode", () => {
    expect(useUiStore.getState().zenMode).toBe(false);
    useUiStore.getState().toggleZen();
    expect(useUiStore.getState().zenMode).toBe(true);
    useUiStore.getState().toggleZen();
    expect(useUiStore.getState().zenMode).toBe(false);
  });

  it("openZen / closeZen set zen mode unconditionally", () => {
    useUiStore.getState().openZen();
    useUiStore.getState().openZen();
    expect(useUiStore.getState().zenMode).toBe(true);
    useUiStore.getState().closeZen();
    useUiStore.getState().closeZen();
    expect(useUiStore.getState().zenMode).toBe(false);
  });

  // ── Command palette ─────────────────────────────────────────────────────

  it("toggleCommandPalette flips the command palette", () => {
    useUiStore.getState().toggleCommandPalette();
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
    useUiStore.getState().toggleCommandPalette();
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });

  it("openCommandPalette / closeCommandPalette set it whatever it was", () => {
    useUiStore.getState().openCommandPalette();
    useUiStore.getState().openCommandPalette();
    expect(useUiStore.getState().commandPaletteOpen).toBe(true);
    useUiStore.getState().closeCommandPalette();
    useUiStore.getState().closeCommandPalette();
    expect(useUiStore.getState().commandPaletteOpen).toBe(false);
  });

  // ── Document kind ───────────────────────────────────────────────────────

  it("setCurrentDocType records the open document's kind and nothing else", () => {
    const before = { ...useUiStore.getState() };
    useUiStore.getState().setCurrentDocType("RUNBOOK");
    expect(useUiStore.getState()).toEqual({ ...before, currentDocType: "RUNBOOK" });
  });
});
