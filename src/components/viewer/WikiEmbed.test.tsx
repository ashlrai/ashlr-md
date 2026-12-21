/**
 * What an Obsidian embed (`![[target]]`) shows in the read view: an image,
 * a whole note, one section of a note, a text attachment as written, and a
 * plain message when the target is missing or embeds itself. Each document is
 * rendered through the Renderer, as the app renders it.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { invalidateWikilinkCache } from "../../lib/wikilink";
import { useDocumentStore } from "../../store/documentStore";
import { useSettingsStore } from "../../store/settingsStore";
import { Renderer } from "./Renderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver ??= class {
  observe() {}
  disconnect() {}
  unobserve() {}
};

const PNG = "data:image/png;base64,iVBORw0KGgo=";

/** The vault on disk: file name → its text, or an image's data URL. */
let vault: Record<string, string>;
let host: HTMLDivElement;
let root: Root;

async function renderDoc(content: string) {
  await act(async () => root.render(createElement(Renderer, { content })));
}

beforeEach(() => {
  vault = {};
  invalidateWikilinkCache();
  invoke.mockImplementation(
    async (cmd: string, args: { targets?: string[]; path?: string }) => {
      if (cmd === "resolve_wikilinks") {
        return (args.targets ?? []).map((target) => {
          const name = [target, `${target}.md`].find((n) => n && n in vault);
          return name ? `/v/${name}` : null;
        });
      }
      const name = args?.path?.replace("/v/", "") ?? "";
      if (cmd === "read_image_data_url" || cmd === "read_markdown_file") {
        if (!(name in vault)) throw `Could not read ${args.path}`;
        return cmd === "read_image_data_url"
          ? vault[name]
          : { path: args.path, file_name: name, content: vault[name], size: 1 };
      }
      return undefined;
    },
  );
  useSettingsStore.setState({ vaultRoot: "/v" });
  useDocumentStore.setState({ path: "/v/host.md" });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("an image embed", () => {
  it("shows the image, read through the app and not from a file URL", async () => {
    vault["chart.png"] = PNG;
    await renderDoc("![[chart.png]]\n");
    await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
    const img = host.querySelector("img");
    expect(img?.getAttribute("src")).toBe(PNG);
    expect(img?.getAttribute("alt")).toBe("chart.png");
    expect(img?.hasAttribute("width")).toBe(false);
    expect(invoke).toHaveBeenCalledWith("read_image_data_url", {
      path: "/v/chart.png",
    });
  });

  it("takes a width, or a width and height, from the `|` slot", async () => {
    vault["chart.png"] = PNG;
    await renderDoc("![[chart.png|300]]\n\n![[chart.png|120x80]]\n");
    await vi.waitFor(() => expect(host.querySelectorAll("img").length).toBe(2));
    const [wide, both] = [...host.querySelectorAll("img")];
    expect([wide.getAttribute("width"), wide.getAttribute("height")]).toEqual([
      "300",
      null,
    ]);
    expect([both.getAttribute("width"), both.getAttribute("height")]).toEqual([
      "120",
      "80",
    ]);
  });

  it("ignores a `|` slot that is not a size", async () => {
    vault["chart.png"] = PNG;
    await renderDoc("![[chart.png|Quarterly chart]]\n");
    await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
    expect(host.querySelector("img")?.hasAttribute("width")).toBe(false);
  });

  it("says the image is loading until it has been read", async () => {
    let deliver: (url: string) => void = () => {};
    invoke.mockImplementation((cmd: string) =>
      cmd === "resolve_wikilinks"
        ? Promise.resolve(["/v/slow.png"])
        : new Promise<string>((resolve) => (deliver = resolve)),
    );
    await renderDoc("![[slow.png]]\n");
    expect(host.querySelector(".wikiembed--loading")?.textContent).toBe(
      "Loading slow.png…",
    );
    await act(async () => deliver(PNG));
    expect(host.querySelector(".wikiembed--loading")).toBeNull();
    expect(host.querySelector("img")?.getAttribute("src")).toBe(PNG);
  });

  it("names an image that is not in the vault", async () => {
    await renderDoc("![[gone.png]]\n");
    await vi.waitFor(() =>
      expect(host.querySelector(".wikiembed--broken")?.textContent).toBe(
        "⚠ Missing image “gone.png”",
      ),
    );
    expect(host.querySelector("img")).toBeNull();
  });

  it("names an image that is there but cannot be read", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "resolve_wikilinks") return ["/v/locked.png"];
      throw "Permission denied (os error 13)";
    });
    await renderDoc("![[locked.png]]\n");
    await vi.waitFor(() =>
      expect(host.querySelector(".wikiembed--broken")?.textContent).toContain(
        "locked.png",
      ),
    );
  });
});

