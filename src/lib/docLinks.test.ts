import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { Renderer } from "../components/viewer/Renderer";
import { useDocumentStore } from "../store/documentStore";
import { useToastStore } from "../store/toastStore";
import {
  anchorElement,
  imageSource,
  linkTarget,
  resolveFromDocument,
  resolveLinkTarget,
  scrollToFragment,
} from "./docLinks";
import { remarkWikilinks } from "./remark-wikilinks";
import { invalidateWikilinkCache } from "./wikilink";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("document link extraction", () => {
  it("finds no links in a document without links and leaves its tree unchanged", () => {
    const processor = unified().use(remarkParse).use(remarkWikilinks);
    const tree = processor.parse(
      "# Notes\n\nPlain text and an unfinished [[reference.\n",
    );
    const original = structuredClone(tree);
    const result = processor.runSync(tree);
    const links: string[] = [];
    visit(result, (node) => {
      if (["link", "linkReference", "wikilink", "wikiembed"].includes(node.type)) {
        links.push(node.type);
      }
    });
    expect(links).toEqual([]);
    expect(tree).toEqual(original);
  });

  it("returns distinct links in document order", () => {
    const processor = unified().use(remarkParse).use(remarkWikilinks);
    const tree = processor.runSync(
      processor.parse(
        "[First](zeta.md#Details) then [[Alpha#Section|alias]] and [Third][ref].\n\n" +
          "![[Middle]] followed by [Last](beta.md).\n\n[ref]: gamma.md\n",
      ),
    );
    const links: unknown[] = [];
    visit(tree, (node) => {
      if (["link", "linkReference", "wikilink", "wikiembed"].includes(node.type)) {
        links.push(node);
      }
    });
    expect(links).toEqual([
      expect.objectContaining({ type: "link", url: "zeta.md#Details" }),
      expect.objectContaining({
        type: "wikilink",
        data: expect.objectContaining({
          hProperties: expect.objectContaining({ dataWikitarget: "Alpha#Section" }),
        }),
      }),
      expect.objectContaining({ type: "linkReference", identifier: "ref" }),
      expect.objectContaining({
        type: "wikiembed",
        data: expect.objectContaining({
          hProperties: expect.objectContaining({ dataEmbedTarget: "Middle" }),
        }),
      }),
      expect.objectContaining({ type: "link", url: "beta.md" }),
    ]);
  });

  it("keeps the target and label of a link containing spaces", () => {
    const processor = unified().use(remarkParse).use(remarkWikilinks);
    const tree = processor.runSync(
      processor.parse(
        "[My Label](<../My Note.md#Part 2>) and [[My Note#Part 2|My Label]].\n",
      ),
    );
    const links: Array<{
      type: string;
      url?: string;
      children?: unknown;
      data?: unknown;
    }> = [];
    visit(tree, (node) => {
      if (["link", "wikilink"].includes(node.type)) links.push(node as never);
    });
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({
      type: "link",
      url: "../My Note.md#Part 2",
      children: [{ type: "text", value: "My Label" }],
    });
    // The target survives untouched, and the label is kept as the display text.
    expect(links[1]).toMatchObject({
      type: "wikilink",
      data: { hProperties: { dataWikitarget: "My Note#Part 2" } },
    });
    expect(JSON.stringify(links[1])).toContain("My Label");
    // The Markdown link's raw target resolves to the same document and heading.
    expect(
      linkTarget(encodeURI(links[0].url as string), "/vault/sub/a.md"),
    ).toMatchObject({
      kind: "document",
      path: "/vault/My Note.md",
      fragment: "Part 2",
    });
  });
});

