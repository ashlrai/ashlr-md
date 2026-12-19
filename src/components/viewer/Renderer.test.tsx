/**
 * The read view's own contract: which block a fenced code block becomes,
 * the kind badge over an agent document, what an image the app will not
 * show says instead, and that raw HTML form fields stay plain fields. The
 * other Renderer tests cover links, embeds, tasks and remote images.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
// Highlighting is async and beside the point: the plain fallback shows.
vi.mock("../../lib/shiki", () => ({
  highlightCode: vi.fn().mockResolvedValue(null),
}));
const mermaidRender = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="7" height="1"></rect></svg>',
  }),
);
vi.mock("mermaid", () => ({
  default: { initialize: vi.fn(), render: mermaidRender },
}));

import { useDocumentStore } from "../../store/documentStore";
import { Renderer } from "./Renderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  mermaidRender.mockClear();
  useDocumentStore.setState({ path: "/notes/doc.md", content: "" });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDocumentStore.setState({ path: null, content: "" });
});

async function render(content: string) {
  await act(async () => {
    root.render(createElement(Renderer, { content }));
  });
  // Let lazy loads (mermaid, image reads) settle.
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

const badge = () => host.querySelector<HTMLElement>(".doc-kind-badge");

describe("fenced code in the read view", () => {
  it("a diff fence becomes hunks a reader can apply or reject", async () => {
    await render(
      ["Change:", "", "```diff", "@@ -1,1 +1,1 @@", "-old", "+new", "```", ""].join(
        "\n",
      ),
    );
    const hunk = host.querySelector(".diff-hunk");
    expect(hunk?.querySelector(".diff-hunk-header-text")?.textContent).toBe(
      "@@ -1,1 +1,1 @@",
    );
    const labels = [...(hunk?.querySelectorAll("button") ?? [])].map(
      (b) => b.textContent,
    );
    expect(labels).toEqual(expect.arrayContaining(["Apply", "Reject"]));
  });

  it("a mermaid fence is drawn as a diagram from its source", async () => {
    await render(["```mermaid", "graph TD; A-->B", "```", ""].join("\n"));
    // mermaid and DOMPurify load on demand (happy-dom's DOMPurify keeps the
    // drawing, not its <svg> wrapper, as in MermaidBlock.test.ts).
    await vi.waitFor(() =>
      expect(host.querySelector('.mermaid-block rect[width="7"]')).not.toBeNull(),
    );
    expect(mermaidRender).toHaveBeenCalledWith(expect.any(String), "graph TD; A-->B");
    // Not also shown as a code block.
    expect(host.querySelector(".code-block")).toBeNull();
  });

  it("any other fence is a code block holding the code exactly, without the closing newline", async () => {
    await render(["```ts", "const a = 1;", "  indented();", "```", ""].join("\n"));
    expect(host.querySelector(".diff-hunk")).toBeNull();
    expect(host.querySelector(".mermaid-block")).toBeNull();
    expect(host.querySelector(".code-block")?.getAttribute("data-lang")).toBe("ts");
    expect(host.querySelector("pre code")?.textContent).toBe(
      "const a = 1;\n  indented();",
    );
  });
});

describe("the kind badge over an agent document", () => {
  it("names a diff document and counts its hunks", async () => {
    await render(
      [
        "# Patch",
        "",
        "```diff",
        "@@ -1 +1 @@",
        "-a",
        "+b",
        "@@ -5 +5 @@",
        "-c",
        "+d",
        "```",
        "",
      ].join("\n"),
    );
    expect(badge()?.dataset.kind).toBe("diff");
    expect(badge()?.textContent).toBe("±Diff0/2");
    expect(host.querySelector(".markdown-body")?.getAttribute("data-doc-kind")).toBe(
      "diff",
    );
  });

  it("names a document of three or more file sections as multi-file", async () => {
    await render(
      ["src/a.ts", "src/b.ts", "src/c.ts"]
        .map((p) => `### ${p}\n\n\`\`\`ts\nexport {};\n\`\`\`\n`)
        .join("\n"),
    );
    expect(badge()?.dataset.kind).toBe("multi-file");
    expect(badge()?.textContent).toBe("⊞Multi-file");
  });

  it("shows no badge on an ordinary note", async () => {
    await render("# Groceries\n\nMilk and eggs.\n");
    expect(badge()).toBeNull();
    expect(host.querySelector(".markdown-body")?.hasAttribute("data-doc-kind")).toBe(
      false,
    );
  });
});

describe("images the read view will not show", () => {
  it("says why in place of an image with no source", async () => {
    await render("![a chart]()\n");
    const broken = host.querySelector<HTMLElement>(".wikiembed--broken");
    expect(broken?.textContent).toBe("⚠ a chart");
    expect(broken?.title).toBe("The image has no source.");
    expect(host.querySelector("img")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("read_image_data_url", expect.anything());
  });

  it("names an image that cannot be read as missing", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "read_image_data_url") throw new Error("No such file or directory");
      return null;
    });
    await render("![logo](assets/logo.png)\n");
    expect(invoke).toHaveBeenCalledWith("read_image_data_url", {
      path: "/notes/assets/logo.png",
    });
    const broken = host.querySelector<HTMLElement>(".wikiembed--broken");
    expect(broken?.textContent).toBe("⚠ Missing image “logo”");
    expect(broken?.title).toBe("/notes/assets/logo.png");
  });

  it("shows a local image it could read, from the document's folder", async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === "read_image_data_url" ? "data:image/png;base64,AAAA" : null,
    );
    await render("![logo](assets/logo.png)\n");
    const img = host.querySelector("img");
    expect(img?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(img?.getAttribute("alt")).toBe("logo");
  });
});

describe("raw HTML form fields", () => {
  it("keeps a text field a plain field, and a checkbox a task checkbox", async () => {
    await render('<input type="text" value="hi">\n\n- [ ] task\n');
    const text = host.querySelector<HTMLInputElement>('input[type="text"]');
    expect(text).not.toBeNull();
    expect(text?.value).toBe("hi");
    expect(text?.hasAttribute("node")).toBe(false);
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
  });
});
