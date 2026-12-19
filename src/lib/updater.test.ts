import { beforeEach, expect, it, vi } from "vitest";

const { ask, check, relaunch, flushBuffers } = vi.hoisted(() => ({
  ask: vi.fn(),
  check: vi.fn(),
  relaunch: vi.fn(),
  flushBuffers: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check }));
vi.mock("./unsavedBuffers", () => ({ flushBuffers }));

import { useToastStore } from "../store/toastStore";
import { checkForUpdates } from "./updater";

beforeEach(() => {
  useToastStore.setState({ toasts: [] });
  for (const fn of [ask, check, relaunch, flushBuffers]) fn.mockReset();
});

const updateOf = (downloadAndInstall: () => Promise<void>) => ({
  version: "9.9.9",
  downloadAndInstall,
});

it("stays silent when the update check itself fails (offline, dev build)", async () => {
  check.mockRejectedValue(new Error("not an updater-enabled bundle"));
  await checkForUpdates();
  expect(ask).not.toHaveBeenCalled();
  expect(useToastStore.getState().toasts).toEqual([]);
});

it("stays silent when no update exists", async () => {
  check.mockResolvedValue(null);
  await checkForUpdates();
  expect(useToastStore.getState().toasts).toEqual([]);
});

it("asks before installing and stops on Later", async () => {
  check.mockResolvedValue(updateOf(vi.fn()));
  ask.mockResolvedValue(false);
  await checkForUpdates();
  expect(ask).toHaveBeenCalledOnce();
  expect(flushBuffers).not.toHaveBeenCalled();
  expect(useToastStore.getState().toasts).toEqual([]);
});

it("a failed install after the user said yes is said, not swallowed", async () => {
  // It used to fall into the same silent catch as check(): the click looked
  // like a hang.
  check.mockResolvedValue(updateOf(() => Promise.reject(new Error("network is down"))));
  ask.mockResolvedValue(true);
  await checkForUpdates();
  const toasts = useToastStore.getState().toasts;
  expect(toasts).toHaveLength(1);
  expect(toasts[0].kind).toBe("error");
  expect(toasts[0].message).toContain("9.9.9");
  expect(toasts[0].message).toContain("network is down");
  expect(toasts[0].message).toContain("releases page");
  // Nothing installed means nothing to flush or relaunch.
  expect(flushBuffers).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
});

it("a failed relaunch is also said", async () => {
  check.mockResolvedValue(updateOf(() => Promise.resolve()));
  ask.mockResolvedValue(true);
  relaunch.mockRejectedValue(new Error("cannot restart"));
  await checkForUpdates();
  const toasts = useToastStore.getState().toasts;
  expect(toasts).toHaveLength(1);
  expect(toasts[0].message).toContain("cannot restart");
});

it("a clean install installs, then flushes, then relaunches, and toasts nothing", async () => {
  const install = vi.fn(async () => {});
  check.mockResolvedValue(updateOf(install));
  ask.mockResolvedValue(true);
  relaunch.mockResolvedValue(undefined);
  await checkForUpdates();
  expect(install).toHaveBeenCalledOnce();
  expect(flushBuffers).toHaveBeenCalledOnce();
  expect(relaunch).toHaveBeenCalledOnce();
  // Unsaved text is kept only after the install succeeded, never before.
  const order = (m: { mock: { invocationCallOrder: number[] } }) =>
    m.mock.invocationCallOrder[0];
  expect(order(install)).toBeLessThan(order(flushBuffers));
  expect(order(flushBuffers)).toBeLessThan(order(relaunch));
  expect(useToastStore.getState().toasts).toEqual([]);
});

it("gives up quietly when the update prompt cannot be shown", async () => {
  const downloadAndInstall = vi.fn();
  check.mockResolvedValue(updateOf(downloadAndInstall));
  ask.mockRejectedValue(new Error("no window"));
  await checkForUpdates();
  expect(downloadAndInstall).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
  expect(useToastStore.getState().toasts).toEqual([]);
});