describe("linkTarget", () => {
  const doc = "/v/notes/doc.md";
  it("resolves a relative Markdown filename with percent-encoded spaces", () => {
    expect(linkTarget("./drafts/Project%20Meeting%20Notes.md", doc)).toEqual({
      kind: "document",
      path: "/v/notes/drafts/Project Meeting Notes.md",
      fragment: null,
    });
  });

  it("leaves web and mail links to the opener plugin", () => {
    for (const h of [
      "https://x.org/a",
      "HTTP://x.org",
      "hTtPs://x.org",
      "mailto:a@b.c",
      "tel:+1",
    ]) {
      expect(linkTarget(h, doc)).toEqual({ kind: "external" });
    }
  });

  it("reads a fragment as an anchor in this document", () => {
    expect(linkTarget("#my-heading", doc)).toEqual({
      kind: "anchor",
      id: "my-heading",
    });
    expect(linkTarget("#caf%C3%A9", doc)).toEqual({ kind: "anchor", id: "café" });
  });

  it("opens a Markdown document relative to this one, with its heading", () => {
    expect(linkTarget("other.md", doc)).toEqual({
      kind: "document",
      path: "/v/notes/other.md",
      fragment: null,
    });
    expect(linkTarget("../My%20Note.md#Part%202", doc)).toEqual({
      kind: "document",
      path: "/v/My Note.md",
      fragment: "Part 2",
    });
    expect(linkTarget("./sub/caf%C3%A9.markdown?x=1", doc)).toMatchObject({
      path: "/v/notes/sub/café.markdown",
    });
    // `..` never climbs past the root.
    expect(linkTarget("../../../../x.md", doc)).toMatchObject({ path: "/x.md" });
    expect(linkTarget("/abs/x.md", doc)).toMatchObject({ path: "/abs/x.md" });
  });

  it("reads a bare name with no extension as a note to look up", () => {
    expect(linkTarget("Plan", doc)).toEqual({
      kind: "note",
      name: "Plan",
      fragment: null,
    });
    expect(linkTarget("sub/My%20Plan#Goals", doc)).toEqual({
      kind: "note",
      name: "sub/My Plan",
      fragment: "Goals",
    });
    // Unsaved, a folder, or hidden: not looked up.
    expect(linkTarget("Plan", null).kind).toBe("blocked");
    expect(linkTarget("sub/", doc).kind).toBe("blocked");
    expect(linkTarget(".env", doc).kind).toBe("blocked");
  });

  /** A dot in a note's name made it a file name, so the link was refused. */
  it("reads a note name that holds a dot as a note to look up", () => {
    expect(linkTarget("v1.2%20plan", doc)).toEqual({
      kind: "note",
      name: "v1.2 plan",
      fragment: null,
    });
    expect(linkTarget("daily/2024.01.05#Morning", doc)).toEqual({
      kind: "note",
      name: "daily/2024.01.05",
      fragment: "Morning",
    });
    // A real extension still names the file itself.
    expect(linkTarget("v1.2%20plan.md", doc)).toMatchObject({ kind: "document" });
    expect(linkTarget("pic.PNG", doc).kind).toBe("blocked");
    expect(linkTarget("notes.txt", doc).kind).toBe("blocked");
  });

  it("refuses relative Markdown links into hidden folders", () => {
    for (const href of ["./.private/notes.md", "./%2Eprivate/notes.md#section"]) {
      expect(linkTarget(href, doc)).toEqual({
        kind: "blocked",
        reason: "Links into hidden folders or files are not opened.",
      });
    }
  });

  it("refuses other schemes, other files and hidden folders", () => {
    for (const h of [
      "obsidian://open?vault=x",
      "vscode://file/etc/passwd",
      "file:///etc/hosts",
      "javascript:alert(1)",
      "//evil.example/x.md",
      "irc://x",
    ]) {
      expect(linkTarget(h, doc).kind).toBe("blocked");
    }
    expect(linkTarget("../../.ssh/config", doc).kind).toBe("blocked");
    expect(linkTarget("../.secret/notes.md", doc).kind).toBe("blocked");
    expect(linkTarget("report.pdf", doc).kind).toBe("blocked");
    expect(linkTarget("", doc).kind).toBe("blocked");
    expect(linkTarget("other.md", null).kind).toBe("blocked");
  });
});

