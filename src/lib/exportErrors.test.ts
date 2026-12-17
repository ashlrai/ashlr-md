/**
 * exportErrors and sourceSearchBridge: the small shared contracts the export
 * paths and the command palette rely on.
 */
import { describe, expect, it } from "vitest";
import { errorText } from "./errorText";
import { READ_VIEW_REQUIRED, ShownExportError } from "./exportErrors";
import { getSourceView, setSourceView } from "./sourceSearchBridge";

describe("ShownExportError", () => {
  it("is an Error carrying the message the toast already showed", () => {
    const e = new ShownExportError("disk full");
    expect(e).toBeInstanceOf(Error);
    expect(e).toBeInstanceOf(ShownExportError);
    expect(e.message).toBe("disk full");
    expect(errorText(e)).toContain("disk full");
  });

  it("is told apart from a plain Error and from the Read view string", () => {
    expect(new Error("x") instanceof ShownExportError).toBe(false);
    expect(typeof READ_VIEW_REQUIRED).toBe("string");
    expect(READ_VIEW_REQUIRED).toBe("Switch to Read view before exporting.");
  });
});

describe("sourceSearchBridge", () => {
  it("holds the registered view and clears on unmount", () => {
    expect(getSourceView()).toBeNull();
    const view = { id: "v" } as never;
    setSourceView(view);
    expect(getSourceView()).toBe(view);
    setSourceView(null);
    expect(getSourceView()).toBeNull();
  });
});
