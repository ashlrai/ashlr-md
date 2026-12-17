import { describe, expect, it } from "vitest";
import { escapeHtml } from "./escapeHtml";

describe("escapeHtml", () => {
  it("neutralises markup so text cannot open a tag", () => {
    expect(escapeHtml("<script>alert(1)</script>")).toBe(
      "&lt;script&gt;alert(1)&lt;/script&gt;",
    );
  });

  it("makes text safe inside a double-quoted attribute", () => {
    expect(escapeHtml('a" onload="x')).toBe("a&quot; onload=&quot;x");
  });

  it("escapes the ampersand first, so entities are not double-decoded", () => {
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
    expect(escapeHtml("Tom & Jerry")).toBe("Tom &amp; Jerry");
  });

  it("leaves plain text, single quotes and the empty string alone", () => {
    expect(escapeHtml("")).toBe("");
    expect(escapeHtml("it's fine")).toBe("it's fine");
  });
});
