/**
 * The CLI section of Preferences is where a person installs `mdopen`, the
 * terminal companion that opens files in the app. These tests pin the flow:
 * one click runs the install, the button can't be double-fired while it runs,
 * and the outcome — the installed path or the error — is told to the user,
 * with how to put the folder on PATH when it may not be there.
 */
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { mountRoot, unmountRoot } from "../../../lib/test-react";
import { CliSection } from "./CliSection";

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
  ({ host, root } = mountRoot());
});

afterEach(() => {
  unmountRoot(host, root);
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
    invoke.mockResolvedValue({ path: "/usr/local/bin/mdopen", pathNote: null });
    await render();

    await act(async () => installButton().click());

    expect(invoke).toHaveBeenCalledWith("install_cli");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Installed at");
    expect(host.textContent).toContain("/usr/local/bin/mdopen");
    expect(host.textContent).not.toContain("PATH");
    expect(installButton().disabled).toBe(false);
  });

  it("says how to put an install off PATH on it", async () => {
    // The bug: an install into ~/.local/bin said only "Installed at", and
    // `mdopen` then was "command not found" in a terminal.
    const note =
      "Add /Users/me/.local/bin to your PATH if it isn't already: run " +
      "`echo 'export PATH=\"/Users/me/.local/bin:$PATH\"' >> ~/.zshrc`, then " +
      "open a new terminal and run `mdopen --help`.";
    invoke.mockResolvedValue({ path: "/Users/me/.local/bin/mdopen", pathNote: note });
    await render();

    await act(async () => installButton().click());

    expect(host.textContent).toContain("/Users/me/.local/bin/mdopen");
    expect(host.textContent).toContain(note);
  });

  it("drops the PATH note when a later install fails", async () => {
    invoke.mockResolvedValueOnce({
      path: "/h/.local/bin/mdopen",
      pathNote: "Add it to PATH",
    });
    invoke.mockRejectedValueOnce(new Error("Read-only file system"));
    await render();

    await act(async () => installButton().click());
    expect(host.textContent).toContain("Add it to PATH");
    await act(async () => installButton().click());

    expect(host.textContent).toContain("Read-only file system");
    expect(host.textContent).not.toContain("Add it to PATH");
  });

  it("keeps the button busy and unfireable while the install runs", async () => {
    let release!: (done: { path: string; pathNote: string | null }) => void;
    invoke.mockReturnValue(new Promise((r) => (release = r)));
    await render();

    await act(async () => {
      installButton().click();
    });
    // The click kicked off async work; while pending the button is disabled.
    expect(installButton().disabled).toBe(true);
    expect(installButton().getAttribute("aria-busy")).toBe("true");

    await act(async () => release({ path: "/opt/mdopen", pathNote: null }));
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
