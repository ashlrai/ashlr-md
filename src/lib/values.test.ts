import { describe, expect, it } from "vitest";
import { clamp, counted, isRecord, plural } from "./values";

describe("clamp", () => {
  it("bounds a value to the range", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
  });
});

describe("isRecord", () => {
  it("accepts plain objects only", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("x")).toBe(false);
  });
});

describe("plural and counted", () => {
  it("adds an s for every count but one", () => {
    expect([0, 1, 2].map(plural)).toEqual(["s", "", "s"]);
    expect(counted(1, "node")).toBe("1 node");
    expect(counted(0, "edge")).toBe("0 edges");
    expect(counted(12, "file")).toBe("12 files");
  });
});