describe("resolveLinkTarget", () => {
  it("resolves document paths while retaining their fragments", async () => {
    expect(
      await resolveLinkTarget("../My%20Note.md?view=read#Part%202", "/v/notes/doc.md"),
    ).toEqual({ kind: "document", path: "/v/My Note.md", fragment: "Part 2" });

    invalidateWikilinkCache();
    invokeMock.mockReset();
    invokeMock.mockImplementation((command: string) =>
      Promise.resolve(command === "resolve_wikilinks" ? ["/v/notes/Plan.md"] : null),
    );
    expect(await resolveLinkTarget("Plan#Goals%202", "/v/notes/doc.md")).toEqual({
      kind: "document",
      path: "/v/notes/Plan.md",
      fragment: "Goals 2",
    });
    expect(invokeMock).toHaveBeenCalledWith("resolve_wikilinks", {
      baseDir: "/v/notes",
      targets: ["Plan"],
      vaultRoot: null,
    });
    invokeMock.mockReset();
    invalidateWikilinkCache();
  });
});

describe("anchorElement", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  /** A document whose embedded note, shown first, has a heading it shares. */
  function page() {
    document.body.innerHTML =
      '<main class="app-content"><div class="markdown-body" id="doc">' +
      '<div class="wikiembed"><div class="markdown-body" id="embed">' +
      '<h2 id="setup">Setup</h2></div></div>' +
      '<h2 id="setup">Setup</h2><p id="own">x</p></div></main>';
    const doc = document.getElementById("doc") as HTMLElement;
    const embed = document.getElementById("embed") as HTMLElement;
    return { doc, embed, own: doc.lastElementChild?.previousElementSibling };
  }

  it("takes the document's own heading over an embedded note's with that id", () => {
    const { doc, own } = page();
    expect(anchorElement("setup", doc)).toBe(own);
    expect(anchorElement("Setup", doc)).toBe(own);
    // From the whole page too (a link opened from another document).
    expect(anchorElement("setup")).toBe(own);
  });

  it("takes the embed's heading for a link inside that embed", () => {
    const { embed } = page();
    expect(anchorElement("setup", embed)).toBe(embed.firstElementChild);
  });

  it("still finds a heading that only an embed has", () => {
    const { doc, embed } = page();
    doc.lastElementChild?.previousElementSibling?.remove();
    expect(anchorElement("setup", doc)).toBe(embed.firstElementChild);
  });
});

describe("scrollToFragment", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("gives up quietly when the document is gone before a retry fires", () => {
    vi.useFakeTimers();
    scrollToFragment("no-such-heading"); // nothing renders it: a retry stays pending
    const g = globalThis as { document?: Document };
    const doc = g.document as Document;
    delete g.document; // happy-dom teardown rips the global out from under it
    try {
      expect(typeof document === "undefined").toBe(true); // the delete took
      expect(() => vi.runAllTimers()).not.toThrow();
    } finally {
      g.document = doc;
    }
  });
});

describe("imageSource", () => {
  const doc = "/v/doc.md";
  it("reads a local image relative to the document, decoded", () => {
    expect(imageSource("assets/my%20pic.png", doc)).toEqual({
      kind: "local",
      path: "/v/assets/my pic.png",
    });
    expect(imageSource("../%E5%9B%BE.JPG", doc)).toEqual({
      kind: "local",
      path: "/图.JPG",
    });
    expect(imageSource("https://x.org/a.png", doc)).toEqual({
      kind: "remote",
      src: "https://x.org/a.png",
    });
  });

  it("refuses other schemes, non-images and hidden folders", () => {
    expect(imageSource("file:///x.png", doc).kind).toBe("blocked");
    expect(imageSource("notes.md", doc).kind).toBe("blocked");
    expect(imageSource(".cache/x.png", doc).kind).toBe("blocked");
    expect(imageSource("x.png", null).kind).toBe("blocked");
  });

  it("refuses a local non-image file even when its query names an image", () => {
    expect(imageSource("assets/report.pdf?preview=cover.png", doc)).toEqual({
      kind: "blocked",
      reason: "Not an image type Ashlr MD shows.",
    });
  });
});

