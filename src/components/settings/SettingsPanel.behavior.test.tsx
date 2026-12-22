/**
 * Preferences is where a person changes how the app looks and connects it to
 * their agents. Pinned here: every section is on the page in order, the three
 * ways out (X, Done, a click on the backdrop) close it while a click inside
 * does not, and a change made in it reaches the settings the app reads.
 */
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { mountRoot, unmountRoot } from "../../lib/test-react";
import { useSettingsStore } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { SettingsPanel } from "./SettingsPanel";

let host: HTMLDivElement;
let root: Root;

const q = <T extends Element>(sel: string) => host.querySelector<T>(sel);

beforeEach(async () => {
  ({ host, root } = mountRoot());
  useUiStore.setState({ settingsOpen: true });
  // Async so the sections' load-on-mount effects settle inside act.
  await act(async () => root.render(createElement(SettingsPanel)));
});

afterEach(() => {
  unmountRoot(host, root);
});

describe("SettingsPanel", () => {
  it("is a labelled modal dialog titled Preferences", () => {
    const dialog = q<HTMLElement>('[role="dialog"]');
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const title = document.getElementById(
      dialog?.getAttribute("aria-labelledby") ?? "none",
    );
    expect(title?.textContent).toBe("Preferences");
  });

  it("lists every section, in order", () => {
    const titles = [
      ...host.querySelectorAll(".settings-section h3, .settings-section h2"),
    ]
      .map((h) => h.textContent?.trim())
      .filter(Boolean);
    expect(titles.slice(0, 7)).toEqual([
      "Appearance",
      "Command-line tool",
      "Default Markdown app",
      "Vault",
      "AI memory",
      "Semantic search",
      "AI agents (MCP)",
    ]);
    expect(titles).toContain("Export templates");
    expect(titles.at(-1)).toBe("Linter rules");
  });

  it("closes from the close button and from Done", async () => {
    await act(async () =>
      q<HTMLButtonElement>('[aria-label="Close preferences"]')?.click(),
    );
    expect(useUiStore.getState().settingsOpen).toBe(false);

    useUiStore.setState({ settingsOpen: true });
    await act(async () => q<HTMLButtonElement>(".settings-done-btn")?.click());
    expect(useUiStore.getState().settingsOpen).toBe(false);
  });

  it("closes on a click on the backdrop but not on one inside the panel", async () => {
    const down = (el: Element | null) =>
      act(async () => {
        el?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
    await down(q(".settings-panel"));
    await down(q(".settings-title"));
    expect(useUiStore.getState().settingsOpen).toBe(true);

    await down(q(".settings-backdrop"));
    expect(useUiStore.getState().settingsOpen).toBe(false);
  });

  it("applies a theme picked in it to the stored settings", async () => {
    const before = useSettingsStore.getState().theme;
    const radios = [...host.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios.length).toBeGreaterThan(1);
    const target = radios.find((r) => r.getAttribute("aria-checked") === "false");
    await act(async () => target?.click());
    expect(target?.getAttribute("aria-checked")).toBe("true");
    expect(
      radios.filter((r) => r.getAttribute("aria-checked") === "true"),
    ).toHaveLength(1);
    expect(useSettingsStore.getState().theme).not.toBe(before);
  });
});
