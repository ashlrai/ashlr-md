/**
 * Callout: the card remark-callouts' `> [!TYPE]` blockquotes render as. Each
 * of the five types shows its own title, is announced as a note, keeps the
 * body, and never leaks the hast node onto the DOM.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CalloutType } from "../../lib/remark-callouts";
import { Callout } from "./Callout";

const render = (type: string, body = "Body text") =>
  renderToStaticMarkup(
    createElement(
      Callout,
      { calloutType: type as CalloutType },
      createElement("p", null, body),
    ),
  );

describe("Callout", () => {
  it.each([
    ["note", "Note"],
    ["tip", "Tip"],
    ["warning", "Warning"],
    ["important", "Important"],
    ["caution", "Caution"],
  ])("renders %s with the title %s, its class and data attribute", (type, title) => {
    const html = render(type);
    expect(html).toContain(`class="callout callout-${type}"`);
    expect(html).toContain(`data-callout="${type}"`);
    expect(html).toContain('role="note"');
    expect(html).toContain(`<span class="callout-title">${title}</span>`);
    expect(html).toContain('<div class="callout-body"><p>Body text</p></div>');
  });

  it("gives every type its own decorative icon", () => {
    const icons = ["note", "tip", "warning", "important", "caution"].map(
      (t) => /<svg.*?<\/svg>/.exec(render(t))?.[0],
    );
    expect(icons.every((i) => i?.includes('aria-hidden="true"'))).toBe(true);
    expect(new Set(icons).size).toBe(5);
  });

  it("falls back to the Note title and icon for an unknown type", () => {
    const html = render("mystery");
    expect(html).toContain(">Note</span>");
    expect(/<svg.*?<\/svg>/.exec(html)?.[0]).toBe(
      /<svg.*?<\/svg>/.exec(render("note"))?.[0],
    );
  });

  it("does not put the hast node on the DOM", () => {
    const html = renderToStaticMarkup(
      createElement(Callout, {
        calloutType: "tip",
        node: { type: "element", tagName: "div", properties: {}, children: [] },
      }),
    );
    expect(html).not.toContain("node=");
  });
});
