// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { useSettingsStore } from "../store/settingsStore";

// vault.ts memoizes detection per path for the session, so each test loads a fresh copy.
async function load() {
  vi.resetModules();
  return (await import("./vault")).effectiveVaultRoot;
}

describe("effectiveVaultRoot", () => {
  beforeEach(() => {
    invoke.mockReset();
    useSettingsStore.setState({ vaultRoot: null });
  });

  it("prefers the Settings override and never asks the backend", async () => {
    useSettingsStore.setState({ vaultRoot: "/vaults/mine" });
    const root = await load();
    expect(await root("/notes/a.md")).toBe("/vaults/mine");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is null for an unsaved document with no override", async () => {
    const root = await load();
    expect(await root(null)).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("uses the detected .obsidian ancestor", async () => {
    invoke.mockResolvedValue("/vaults/auto");
    const root = await load();
    expect(await root("/vaults/auto/a.md")).toBe("/vaults/auto");
    expect(invoke).toHaveBeenCalledWith("detect_vault_root", {
      start: "/vaults/auto/a.md",
    });
  });

  it("remembers a definite answer, including 'not in a vault'", async () => {
    invoke.mockResolvedValue(null);
    const root = await load();
    expect(await root("/tmp/a.md")).toBeNull();
    expect(await root("/tmp/a.md")).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("asks once for the links of a document that all ask at once", async () => {
    invoke.mockResolvedValue("/v");
    const root = await load();
    expect(
      await Promise.all([root("/v/a.md"), root("/v/a.md"), root("/v/a.md")]),
    ).toEqual(["/v", "/v", "/v"]);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("does not cache an IPC failure, so a later call can succeed", async () => {
    invoke.mockRejectedValueOnce(new Error("cold start")).mockResolvedValueOnce("/v");
    const root = await load();
    expect(await root("/v/a.md")).toBeNull();
    expect(await root("/v/a.md")).toBe("/v");
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
