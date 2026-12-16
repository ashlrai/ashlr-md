/** notifyAgentActivity: best-effort, asks permission once, never throws. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-notification", () => api);

async function freshNotify() {
  vi.resetModules(); // the module remembers the permission answer
  return (await import("./notify")).notifyAgentActivity;
}

describe("notifyAgentActivity", () => {
  beforeEach(() => {
    for (const f of Object.values(api)) f.mockReset();
  });

  it("sends when permission is already granted, without prompting", async () => {
    api.isPermissionGranted.mockResolvedValue(true);
    const notify = await freshNotify();
    await notify("New file", "notes/a.md");
    expect(api.requestPermission).not.toHaveBeenCalled();
    expect(api.sendNotification).toHaveBeenCalledWith({
      title: "New file",
      body: "notes/a.md",
    });
  });

  it("prompts once when not granted, and sends if the user allows", async () => {
    api.isPermissionGranted.mockResolvedValue(false);
    api.requestPermission.mockResolvedValue("granted");
    const notify = await freshNotify();
    await notify("a", "b");
    await notify("c", "d");
    expect(api.requestPermission).toHaveBeenCalledTimes(1);
    expect(api.sendNotification).toHaveBeenCalledTimes(2);
  });

  it("stays silent, and does not nag again, after a denial", async () => {
    api.isPermissionGranted.mockResolvedValue(false);
    api.requestPermission.mockResolvedValue("denied");
    const notify = await freshNotify();
    await notify("a", "b");
    await notify("c", "d");
    expect(api.requestPermission).toHaveBeenCalledTimes(1);
    expect(api.sendNotification).not.toHaveBeenCalled();
  });

  it("never throws when notifications are unavailable", async () => {
    api.isPermissionGranted.mockRejectedValue(new Error("unbundled"));
    const notify = await freshNotify();
    await expect(notify("a", "b")).resolves.toBeUndefined();
    expect(api.sendNotification).not.toHaveBeenCalled();
  });
});
