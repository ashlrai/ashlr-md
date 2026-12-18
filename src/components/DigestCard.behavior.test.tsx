/**
 * The "Since you last looked" digest card is the launch surface for the
 * on-device activity digest. These tests pin what a person sees: nothing while
 * hidden, a counting line while the summary computes, the summary plus a
 * Review action once ready, and dismissal that actually dismisses.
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

import type { MdFileInfo } from "../lib/activity";
import { useDigestStore } from "../store/digestStore";
import { useUiStore } from "../store/uiStore";
import { DigestCard } from "./DigestCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function file(name: string): MdFileInfo {
  return {
    path: `/vault/${name}`,
    name,
    dir: "/vault",
    mtimeMs: 1000,
    size: 10,
  };
}

beforeEach(() => {
  useDigestStore.setState({
    status: "hidden",
    changedFiles: [],
    summary: "",
    genId: 0,
  });
  useUiStore.setState({ activityOpen: false });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDigestStore.getState().dismiss();
  useUiStore.setState({ activityOpen: false });
});

async function render() {
  await act(async () => root.render(createElement(DigestCard)));
}

describe("DigestCard", () => {
  it("renders nothing while the digest is hidden", async () => {
    await render();
    expect(host.querySelector(".digest-card")).toBeNull();
  });

  it("counts the changed files while the summary computes", async () => {
    useDigestStore.setState({
      status: "computing",
      changedFiles: [file("a.md"), file("b.md"), file("c.md")],
    });
    await render();
    expect(host.textContent).toContain("Summarizing 3 changed files");
    // No summary or Review button until the digest is actually ready.
    expect(host.querySelector(".digest-card__summary")).toBeNull();
    expect(host.querySelector(".digest-card__actions")).toBeNull();
  });

  it("uses the singular 'file' for a single changed file", async () => {
    useDigestStore.setState({
      status: "computing",
      changedFiles: [file("only.md")],
    });
    await render();
    expect(host.textContent).toContain("Summarizing 1 changed file");
    expect(host.textContent).not.toContain("files");
  });

  it("shows the summary and a Review action once ready", async () => {
    useDigestStore.setState({
      status: "ready",
      changedFiles: [file("a.md"), file("b.md")],
      summary: "Two notes changed: a.md was rewritten.",
    });
    await render();

    const card = host.querySelector(".digest-card");
    expect(card?.getAttribute("role")).toBe("status");
    expect(card?.getAttribute("aria-live")).toBe("polite");
    expect(host.textContent).toContain("Two notes changed: a.md was rewritten.");
    expect(host.textContent).toContain("Since you last looked");
    const review = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Review"),
    );
    expect(review?.textContent).toContain("Review 2 files");
  });

  it("the ✕ dismisses the card and clears the digest", async () => {
    useDigestStore.setState({
      status: "ready",
      changedFiles: [file("a.md")],
      summary: "one",
    });
    await render();

    const close = host.querySelector<HTMLButtonElement>(".digest-card__close");
    expect(close?.getAttribute("aria-label")).toBe("Dismiss digest");
    await act(async () => close!.click());

    expect(host.querySelector(".digest-card")).toBeNull();
    expect(useDigestStore.getState().status).toBe("hidden");
    expect(useDigestStore.getState().changedFiles).toHaveLength(0);
  });

  it("Review opens the activity drawer and dismisses the card", async () => {
    useDigestStore.setState({
      status: "ready",
      changedFiles: [file("a.md")],
      summary: "one",
    });
    await render();

    const review = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Review 1 file"),
    )!;
    await act(async () => review.click());

    expect(useUiStore.getState().activityOpen).toBe(true);
    expect(useDigestStore.getState().status).toBe("hidden");
    expect(host.querySelector(".digest-card")).toBeNull();
  });
});
