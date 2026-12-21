import { describe, expect, it } from "vitest";
import { safeLocalStorage } from "./safeStorage";

describe("safeLocalStorage", () => {
  it("returns the storage when it is available", () => {
    expect(safeLocalStorage()).toBe(globalThis.localStorage);
  });

  it("returns null when reading localStorage throws", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("denied", "SecurityError");
      },
    });
    try {
      expect(safeLocalStorage()).toBeNull();
    } finally {
      if (original) Object.defineProperty(globalThis, "localStorage", original);
    }
  });
});