describe("resolveFromDocument on Windows paths", () => {
  it("keeps relative traversal within a UNC share root", () => {
    const doc = "\\\\server\\share\\notes\\doc.md";
    expect(resolveFromDocument(doc, "../other.md")).toBe("\\\\server\\share\\other.md");
    expect(resolveFromDocument(doc, "../../../../other.md")).toBe(
      "\\\\server\\share\\other.md",
    );
    expect(resolveFromDocument("\\\\server\\share\\doc.md", "..")).toBe(
      "\\\\server\\share",
    );
  });

  it("keeps the UNC root with mixed separators and parent-only paths", () => {
    expect(resolveFromDocument("\\\\server/share/notes/doc.md", "../../other.md")).toBe(
      "\\\\server\\share\\other.md",
    );
    expect(resolveFromDocument("\\\\server\\share\\doc.md", "../../..")).toBe(
      "\\\\server\\share",
    );
  });

  it("keeps Markdown links and local images on their source UNC share", () => {
    const doc = "\\\\server\\share\\notes\\doc.md";
    expect(linkTarget("../../../other.md#part", doc)).toEqual({
      kind: "document",
      path: "\\\\server\\share\\other.md",
      fragment: "part",
    });
    expect(imageSource("../../../images/pic.png", doc)).toEqual({
      kind: "local",
      path: "\\\\server\\share\\images\\pic.png",
    });
    expect(linkTarget("../../../.hidden/other.md", doc).kind).toBe("blocked");
    expect(imageSource("../../../.hidden/pic.png", doc).kind).toBe("blocked");
  });

  it.each(["?", "."])("preserves device UNC roots with the %s prefix", (prefix) => {
    const doc = String.raw`\\${prefix}\UNC\server\share\notes\doc.md`;
    const root = String.raw`\\${prefix}\UNC\server\share`;
    expect(resolveFromDocument(doc, "../../../../other.md")).toBe(
      root + String.raw`\other.md`,
    );
    expect(resolveFromDocument(doc, "../../../..")).toBe(root);
    expect(resolveFromDocument(`${root}\\doc.md`, "../public/other.md")).toBe(
      `${root}\\public\\other.md`,
    );
    const drive = String.raw`\\${prefix}\C:`;
    expect(resolveFromDocument(`${drive}\\doc.md`, "../../other.md")).toBe(
      `${drive}\\other.md`,
    );
    expect(
      resolveFromDocument(
        String.raw`\\${prefix}\unc/server/share/doc.md`,
        "../../other.md",
      ),
    ).toBe(String.raw`\\${prefix}\unc\server\share\other.md`);
    expect(linkTarget("../../../other.md#part", doc)).toEqual({
      kind: "document",
      path: root + String.raw`\other.md`,
      fragment: "part",
    });
    expect(imageSource("../../../images/pic.png", doc)).toEqual({
      kind: "local",
      path: root + String.raw`\images\pic.png`,
    });
    expect(linkTarget("../../../.hidden/other.md", doc).kind).toBe("blocked");
    expect(imageSource("../../../.hidden/pic.png", doc).kind).toBe("blocked");
  });

  it("joins with backslashes and keeps the drive", () => {
    expect(resolveFromDocument("C:\\v\\n\\doc.md", "../a/b.md")).toBe("C:\\v\\a\\b.md");
    expect(resolveFromDocument("C:\\doc.md", "../../x.md")).toBe("C:\\x.md");
  });
});

