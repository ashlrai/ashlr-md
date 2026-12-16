// @vitest-environment happy-dom
import type { KeyboardEvent } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { listArrowFocus } from "./listArrowFocus";

function setup(disabledIndex?: number) {
  const list = document.createElement("div");
  const buttons = [0, 1, 2].map((i) => {
    const b = document.createElement("button");
    b.disabled = i === disabledIndex;
    list.appendChild(b);
    return b;
  });
  document.body.appendChild(list);
  return { list, buttons };
}

function press(
  list: HTMLElement,
  target: HTMLElement,
  key: string,
  mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; composing: boolean }> = {},
  horizontal = false,
) {
  let prevented = false;
  const e = {
    key,
    altKey: false,
    metaKey: false,
    ctrlKey: !!mods.ctrlKey,
    shiftKey: !!mods.shiftKey,
    nativeEvent: { isComposing: !!mods.composing },
    currentTarget: list,
    target,
    preventDefault: () => {
      prevented = true;
    },
  } as unknown as KeyboardEvent;
  listArrowFocus(e, horizontal);
  return prevented;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("listArrowFocus", () => {
  it("moves focus down/up and wraps at both ends", () => {
    const { list, buttons } = setup();
    expect(press(list, buttons[0], "ArrowDown")).toBe(true);
    expect(document.activeElement).toBe(buttons[1]);
    press(list, buttons[2], "ArrowDown");
    expect(document.activeElement).toBe(buttons[0]);
    press(list, buttons[0], "ArrowUp");
    expect(document.activeElement).toBe(buttons[2]);
  });

  it("Home and End jump to the ends", () => {
    const { list, buttons } = setup();
    press(list, buttons[1], "End");
    expect(document.activeElement).toBe(buttons[2]);
    press(list, buttons[1], "Home");
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("uses left/right when horizontal and ignores up/down", () => {
    const { list, buttons } = setup();
    expect(press(list, buttons[0], "ArrowRight", {}, true)).toBe(true);
    expect(document.activeElement).toBe(buttons[1]);
    expect(press(list, buttons[1], "ArrowDown", {}, true)).toBe(false);
  });

  it("skips disabled buttons", () => {
    const { list, buttons } = setup(1);
    press(list, buttons[0], "ArrowDown");
    expect(document.activeElement).toBe(buttons[2]);
  });

  it("leaves modified, composing and non-list keys alone", () => {
    const { list, buttons } = setup();
    expect(press(list, buttons[0], "ArrowDown", { shiftKey: true })).toBe(false);
    expect(press(list, buttons[0], "ArrowDown", { ctrlKey: true })).toBe(false);
    expect(press(list, buttons[0], "ArrowDown", { composing: true })).toBe(false);
    expect(press(list, buttons[0], "a")).toBe(false);
    expect(press(list, list, "ArrowDown")).toBe(false); // target is not a button
    expect(document.activeElement).not.toBe(buttons[1]);
  });
});