describe("a note embed", () => {
  it("shows the note under its name, rendered as Markdown", async () => {
    vault["plan.md"] = "# Plan\n\nShip **this** week.\n";
    await renderDoc("Before.\n\n![[plan]]\n\nAfter.\n");
    await vi.waitFor(() => expect(host.textContent).toContain("Ship this week."));
    const embed = host.querySelector(".wikiembed");
    expect(embed?.querySelector(".wikiembed__title")?.textContent).toBe("plan");
    expect(embed?.querySelector("h1")?.textContent).toContain("Plan");
    expect(embed?.querySelector("strong")?.textContent).toBe("this");
    expect(embed?.textContent).not.toContain("Before.");
  });

  it("shows only the section a `#Heading` names", async () => {
    vault["plan.md"] =
      "# Plan\n\nIntro.\n\n## Risks\n\nOne risk.\n\n## Dates\n\nMay.\n";
    await renderDoc("![[plan#Risks]]\n");
    await vi.waitFor(() => expect(host.textContent).toContain("One risk."));
    const embed = host.querySelector(".wikiembed");
    expect(embed?.querySelector(".wikiembed__title")?.textContent).toBe("plan#Risks");
    expect(embed?.textContent).not.toContain("Intro.");
    expect(embed?.textContent).not.toContain("May.");
  });

  it("shows a text attachment as written, not as Markdown", async () => {
    vault["notes.txt"] = "# not a heading\n*not emphasis*\n";
    await renderDoc("![[notes.txt]]\n");
    await vi.waitFor(() =>
      expect(host.querySelector(".wikiembed__text")).not.toBeNull(),
    );
    expect(host.querySelector(".wikiembed__text")?.textContent).toBe(
      vault["notes.txt"],
    );
    expect(host.querySelector(".wikiembed h1, .wikiembed em")).toBeNull();
  });

  it("says so when the note is not in the vault", async () => {
    await renderDoc("![[nowhere]]\n");
    await vi.waitFor(() =>
      expect(host.querySelector(".wikiembed--broken")?.textContent).toBe(
        "⚠ Can't embed “nowhere”",
      ),
    );
  });

  it("stops a note that embeds itself instead of rendering it forever", async () => {
    vault["loop.md"] = "Loop body.\n\n![[loop]]\n";
    await renderDoc("![[loop]]\n");
    await vi.waitFor(() =>
      expect(host.querySelector(".wikiembed--limit")?.textContent).toBe(
        "↪ loop (embed depth limit)",
      ),
    );
    expect(host.textContent?.match(/Loop body\./g)?.length).toBe(3);
    expect(host.querySelectorAll(".wikiembed--limit").length).toBe(1);
  });

  it("still shows an image at the depth where notes stop", async () => {
    vault["chart.png"] = PNG;
    vault["a.md"] = "![[b]]\n";
    vault["b.md"] = "![[c]]\n";
    vault["c.md"] = "Deepest.\n\n![[chart.png]]\n\n![[a]]\n";
    await renderDoc("![[a]]\n");
    await vi.waitFor(() => expect(host.querySelector("img")).not.toBeNull());
    expect(host.textContent).toContain("Deepest.");
    expect(host.querySelector(".wikiembed--limit")?.textContent).toContain("a");
  });
});
