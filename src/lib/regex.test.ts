import { describe, expect, it } from "vitest";

import { escapeRegExp } from "./regex";

describe("escapeRegExp", () => {
  it("escapes every metacharacter so the text matches literally", () => {
    const text = "a.b*c+d?e^f${g}(h)|i[j]\\k";
    expect(new RegExp(`^${escapeRegExp(text)}$`).test(text)).toBe(true);
    expect(escapeRegExp("a.b")).toBe("a\\.b");
  });

  it("leaves plain text alone", () => {
    expect(escapeRegExp("plain text-1_2")).toBe("plain text-1_2");
  });
});
