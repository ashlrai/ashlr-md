/** pickAndOpen: opens only a chosen Markdown file; cancel is a no-op. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const dialog = vi.hoisted(() => ({ open: vi.fn() }));
const openPath = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("../store/documentStore", () => ({
  useDocumentStore: { getState: () => ({ openPath }) },
}));

import { pickAndOpen } from "./openFile";

describe("pickAndOpen", () => {
  beforeEach(() => {
    dialog.open.mockReset();
    openPath.mockClear();
  });

  it("offers a single-file Markdown picker", async () => {
    dialog.open.mockResolvedValue(null);
    await pickAndOpen();
    const opts = dialog.open.mock.calls[0][0];
    expect(opts.multiple).toBe(false);
    expect(opts.filters[0].extensions).toEqual(
      expect.arrayContaining(["md", "markdown", "mdx"]),
    );
  });

  it("opens the chosen path", async () => {
    dialog.open.mockResolvedValue("/notes/a.md");
    await pickAndOpen();
    expect(openPath).toHaveBeenCalledWith("/notes/a.md");
  });

  it("does nothing when the dialog is cancelled", async () => {
    dialog.open.mockResolvedValue(null);
    await pickAndOpen();
    expect(openPath).not.toHaveBeenCalled();
  });
});
