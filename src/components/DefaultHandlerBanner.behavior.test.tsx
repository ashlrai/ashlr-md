/**
 * The "make Ashlr MD your default Markdown app" banner is the first thing a
 * person sees on a machine where the app is not yet the default. Its one hard
 * rule: it may only appear on a definitive `not-default` — a detection that
 * cannot answer (`unknown`) must look exactly like `default`. These tests pin
 * that contract and the actions on the banner, driving it through the IPC
 * boundary the way the app does.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import type { DefaultHandlerStatus } from "../lib/defaultHandler";
import { NEVER_ASK_DEFAULT, useSettingsStore } from "../store/settingsStore";
import { DefaultHandlerBanner } from "./DefaultHandlerBanner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const NOT_DEFAULT: DefaultHandlerStatus = {
  state: "not-default",
  reason: "ok",
  canSet: true,
};
const DEFAULT: DefaultHandlerStatus = { state: "default", reason: "ok", canSet: true };
const UNKNOWN: DefaultHandlerStatus = {
  state: "unknown",
  reason: "dev-unbundled",
  canSet: false,
};

/** Route the three default-handler commands; anything else is a test bug. */
function stubStatus(status: DefaultHandlerStatus | (() => DefaultHandlerStatus)) {
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "default_handler_status") {
      return Promise.resolve(typeof status === "function" ? status() : status);
    }
    if (cmd === "set_default_md_handler") return Promise.resolve();
    if (cmd === "open_default_apps_help") return Promise.resolve();
    return Promise.reject(new Error(`unexpected command ${cmd}`));
  });
}

const banner = () => host.querySelector<HTMLElement>(".change-banner");
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(label),
  );

beforeEach(() => {
  useSettingsStore.setState({ defaultPromptSnoozedUntil: null });
  invoke.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useSettingsStore.setState({ defaultPromptSnoozedUntil: null });
});

async function render() {
  await act(async () => root.render(createElement(DefaultHandlerBanner)));
}

describe("DefaultHandlerBanner", () => {
  it("shows the prompt with a polite status role on a definitive not-default", async () => {
    stubStatus(NOT_DEFAULT);
    await render();
    const el = banner();
    expect(el).not.toBeNull();
    expect(el?.getAttribute("role")).toBe("status");
    expect(el?.getAttribute("aria-live")).toBe("polite");
    expect(el?.textContent).toContain("Make Ashlr MD your default for Markdown files");
  });

  it("stays hidden while the app already is the default", async () => {
    stubStatus(DEFAULT);
    await render();
    expect(banner()).toBeNull();
  });

  it("stays hidden when detection cannot answer — never nags on `unknown`", async () => {
    stubStatus(UNKNOWN);
    await render();
    expect(banner()).toBeNull();
  });

  it("stays hidden when the status IPC itself fails", async () => {
    invoke.mockRejectedValue(new Error("ipc down"));
    await render();
    expect(banner()).toBeNull();
  });

  it("never appears while the prompt is snoozed", async () => {
    useSettingsStore.setState({
      defaultPromptSnoozedUntil: Date.now() + 60_000,
    });
    stubStatus(NOT_DEFAULT);
    await render();
    expect(banner()).toBeNull();
  });

  it("Make Default registers the app and confirms once the OS agrees", async () => {
    let status = NOT_DEFAULT;
    stubStatus(() => status);
    await render();

    await act(async () => {
      status = DEFAULT;
      button("Make Default")!.click();
    });

    expect(invoke).toHaveBeenCalledWith("set_default_md_handler");
    expect(banner()?.textContent).toContain("Set as default!");
  });

  it("asks for system confirmation when the OS still reports not-default", async () => {
    stubStatus(NOT_DEFAULT);
    await render();
    await act(async () => button("Make Default")!.click());

    expect(invoke).toHaveBeenCalledWith("set_default_md_handler");
    expect(banner()?.textContent).toContain(
      "Almost there: confirm Ashlr MD in the system settings",
    );
  });

  it("a failed registration surfaces the error instead of pretending success", async () => {
    stubStatus(NOT_DEFAULT);
    invoke.mockImplementation((cmd: string) =>
      cmd === "set_default_md_handler"
        ? Promise.reject(new Error("helper missing"))
        : cmd === "default_handler_status"
          ? Promise.resolve(NOT_DEFAULT)
          : Promise.resolve(),
    );
    await render();
    await act(async () => button("Make Default")!.click());

    expect(banner()?.textContent).toContain("helper missing");
    expect(banner()?.textContent).not.toContain("Set as default!");
  });

  it("an error message does not pin the banner past a dismissal", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "set_default_md_handler"
        ? Promise.reject(new Error("helper missing"))
        : cmd === "default_handler_status"
          ? Promise.resolve(NOT_DEFAULT)
          : Promise.resolve(),
    );
    await render();
    await act(async () => button("Make Default")!.click());
    expect(banner()?.textContent).toContain("helper missing");

    // "Not now" is still offered alongside the error; it must actually dismiss.
    await act(async () => button("Not now")!.click());
    expect(banner()).toBeNull();
  });

  it("offers 'Show me how' when the platform cannot set the default itself", async () => {
    stubStatus({ state: "not-default", reason: "needs-manual", canSet: false });
    await render();

    await act(async () => button("Show me how")!.click());
    expect(invoke).toHaveBeenCalledWith("open_default_apps_help");
    expect(banner()?.textContent).toContain(
      "Almost there: confirm Ashlr MD in the system settings",
    );
  });

  it("'Not now' snoozes the prompt for a fortnight and hides it", async () => {
    stubStatus(NOT_DEFAULT);
    await render();
    await act(async () => button("Not now")!.click());

    expect(banner()).toBeNull();
    const until = useSettingsStore.getState().defaultPromptSnoozedUntil;
    expect(until).not.toBeNull();
    const twoWeeks = 14 * 24 * 60 * 60 * 1000;
    expect(until! - Date.now()).toBeGreaterThan(twoWeeks - 60_000);
    expect(until! - Date.now()).toBeLessThanOrEqual(twoWeeks);
  });

  it("'Don't ask again' dismisses the prompt permanently", async () => {
    stubStatus(NOT_DEFAULT);
    await render();
    await act(async () => button("Don't ask again")!.click());

    expect(banner()).toBeNull();
    expect(useSettingsStore.getState().defaultPromptSnoozedUntil).toBe(
      NEVER_ASK_DEFAULT,
    );
  });

  it("self-heals on window focus once the OS reports default", async () => {
    let status = NOT_DEFAULT;
    stubStatus(() => status);
    await render();
    expect(banner()).not.toBeNull();

    status = DEFAULT;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(banner()).toBeNull();
  });
});
