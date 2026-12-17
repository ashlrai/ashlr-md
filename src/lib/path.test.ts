import { describe, expect, it } from "vitest";

import {
  baseName,
  dirName,
  MARKDOWN_EXT,
  MARKDOWN_EXTENSIONS,
  withoutVerbatimPrefix,
} from "./path";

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

describe("dirName", () => {
  it("returns the folder for slash and backslash paths", () => {
    expect(dirName("/vault/notes/plan.md")).toBe("/vault/notes");
    expect(dirName("C:\\vault\\plan.md")).toBe("C:\\vault");
  });

  it("puts a root-level file in the root", () => {
    expect(dirName("/note.md")).toBe("/");
    expect(dirName("\\note.md")).toBe("\\");
  });

  it("is null for a bare name or an empty path", () => {
    expect(dirName("note.md")).toBeNull();
    expect(dirName("")).toBeNull();
  });

  it("reads a path with any backslash as a Windows path", () => {
    expect(dirName("C:\\vault/notes/plan.md")).toBe("C:");
  });
});

describe("MARKDOWN_EXT", () => {
  it("matches every Markdown extension, any case, and nothing else", () => {
    for (const ext of MARKDOWN_EXTENSIONS)
      expect(MARKDOWN_EXT.test(`a.${ext.toUpperCase()}`)).toBe(true);
    expect(MARKDOWN_EXT.test("a.md.txt")).toBe(false);
    expect(MARKDOWN_EXT.test("md")).toBe(false);
  });
});
