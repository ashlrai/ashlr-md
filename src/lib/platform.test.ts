import { afterEach, describe, expect, it, vi } from "vitest";

import { hostPlatform, isApplePlatform, isMacPlatform } from "./platform";

function on(platform: string, userAgent = "") {
  vi.stubGlobal("navigator", { platform, userAgent });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("platform", () => {
  it("reads macOS from navigator.platform", () => {
    on("MacIntel");
    expect(hostPlatform()).toBe("mac");
    expect(isMacPlatform()).toBe(true);
    expect(isApplePlatform()).toBe(true);
  });

  it("reads Windows from navigator.platform", () => {
    on("Win32");
    expect(hostPlatform()).toBe("windows");
    expect(isMacPlatform()).toBe(false);
    expect(isApplePlatform()).toBe(false);
  });

  it("calls Linux and anything unknown `other`", () => {
    on("Linux x86_64");
    expect(hostPlatform()).toBe("other");
    expect(isMacPlatform()).toBe(false);
    expect(isApplePlatform()).toBe(false);
  });

  it("falls back to the user agent when the platform is empty", () => {
    on("", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(hostPlatform()).toBe("mac");
    expect(isMacPlatform()).toBe(true);
    on("", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(hostPlatform()).toBe("windows");
  });

  it("counts iOS and iPadOS as Apple but not as macOS", () => {
    for (const p of ["iPhone", "iPad", "iPod"]) {
      on(p);
      expect(isApplePlatform()).toBe(true);
      expect(isMacPlatform()).toBe(false);
      expect(hostPlatform()).toBe("other");
    }
  });

  it("is `other` without a navigator", () => {
    vi.stubGlobal("navigator", undefined);
    expect(hostPlatform()).toBe("other");
    expect(isMacPlatform()).toBe(false);
    expect(isApplePlatform()).toBe(false);
  });
});
