/**
 * The toast stack in the corner of the window: the only way the app answers
 * "did that work?" for saves, opens and agent activity. Rendered and clicked
 * the way a person sees it — messages, icons, dismiss — without reading the
 * markup's internals beyond what the interaction needs.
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

import { type ToastInput, useToastStore } from "../store/toastStore";
import { Toast } from "./Toast";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  useToastStore.setState({ toasts: [] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useToastStore.getState().clear();
});

async function render() {
  await act(async () => root.render(createElement(Toast)));
}

/** Enqueue a toast that stays up until dismissed. */
async function push(input: ToastInput) {
  await act(async () => {
    useToastStore.getState().push({ timeout: 0, ...input });
  });
}

const toasts = () => [...host.querySelectorAll(".toast")];

describe("Toast stack", () => {
  it("renders nothing while there is nothing to say", async () => {
    await render();
    expect(host.querySelector(".toast-stack")).toBeNull();
  });

  it("announces each queued toast, oldest first", async () => {
    await render();
    await push({ kind: "success", message: "Saved plan.md" });
    await push({ kind: "error", message: "Export failed" });
    await push({ message: "New: notes.md" });

    const stack = host.querySelector(".toast-stack");
    expect(stack?.getAttribute("role")).toBe("status");
    expect(stack?.getAttribute("aria-live")).toBe("polite");

    expect(toasts().map((el) => el.textContent)).toEqual([
      "Saved plan.md",
      "Export failed",
      "New: notes.md",
    ]);
    expect(toasts()[0].className).toContain("toast--success");
    expect(toasts()[1].className).toContain("toast--error");
    expect(toasts()[2].className).toContain("toast--info");
    // Every toast carries an icon so color is not the only signal.
    for (const el of toasts()) {
      expect(el.querySelector(".toast__icon svg")).not.toBeNull();
    }
  });

  it("dismisses only its own toast on the ✕", async () => {
    await render();
    await push({ message: "first" });
    await push({ message: "second" });

    const close = toasts()[0].querySelector<HTMLButtonElement>(".toast__close");
    expect(close?.getAttribute("aria-label")).toBe("Dismiss notification");
    await act(async () => close!.click());

    expect(toasts().map((el) => el.textContent)).toEqual(["second"]);
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(["second"]);
  });

  it("runs a toast's action and dismisses it when its body is clicked", async () => {
    const onClick = vi.fn();
    await render();
    await push({ message: "New: plan.md — open it", onClick });

    const body = toasts()[0].querySelector<HTMLButtonElement>(".toast__body");
    expect(body?.tagName).toBe("BUTTON");
    expect(toasts()[0].className).toContain("toast--clickable");
    await act(async () => body!.click());

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(toasts()).toHaveLength(0);
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });

  it("keeps a plain toast's body out of the tab order", async () => {
    await render();
    await push({ message: "nothing to open" });

    // With no action the body is a plain div: the only control is the ✕.
    const body = toasts()[0].querySelector(".toast__body");
    expect(body?.tagName).not.toBe("BUTTON");
    expect(toasts()[0].className).not.toContain("toast--clickable");
    expect(toasts()[0].querySelectorAll("button")).toHaveLength(1);
  });
});
