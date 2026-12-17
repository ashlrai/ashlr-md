/**
 * useDismissOnEscape closes an overlay on Escape, ahead of inner handlers,
 * but not on the Escape that ends an IME composition.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDismissOnEscape } from "./useDismissOnEscape";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe({ close }: { close: () => void }) {
  useDismissOnEscape(close);
  return null;
}

describe("useDismissOnEscape", () => {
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
  });

  const mount = (close: () => void) =>
    act(() => root.render(createElement(Probe, { close })));
  const press = (init: KeyboardEventInit, target: EventTarget = window) => {
    const e = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    act(() => {
      target.dispatchEvent(e);
    });
    return e;
  };

  it("closes on Escape", () => {
    const close = vi.fn();
    mount(close);
    press({ key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("ignores other keys", () => {
    const close = vi.fn();
    mount(close);
    press({ key: "Enter" });
    press({ key: "a" });
    expect(close).not.toHaveBeenCalled();
  });

  it("ignores the Escape that ends an IME composition", () => {
    const close = vi.fn();
    mount(close);
    press({ key: "Escape", isComposing: true });
    press({ key: "Escape", keyCode: 229 });
    expect(close).not.toHaveBeenCalled();
  });

  it("beats an inner handler: Escape never reaches the element in focus", () => {
    const close = vi.fn();
    mount(close);
    const input = document.createElement("input");
    document.body.appendChild(input);
    const inner = vi.fn();
    input.addEventListener("keydown", inner);
    press({ key: "Escape" }, input);
    input.remove();
    expect(close).toHaveBeenCalledTimes(1);
    expect(inner).not.toHaveBeenCalled();
  });

  it("calls the latest close after a re-render", () => {
    const first = vi.fn();
    const second = vi.fn();
    mount(first);
    mount(second);
    press({ key: "Escape" });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("stops listening once unmounted", () => {
    const close = vi.fn();
    mount(close);
    act(() => root.render(null));
    press({ key: "Escape" });
    expect(close).not.toHaveBeenCalled();
  });
});
