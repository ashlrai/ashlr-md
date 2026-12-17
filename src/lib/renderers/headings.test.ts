import { describe, expect, it } from "vitest";
import { HEADING_RE, normaliseTitle } from "./headings";

describe("HEADING_RE", () => {
  it("captures the marks and the text of an ATX heading", () => {
    const m = HEADING_RE.exec("## Acceptance Criteria");
    expect(m?.[1]).toBe("##");
    expect(m?.[2]).toBe("Acceptance Criteria");
    expect(HEADING_RE.exec("###### Deep")?.[1]).toHaveLength(6);
  });

  it("does not match text, a bare mark, a seventh mark or an indented heading", () => {
    for (const line of ["Goal", "#", "#Goal", "####### Seven", " # Indented"]) {
      expect(HEADING_RE.exec(line), line).toBeNull();
    }
  });
});

describe("normaliseTitle", () => {
  it("lower-cases, collapses runs of white space and trims", () => {
    expect(normaliseTitle("  Acceptance   Criteria ")).toBe("acceptance criteria");
    expect(normaliseTitle("Done\tWhen")).toBe("done when");
  });

  it("keeps emphasis and code marks (the runbook parser removes them first)", () => {
    expect(normaliseTitle("**Steps**")).toBe("**steps**");
    expect(normaliseTitle("`Rollback`")).toBe("`rollback`");
  });
});
