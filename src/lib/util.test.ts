import { describe, expect, it } from "vitest";
import { baseName, clamp, escapeRegExp } from "./util";

describe("util", () => {
  it("baseName handles both separators and trailing separators", () => {
    expect(baseName("/a/b/c.md")).toBe("c.md");
    expect(baseName("C:\\a\\b.md")).toBe("b.md");
    expect(baseName("plain.md")).toBe("plain.md");
    expect(baseName("/a/b/")).toBe("/a/b/");
  });
  it("clamp bounds both ends", () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
    expect(clamp(2, 0, 3)).toBe(2);
  });
  it("escapeRegExp makes specials literal", () => {
    expect(new RegExp(escapeRegExp("a.b*(c)")).test("a.b*(c)")).toBe(true);
    expect(new RegExp(escapeRegExp("a.b")).test("axb")).toBe(false);
  });
});
