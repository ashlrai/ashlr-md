// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import {
  defaultHandlerStatus,
  isDefaultMdHandler,
  openDefaultAppsHelp,
  setDefaultMdHandler,
} from "./defaultHandler";

describe("default handler wrappers", () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it("passes the backend status through", async () => {
    const status = { state: "not-default", reason: "ok", canSet: true };
    invoke.mockResolvedValue(status);
    expect(await defaultHandlerStatus()).toEqual(status);
    expect(invoke).toHaveBeenCalledWith("default_handler_status");
  });

  it("reports 'unknown' (never 'not-default') when detection fails, so the UI does not nag", async () => {
    invoke.mockRejectedValue(new Error("no ipc"));
    expect(await defaultHandlerStatus()).toEqual({
      state: "unknown",
      reason: "ipc-error",
      canSet: false,
    });
  });

  it("isDefaultMdHandler never throws and is false on error", async () => {
    invoke.mockResolvedValueOnce(true);
    expect(await isDefaultMdHandler()).toBe(true);
    invoke.mockRejectedValueOnce("boom");
    expect(await isDefaultMdHandler()).toBe(false);
  });

  it("setDefaultMdHandler surfaces the failure to the caller", async () => {
    invoke.mockResolvedValueOnce(undefined);
    await expect(setDefaultMdHandler()).resolves.toBeUndefined();
    invoke.mockRejectedValueOnce("helper missing");
    await expect(setDefaultMdHandler()).rejects.toBe("helper missing");
    expect(invoke).toHaveBeenCalledWith("set_default_md_handler");
  });

  it("openDefaultAppsHelp swallows errors", async () => {
    invoke.mockRejectedValue(new Error("x"));
    await expect(openDefaultAppsHelp()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("open_default_apps_help");
  });
});
