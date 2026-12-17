/**
 * Behavior of three small pieces of chrome that had no test of their own:
 * the path Breadcrumb, the MissingFileBanner (file deleted under the open
 * document) and the ReviewSummaryCard (header of an agent review). Each is
 * rendered and used as a person would; no implementation details are read.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

import { detectReviewDoc } from "../../lib/reviewDoc";
import { useDocumentStore } from "../../store/documentStore";
import { ReviewSummaryCard } from "../viewer/ReviewSummaryCard";
import { Breadcrumb } from "./Breadcrumb";
import { MissingFileBanner } from "./MissingFileBanner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function render(node: ReturnType<typeof createElement>) {
  await act(async () => root.render(node));
}

describe("Breadcrumb", () => {
  const crumbs = () =>
    [...host.querySelectorAll(".breadcrumb-seg")].map((el) => el.textContent);

  it("renders nothing when no document is open", async () => {
    useDocumentStore.setState({ path: null });
    await render(createElement(Breadcrumb));
    expect(host.querySelector("nav")).toBeNull();
  });

  it("shows every folder and the file for a shallow path", async () => {
    useDocumentStore.setState({ path: "/Users/me/notes/plan.md" });
    await render(createElement(Breadcrumb));
    expect(crumbs()).toEqual(["Users", "me", "notes", "plan.md"]);
    expect(host.querySelector(".is-file")?.textContent).toBe("plan.md");
  });

  it("collapses the middle of a deep path but keeps the nearest folders", async () => {
    useDocumentStore.setState({ path: "/a/b/c/d/e/f/doc.md" });
    await render(createElement(Breadcrumb));
    expect(crumbs()).toEqual(["a", "…", "e", "f", "doc.md"]);
    expect(
      host.querySelector(".breadcrumb-ellipsis")?.getAttribute("title"),
    ).toBeNull();
  });

  it("reads a Windows path with backslashes", async () => {
    useDocumentStore.setState({ path: "C:\\Users\\me\\doc.md" });
    await render(createElement(Breadcrumb));
    expect(crumbs()).toEqual(["C:", "Users", "me", "doc.md"]);
  });
});

describe("MissingFileBanner", () => {
  it("names the file, says the text is kept, and routes both buttons", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const saveAs = vi.fn().mockResolvedValue(undefined);
    useDocumentStore.setState({ fileName: "gone.md", save, saveAs });
    await render(createElement(MissingFileBanner));

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("gone.md");
    expect(alert?.textContent).toContain("Your text is still here");

    const button = (label: string) =>
      [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.startsWith(label),
      );
    await act(async () => button("Recreate")?.click());
    expect(save).toHaveBeenCalledTimes(1);
    expect(saveAs).not.toHaveBeenCalled();
    await act(async () => button("Save As")?.click());
    expect(saveAs).toHaveBeenCalledTimes(1);
  });
});

describe("ReviewSummaryCard", () => {
  const REVIEW = [
    "# Review",
    "",
    "## [critical] Token leaks into logs",
    "Confidence: 90",
    "",
    "## [minor] Rename helper",
    "Confidence: 70",
  ].join("\n");

  it("summarizes a detected review: total, confidence, severities, findings", async () => {
    const summary = detectReviewDoc(REVIEW);
    expect(summary).not.toBeNull();
    await render(createElement(ReviewSummaryCard, { summary: summary! }));

    expect(host.querySelector("aside")?.getAttribute("aria-label")).toBe(
      "Review summary: 2 findings",
    );
    expect(host.textContent).toContain("2 findings");
    expect(host.textContent).toContain("80% confidence");
    expect(host.querySelectorAll(".review-badge").length).toBe(2);
    const links = [...host.querySelectorAll(".review-card__finding-link")].map(
      (el) => el.textContent,
    );
    expect(links).toHaveLength(2);
    expect(links[0]).toContain("Token leaks into logs");
  });

  it("omits the confidence chip when no finding carries one", async () => {
    const summary = detectReviewDoc("## [major] One\n\n## [minor] Two\n");
    expect(summary).not.toBeNull();
    await render(createElement(ReviewSummaryCard, { summary: summary! }));
    expect(host.querySelector(".review-card__confidence")).toBeNull();
  });

  it("clicking a finding scrolls to and flags the block of its source line", async () => {
    vi.useFakeTimers();
    try {
      const summary = detectReviewDoc(REVIEW)!;
      const body = document.createElement("div");
      body.className = "markdown-body";
      const target = document.createElement("h2");
      target.dataset.sourceLine = String(summary.findings[1].line);
      const scroll = vi.fn();
      target.scrollIntoView = scroll;
      body.appendChild(target);
      host.appendChild(body);
      const mount = document.createElement("div");
      body.appendChild(mount);
      const inner = createRoot(mount);
      await act(async () =>
        inner.render(createElement(ReviewSummaryCard, { summary })),
      );

      const links = mount.querySelectorAll<HTMLButtonElement>(
        ".review-card__finding-link",
      );
      await act(async () => links[1].click());
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(target.classList.contains("review-finding-flash")).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1300);
      });
      expect(target.classList.contains("review-finding-flash")).toBe(false);
      act(() => inner.unmount());
    } finally {
      vi.useRealTimers();
    }
  });
});
