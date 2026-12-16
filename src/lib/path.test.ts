import { describe, expect, it } from "vitest";

import { baseName, withoutVerbatimPrefix } from "./path";

describe("baseName", () => {
  it("returns the last path component for slash and backslash paths", () => {
    expect(baseName("/vault/notes.md")).toBe("notes.md");
    expect(baseName("C:\\vault\\notes.md")).toBe("notes.md");
  });

  it("preserves the original string when it ends in a separator by default", () => {
    expect(baseName("/vault/notes/")).toBe("/vault/notes/");
    expect(baseName("C:\\vault\\notes\\")).toBe("C:\\vault\\notes\\");
  });

  it("can ignore trailing separators when requested", () => {
    expect(baseName("/vault/notes/", true)).toBe("notes");
    expect(baseName("C:\\vault\\notes\\", true)).toBe("notes");
  });
});

describe("withoutVerbatimPrefix", () => {
  it("strips Windows verbatim prefixes and leaves other paths unchanged", () => {
    expect(withoutVerbatimPrefix("\\\\?\\C:\\v\\a.md")).toBe("C:\\v\\a.md");
    expect(withoutVerbatimPrefix("\\\\?\\UNC\\host\\share\\a.md")).toBe(
      "\\\\host\\share\\a.md",
    );
    expect(withoutVerbatimPrefix("/v/a.md")).toBe("/v/a.md");
  });
});
