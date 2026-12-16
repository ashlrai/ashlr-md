/**
 * useFocusTrap keeps keyboard focus inside a modal (command palette,
 * settings, export, keyboard shortcuts) and gives it back on close. These
 * tests mount the real hook in a React component and press Tab the way the
 * browser delivers it: to whatever element has focus, bubbling up from there.
 */
import { act, createElement, type ReactNode, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFocusTrap } from "./useFocusTrap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Dialog({ id, children }: { id: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  return createElement("div", { id, ref, role: "dialog" }, children);
}

const button = (id: string, props: Record<string, unknown> = {}) =>
  createElement("button", { id, key: id, type: "button", ...props }, id);

let host: HTMLDivElement;
let root: Root;
let trigger: HTMLButtonElement;
let behind: HTMLButtonElement;

function render(node: ReactNode) {
  act(() => root.render(node));
}

/** Press Tab where focus is; true when the trap took it (preventDefault). */
function tab(shift = false): boolean {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  const ev = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: shift,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(ev);
  return ev.defaultPrevented;
}

const focused = () => document.activeElement?.id || document.activeElement?.tagName;

beforeEach(() => {
  // happy-dom does no layout, so every element is 0x0. Give elements a size
  // unless they (or an ancestor) are display:none, as a browser would.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.closest('[style*="display: none"]') ? 0 : 100;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(0);
  trigger = document.createElement("button");
  trigger.id = "trigger";
  behind = document.createElement("button");
  behind.id = "behind";
  host = document.createElement("div");
  document.body.append(trigger, host, behind);
  root = createRoot(host);
  trigger.focus();
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("useFocusTrap", () => {
  it("moves focus to the first control on open and back to the trigger on close", () => {
    render(createElement(Dialog, { id: "modal" }, [button("a"), button("b")]));
    expect(focused()).toBe("a");

    render(null);
    expect(focused()).toBe("trigger");
  });

  it("cycles Tab and Shift+Tab within the dialog", () => {
    render(
      createElement(Dialog, { id: "modal" }, [button("a"), button("b"), button("c")]),
    );

    // Tab between controls is the browser's own move: not taken.
    expect(tab()).toBe(false);
    // On the last control, Tab wraps to the first instead of leaving.
    document.getElementById("c")?.focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("a");
    // On the first, Shift+Tab wraps to the last.
    expect(tab(true)).toBe(true);
    expect(focused()).toBe("c");
  });

  it("skips disabled and hidden controls when opening and wrapping", () => {
    render(
      createElement(Dialog, { id: "modal" }, [
        button("off", { disabled: true }),
        button("a"),
        button("b"),
        createElement(
          "div",
          { key: "h", style: { display: "none" } },
          button("hidden"),
        ),
      ]),
    );
    expect(focused()).toBe("a");

    document.getElementById("b")?.focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("a");
    expect(tab(true)).toBe(true);
    expect(focused()).toBe("b");
  });

  it("brings Tab back into the dialog after focus fell to the page", () => {
    render(createElement(Dialog, { id: "modal" }, [button("a"), button("b")]));
    // A click on a blank part of the dialog drops focus on <body>; Tab then
    // reaches the document, not the dialog, and used to escape the modal.
    (document.activeElement as HTMLElement).blur();
    expect(focused()).toBe("BODY");

    expect(tab()).toBe(true);
    expect(focused()).toBe("a");

    (document.activeElement as HTMLElement).blur();
    expect(tab(true)).toBe(true);
    expect(focused()).toBe("b");
  });

  it("keeps focus on a dialog with nothing focusable in it", () => {
    render(
      createElement(Dialog, { id: "modal" }, createElement("p", { tabIndex: -1 }, "x")),
    );
    const modal = document.getElementById("modal") as HTMLElement;
    modal.tabIndex = -1;
    modal.focus();

    expect(tab()).toBe(true);
    expect(focused()).toBe("modal");
  });

  it("lets a dialog opened over another keep Tab, then hands it back", () => {
    render(
      createElement("div", null, [
        createElement(Dialog, { id: "outer", key: "o" }, [button("o1"), button("o2")]),
        createElement(Dialog, { id: "inner", key: "i" }, [button("i1"), button("i2")]),
      ]),
    );
    // Both opened in one commit: the inner (later) one took focus last.
    expect(focused()).toBe("i1");
    document.getElementById("i2")?.focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("i1");

    // Close the inner one: the outer trap handles Tab again.
    render(
      createElement("div", null, [
        createElement(Dialog, { id: "outer", key: "o" }, [button("o1"), button("o2")]),
      ]),
    );
    document.getElementById("o2")?.focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("o1");
  });

  it("leaves a Tab another handler already took (a field that indents)", () => {
    render(createElement(Dialog, { id: "modal" }, [button("a"), button("b")]));
    const b = document.getElementById("b") as HTMLElement;
    b.addEventListener("keydown", (e) => e.preventDefault());
    b.focus();

    tab();
    expect(focused()).toBe("b");
  });

  it("does not pull focus back to a trigger that was removed while open", () => {
    render(createElement(Dialog, { id: "modal" }, [button("a")]));
    trigger.remove();

    render(null);
    expect(focused()).not.toBe("trigger");
  });

  it("stops trapping Tab once closed", () => {
    render(createElement(Dialog, { id: "modal" }, [button("a")]));
    render(null);
    behind.focus();

    expect(tab()).toBe(false);
    expect(focused()).toBe("behind");
  });
});
