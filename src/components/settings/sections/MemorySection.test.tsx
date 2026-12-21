/**
 * Preferences > "What Ashlr remembers": add a fact, see it listed, forget one
 * or all. Enter adds, but not the Enter that commits an IME composition.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useMemoryStore } from "../../../store/memoryStore";
import { MemorySection } from "./MemorySection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  useMemoryStore.setState({ items: [] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(MemorySection)));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const input = () => host.querySelector<HTMLInputElement>("input")!;
const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  ) as HTMLButtonElement | undefined;
const listed = () =>
  [...host.querySelectorAll(".settings-memory-text")].map((e) => e.textContent);

/** Type into the controlled input the way a browser does. */
async function type(text: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!
      .set!;
    set.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    input().dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...init }),
    );
  });
}

describe("Preferences: what Ashlr remembers", () => {
  it("starts empty, with nothing to add or forget", () => {
    expect(host.textContent).toContain("Nothing remembered yet.");
    expect(button("Remember")?.disabled).toBe(true);
    expect(button("Forget everything")).toBeUndefined();
  });

  it("remembers a fact on click, trimmed, and clears the box", async () => {
    await type("  I prefer TypeScript  ");
    expect(button("Remember")?.disabled).toBe(false);
    await act(async () => button("Remember")!.click());
    expect(listed()).toEqual(["I prefer TypeScript"]);
    expect(input().value).toBe("");
    expect(useMemoryStore.getState().items[0].source).toBe("user");
  });

  it("remembers on Enter, but not while an input method is composing", async () => {
    await type("日本語");
    await press("Enter", { isComposing: true });
    await press("Enter", { keyCode: 229 });
    expect(listed()).toEqual([]);
    await press("Enter");
    expect(listed()).toEqual(["日本語"]);
  });

  it("ignores a blank entry and a repeat of what it knows", async () => {
    await type("   ");
    await press("Enter");
    expect(listed()).toEqual([]);
    for (let i = 0; i < 2; i++) {
      await type("same fact");
      await press("Enter");
    }
    expect(listed()).toEqual(["same fact"]);
  });

  it("forgets one fact, then everything", async () => {
    for (const t of ["a", "b", "c"]) {
      await type(t);
      await press("Enter");
    }
    await act(async () =>
      host.querySelectorAll<HTMLButtonElement>(".settings-memory-del")[1].click(),
    );
    expect(listed()).toEqual(["a", "c"]);
    await act(async () => button("Forget everything")!.click());
    expect(listed()).toEqual([]);
    expect(host.textContent).toContain("Nothing remembered yet.");
  });
});
