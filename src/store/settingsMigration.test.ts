import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_TEMPLATE_ID } from "../lib/exportTemplateIds";
import {
  isDefaultPromptSnoozed,
  NEVER_ASK_DEFAULT,
  useSettingsStore,
} from "./settingsStore";

// What a user sees after updating the app: the settings file an older
// version wrote is read, migrated and sanitized, never thrown away.

const KEY = "mdopener-settings";

async function load(file: unknown) {
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  localStorage.setItem(KEY, JSON.stringify(file));
  await useSettingsStore.persist.rehydrate();
  return useSettingsStore.getState();
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("settings from an older app version", () => {
  it("keeps a v0 user's 'never ask' choice about the default handler", async () => {
    const s = await load({
      state: { theme: "sepia", defaultPromptDismissed: true },
      version: 0,
    });
    expect(s.theme).toBe("sepia");
    expect(s.defaultPromptSnoozedUntil).toBe(NEVER_ASK_DEFAULT);
    expect(isDefaultPromptSnoozed(s.defaultPromptSnoozedUntil)).toBe(true);
    expect(s).not.toHaveProperty("defaultPromptDismissed");
  });

  it("asks again for a v0 user who never dismissed the prompt", async () => {
    const s = await load({ state: { defaultPromptDismissed: false }, version: 0 });
    expect(s.defaultPromptSnoozedUntil).toBeNull();
    expect(isDefaultPromptSnoozed(s.defaultPromptSnoozedUntil)).toBe(false);
  });

  it("gives every setting added since the file's version its default", async () => {
    const s = await load({ state: { theme: "midnight" }, version: 1 });
    expect(s.theme).toBe("midnight");
    expect(s.userTemplates).toEqual([]);
    expect(s.activeTemplateId).toBe(NO_TEMPLATE_ID);
    expect(s.pasteImageTarget).toBe("doc-relative");
    expect(s.linterConfig).toEqual({ disabledRules: [] });
    expect(s.epubEnabled).toBe(true);
    expect(s.customSnippets).toEqual([]);
    expect(s.disabledProfileIds).toEqual([]);
    // Existing installs re-indexed on their own before the setting existed.
    expect(s.autoEmbedIndex).toBe(true);
  });

  it("does not overwrite a choice the older file already holds", async () => {
    const s = await load({
      state: { pasteImageTarget: "downloads", epubEnabled: false },
      version: 2,
    });
    expect(s.pasteImageTarget).toBe("downloads");
    expect(s.epubEnabled).toBe(false);
  });

  it("drops disabled export profiles that no longer exist", async () => {
    const s = await load({
      state: { disabledProfileIds: ["slack-html", "removed-profile", 7] },
      version: 7,
    });
    expect(s.disabledProfileIds).toEqual(["slack-html"]);
  });
});

describe("settings with malformed entries", () => {
  it("keeps well-formed values and ignores the rest, key by key", async () => {
    const s = await load({
      state: {
        vaultRoot: "",
        defaultPromptSnoozedUntil: "tomorrow",
        pasteImageTarget: "desktop",
        notificationsEnabled: "yes",
        autoEmbedIndex: false,
        userTemplates: [
          { id: "a", name: "A", css: "p{}", builtin: true },
          { id: "b", name: 3, css: "" },
          null,
        ],
        customSnippets: [
          { label: "ok", template: "t", detail: "d" },
          { label: "bad-detail", template: "t", detail: 1 },
        ],
        fontSize: Number.NaN,
      },
      version: 8,
    });
    expect(s.vaultRoot).toBe(useSettingsStore.getInitialState().vaultRoot);
    expect(s.defaultPromptSnoozedUntil).toBeNull();
    expect(s.pasteImageTarget).toBe("doc-relative");
    expect(s.notificationsEnabled).toBe(true);
    expect(s.autoEmbedIndex).toBe(false);
    // A template from a file is never one of the app's own.
    expect(s.userTemplates).toEqual([
      { id: "a", name: "A", css: "p{}", builtin: false },
    ]);
    expect(s.customSnippets).toEqual([{ label: "ok", template: "t", detail: "d" }]);
    expect(s.fontSize).toBe(useSettingsStore.getInitialState().fontSize);
  });

  it("accepts a vault folder and a snooze time", async () => {
    const until = Date.now() + 60_000;
    const s = await load({
      state: { vaultRoot: "/notes", defaultPromptSnoozedUntil: until },
      version: 8,
    });
    expect(s.vaultRoot).toBe("/notes");
    expect(isDefaultPromptSnoozed(s.defaultPromptSnoozedUntil)).toBe(true);
  });
});

describe("settings storage that cannot be written", () => {
  beforeEach(() => {
    useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  });

  it("still applies a change when the storage is full", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => useSettingsStore.getState().setFontSize(20)).not.toThrow();
    expect(useSettingsStore.getState().fontSize).toBe(20);
  });
});
