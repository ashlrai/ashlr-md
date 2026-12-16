import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_PROFILE_IDS, NO_TEMPLATE_ID, newTemplateId } from "./exportTemplateIds";
import * as templates from "./exportTemplates";

afterEach(() => vi.unstubAllGlobals());

describe("export profile ids", () => {
  it("lists every profile once, with no duplicates", () => {
    expect(ALL_PROFILE_IDS).toHaveLength(6);
    expect(new Set(ALL_PROFILE_IDS).size).toBe(ALL_PROFILE_IDS.length);
  });

  it("is re-exported by exportTemplates so existing imports keep working", () => {
    expect(templates.ALL_PROFILE_IDS).toBe(ALL_PROFILE_IDS);
    expect(templates.NO_TEMPLATE_ID).toBe(NO_TEMPLATE_ID);
    expect(templates.newTemplateId).toBe(newTemplateId);
  });

  it("keeps the no-template sentinel out of the profile ids", () => {
    expect(NO_TEMPLATE_ID).toBe("none");
    expect(ALL_PROFILE_IDS).not.toContain(NO_TEMPLATE_ID as never);
  });
});

describe("newTemplateId", () => {
  it("makes distinct user- prefixed ids", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newTemplateId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^user-.+/);
  });

  it("still makes a usable id when crypto.randomUUID is unavailable", () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const a = newTemplateId();
    const b = newTemplateId();
    expect(a).toMatch(/^user-[0-9a-z]+/);
    expect(a).not.toBe(b);
  });
});
