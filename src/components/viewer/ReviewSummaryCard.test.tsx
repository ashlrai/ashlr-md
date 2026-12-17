/**
 * The summary card above an agent's review: what it counts, and where a
 * click on a finding lands. Each finding used to link to a slug of its title
 * with the severity tag cut off ("#sql-injection"), while the heading it
 * came from is slugged with the tag ("#high-sql-injection"), and a list item
 * has no id at all. So no finding in the card went anywhere, or one went to
 * an unrelated heading that happened to share its title. The card is
 * rendered through the Renderer here, as the app renders it.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { Renderer } from "./Renderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

async function renderDoc(content: string, hostClass = ""): Promise<HTMLElement> {
  host = document.createElement("div");
  host.className = hostClass;
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(createElement(Renderer, { content })));
  return host;
}

/** Click the card's entry for `label`; return the element scrolled to. */
function follow(label: string): Element | null {
  const scrolled: Element[] = [];
  const spy = vi
    .spyOn(Element.prototype, "scrollIntoView")
    .mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
  try {
    const entry = [
      ...host.querySelectorAll<HTMLElement>(".review-card__finding-link"),
    ].find((el) => el.textContent === label);
    if (!entry) throw new Error(`no card entry "${label}"`);
    act(() => entry.click());
  } finally {
    spy.mockRestore();
  }
  return scrolled[0] ?? null;
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("review summary card", () => {
  const REVIEW = [
    "# Review of the login change",
    "",
    "## SQL injection",
    "",
    "Background on the class of bug, not a finding.",
    "",
    "## [High] SQL injection",
    "",
    "The query is built by hand. Confidence: 90",
    "",
    "## Low: Unused import",
    "",
    "Confidence: 0.5",
    "",
    "**Critical:** Token is logged",
    "",
  ].join("\n");

  it("counts findings by severity, most severe first", async () => {
    await renderDoc(REVIEW);
    expect(host.querySelector(".review-card__total")?.textContent).toBe("3 findings");
    const badges = [...host.querySelectorAll(".review-badge")].map((b) => [
      b.getAttribute("data-severity"),
      b.querySelector(".review-badge__count")?.textContent,
    ]);
    expect(badges).toEqual([
      ["critical", "1"],
      ["high", "1"],
      ["low", "1"],
    ]);
  });

  it("shows each finding's confidence and the average", async () => {
    await renderDoc(REVIEW);
    expect(host.querySelector(".review-card__confidence")?.textContent).toBe(
      "70% confidence",
    );
    const rows = [...host.querySelectorAll(".review-card__finding")].map(
      (li) => li.textContent,
    );
    expect(rows).toEqual(["SQL injection90%", "Unused import50%", "Token is logged"]);
  });

  it("leaves out the average when no finding states a confidence", async () => {
    await renderDoc("- **High** one\n- **Low** two\n");
    expect(host.querySelector(".review-card")).not.toBeNull();
    expect(host.querySelector(".review-card__confidence")).toBeNull();
    expect(host.querySelector(".review-card__finding-conf")).toBeNull();
  });

  it("names the count in its label for assistive tech", async () => {
    await renderDoc(REVIEW);
    expect(host.querySelector(".review-card")?.getAttribute("aria-label")).toBe(
      "Review summary: 3 findings",
    );
  });

  it("scrolls to the finding's own heading, not one that shares its title", async () => {
    await renderDoc(REVIEW);
    const target = follow("SQL injection");
    expect(target?.tagName).toBe("H2");
    expect(target?.textContent).toContain("[High] SQL injection");
  });

  it("scrolls to a finding written as a heading with a bare severity", async () => {
    await renderDoc(REVIEW);
    expect(follow("Unused import")?.textContent).toContain("Low: Unused import");
  });

  it("scrolls to a finding that is not a heading", async () => {
    await renderDoc(REVIEW);
    const target = follow("Token is logged");
    expect(target?.tagName).toBe("P");
    expect(target?.textContent).toBe("Critical: Token is logged");
  });

  it("counts lines from the top of the file when it has frontmatter", async () => {
    await renderDoc(`---\ntitle: Review\nowner: agent\n---\n\n${REVIEW}`);
    expect(follow("Unused import")?.textContent).toContain("Low: Unused import");
  });

  it("goes to the finding inside an embedded review, as `![[review]]` shows it", async () => {
    await renderDoc(REVIEW, "wikiembed");
    expect(follow("Unused import")?.textContent).toContain("Low: Unused import");
  });

  it("gives a finding with no title an entry that still goes to it", async () => {
    await renderDoc("Intro.\n\n## [High]\n\nFirst.\n\n## [Low]\n\nSecond.\n");
    expect(follow("Low")?.textContent).toContain("[Low]");
  });

  it("marks where the click landed, then clears the mark", async () => {
    await renderDoc(REVIEW);
    vi.useFakeTimers();
    const target = follow("Unused import");
    expect(target?.classList.contains("review-finding-flash")).toBe(true);
    vi.advanceTimersByTime(1300);
    expect(target?.classList.contains("review-finding-flash")).toBe(false);
  });

  it("is not shown for a document that only mentions a severity", async () => {
    await renderDoc("# Notes\n\nThis is a high priority and **Critical:** once.\n");
    expect(host.querySelector(".review-card")).toBeNull();
  });
});
