/**
 * The CLI section of Preferences is where a person installs `mdopen`, the
 * terminal companion that opens files in the app. These tests pin the flow:
 * one click runs the install, the button can't be double-fired while it runs,
 * and the outcome — the installed path or the error — is told to the user.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { CliSection } from "./CliSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const installButton = () => {
  const btn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("mdopen"),
  );
  expect(btn).not.toBeNull();
  return btn!;
};

beforeEach(() => {
  invoke.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render() {
  await act(async () => root.render(createElement(CliSection)));
}

describe("Preferences: CLI install", () => {
  it("describes mdopen and offers an enabled install button", async () => {
    await render();
    expect(host.textContent).toContain("mdopen");
    expect(installButton().disabled).toBe(false);
    expect(installButton().getAttribute("aria-busy")).toBe("false");
  });

  it("installs via install_cli and reports where it landed", async () => {
    invoke.mockResolvedValue("/usr/local/bin/mdopen");
    await render();

    await act(async () => installButton().click());

    expect(invoke).toHaveBeenCalledWith("install_cli");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Installed at");
    expect(host.textContent).toContain("/usr/local/bin/mdopen");
    expect(installButton().disabled).toBe(false);
  });

  it("keeps the button busy and unfireable while the install runs", async () => {
    let release!: (path: string) => void;
    invoke.mockReturnValue(new Promise((r) => (release = r)));
    await render();

    await act(async () => {
      installButton().click();
    });
    // The click kicked off async work; while pending the button is disabled.
    expect(installButton().disabled).toBe(true);
    expect(installButton().getAttribute("aria-busy")).toBe("true");

    await act(async () => release("/opt/mdopen"));
    expect(installButton().disabled).toBe(false);
    expect(host.textContent).toContain("/opt/mdopen");
  });

  it("a failed install says why and leaves the button usable", async () => {
    invoke.mockRejectedValue(new Error("no write permission on /usr/local/bin"));
    await render();

    await act(async () => installButton().click());

    expect(host.textContent).toContain("no write permission on /usr/local/bin");
    expect(host.textContent).not.toContain("Installed at");
    expect(installButton().disabled).toBe(false);
  });
});