describe("the read view follows links and shows local images", () => {
  let host: HTMLDivElement;
  let root: Root;
  const openPath = vi.fn().mockResolvedValue(null);
  const scrolled: string[] = [];

  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd: string, args?: { path?: string }) => {
      if (cmd === "read_image_data_url") {
        return args?.path === "/v/assets/my pic.png"
          ? Promise.resolve("data:image/png;base64,AA==")
          : Promise.reject("not found (os error 2)");
      }
      return Promise.resolve(null);
    });
    openPath.mockClear();
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    useDocumentStore.setState({ path: "/v/doc.md", openPath });
    useToastStore.setState({ toasts: [] });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function render(content: string) {
    await act(async () => {
      root.render(createElement(Renderer, { content }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }

  /** Click the link `text`; whether the app's handler prevented it. */
  function click(text: string): boolean {
    const a = [...host.querySelectorAll("a")].find((x) => x.textContent === text);
    if (!a) throw new Error(`no link ${text}`);
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    // Seen after React's handler (as the opener plugin's window listener
    // sees it), then prevented so the test environment does not navigate.
    let prevented = false;
    const seen = (e: Event) => {
      prevented = e.defaultPrevented;
      e.preventDefault();
    };
    window.addEventListener("click", seen);
    act(() => {
      a.dispatchEvent(ev);
    });
    window.removeEventListener("click", seen);
    return prevented;
  }

  it("opens a relative Markdown link in a tab and scrolls to a #heading here", async () => {
    await render(
      "[Other](other%20note.md#Intro) [Top](#My%20Heading) [Slug](#my-heading) [Web](https://x.org) [App](irc://x)\n\n# My Heading\n",
    );
    expect(click("Other")).toBe(true);
    expect(openPath).toHaveBeenCalledWith("/v/other note.md", {
      keepViewOnError: true,
    });
    // A fragment is the heading's text or its slug.
    expect(click("Top")).toBe(true);
    click("Slug");
    expect(scrolled).toEqual(["my-heading", "my-heading"]);
    // A web link is the opener plugin's: not prevented.
    expect(click("Web")).toBe(false);
    // Another scheme the sanitizer keeps: not followed, and said why.
    expect(click("App")).toBe(true);
    expect(openPath).toHaveBeenCalledTimes(1);
    expect(
      useToastStore
        .getState()
        .toasts.map((t) => t.message)
        .join(),
    ).toMatch(/does not open irc/);
  });

  it("opens a relative Markdown link with a parent-directory segment", async () => {
    await render("[Guide](drafts/../guides/Getting%20Started.md)\n");
    expect(click("Guide")).toBe(true);
    expect(openPath).toHaveBeenCalledOnce();
    expect(openPath).toHaveBeenCalledWith("/v/guides/Getting Started.md", {
      keepViewOnError: true,
    });
  });

  it("opens a bare [x](Note) as a wikilink resolves it, and says when there is none", async () => {
    invalidateWikilinkCache();
    invokeMock.mockImplementation((cmd: string, args?: { targets?: string[] }) => {
      if (cmd === "resolve_wikilinks") {
        return Promise.resolve(
          (args?.targets ?? []).map((t) => (t === "Plan" ? "/v/notes/Plan.md" : null)),
        );
      }
      return Promise.resolve(null);
    });
    await render("[Plan](Plan#Goals) [Gone](Gone)\n");
    expect(click("Plan")).toBe(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(invokeMock).toHaveBeenCalledWith("resolve_wikilinks", {
      baseDir: "/v",
      targets: ["Plan"],
      vaultRoot: null,
    });
    expect(openPath).toHaveBeenCalledWith("/v/notes/Plan.md", {
      keepViewOnError: true,
    });
    expect(click("Gone")).toBe(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(openPath).toHaveBeenCalledTimes(1);
    expect(
      useToastStore
        .getState()
        .toasts.map((t) => t.message)
        .join(),
    ).toMatch(/No note named “Gone”/);
  });

  it("scrolls to a heading of this document from [[#Heading]]", async () => {
    await render("Go to [[#My Heading]] or [[#Nowhere]].\n\n# My Heading\n");
    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button.wikilink")];
    expect(buttons.map((b) => b.textContent)).toEqual(["My Heading", "Nowhere"]);
    act(() => buttons[0].click());
    expect(scrolled).toEqual(["my-heading"]);
    act(() => buttons[1].click());
    expect(scrolled).toEqual(["my-heading"]);
    expect(
      useToastStore
        .getState()
        .toasts.map((t) => t.message)
        .join(),
    ).toMatch(/No heading or block “Nowhere”/);
    expect(openPath).not.toHaveBeenCalled();
  });

  it("shows a relative image through Rust, and says when one is missing", async () => {
    await render("![pic](assets/my%20pic.png) ![gone](missing.png)\n");
    const img = host.querySelector("img");
    expect(img?.getAttribute("src")).toBe("data:image/png;base64,AA==");
    expect(invokeMock).toHaveBeenCalledWith("read_image_data_url", {
      path: "/v/assets/my pic.png",
    });
    expect(host.textContent).toContain("Missing image “gone”");
  });
});
