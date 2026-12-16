/**
 * checkForUpdates runs at startup and from the Check for Updates menu item.
 * Its promises to the user:
 *   - an update is never installed without a yes;
 *   - unsaved text is kept (flushed) before the relaunch that closes the window,
 *     and never before the install has succeeded;
 *   - offline, unpackaged or a failed download is silent and never throws.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const checkMock = vi.fn();
const askMock = vi.fn();
const relaunchMock = vi.fn();
const flushMock = vi.fn();

vi.mock("@tauri-apps/plugin-updater", () => ({ check: () => checkMock() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: (...a: unknown[]) => askMock(...a),
}));
vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: () => {
    calls.push("relaunch");
    return relaunchMock();
  },
}));
vi.mock("./unsavedBuffers", () => ({
  flushBuffers: () => {
    calls.push("flush");
    flushMock();
  },
}));

import { checkForUpdates } from "./updater";

function update(install: () => Promise<void> = async () => {}) {
  return {
    version: "9.9.9",
    downloadAndInstall: vi.fn(async () => {
      calls.push("install");
      await install();
    }),
  };
}

beforeEach(() => {
  calls.length = 0;
  for (const m of [checkMock, askMock, relaunchMock, flushMock]) m.mockReset();
  relaunchMock.mockResolvedValue(undefined);
});

describe("checkForUpdates", () => {
  it("does nothing, and asks nothing, when there is no update", async () => {
    checkMock.mockResolvedValue(null);

    await checkForUpdates();

    expect(askMock).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("names the new version and installs nothing when the user says Later", async () => {
    const u = update();
    checkMock.mockResolvedValue(u);
    askMock.mockResolvedValue(false);

    await checkForUpdates();

    expect(askMock).toHaveBeenCalledOnce();
    const [message, opts] = askMock.mock.calls[0];
    expect(message).toContain("9.9.9");
    expect(opts).toMatchObject({ okLabel: "Install", cancelLabel: "Later" });
    expect(u.downloadAndInstall).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("on yes installs, then keeps unsaved text, then relaunches", async () => {
    checkMock.mockResolvedValue(update());
    askMock.mockResolvedValue(true);

    await checkForUpdates();

    expect(calls).toEqual(["install", "flush", "relaunch"]);
  });

  it("does not relaunch when the download or install fails", async () => {
    checkMock.mockResolvedValue(
      update(() => Promise.reject(new Error("signature mismatch"))),
    );
    askMock.mockResolvedValue(true);

    await expect(checkForUpdates()).resolves.toBeUndefined();

    expect(calls).toEqual(["install"]);
  });

  it("is silent offline or in an unpackaged build", async () => {
    checkMock.mockRejectedValue(new Error("not an updater-enabled bundle"));

    await expect(checkForUpdates()).resolves.toBeUndefined();

    expect(askMock).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("never throws when the relaunch itself fails", async () => {
    checkMock.mockResolvedValue(update());
    askMock.mockResolvedValue(true);
    relaunchMock.mockRejectedValue(new Error("relaunch denied"));

    await expect(checkForUpdates()).resolves.toBeUndefined();
    expect(calls).toEqual(["install", "flush", "relaunch"]);
  });
});
