/**
 * The Copy and Run buttons in a code block's header. Run starts a shell
 * command from a document, so what matters is that nothing runs before the
 * reader says yes, and that a keyboard user can answer: the question used to
 * replace the Run button under their focus, which then fell to the page, so
 * they had to tab back through the document to find Yes or Cancel.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useToastStore } from "../../store/toastStore";
import { CodeActions } from "./CodeActions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

async function mount(lang: string, onRun = vi.fn(), code = "echo hi") {
  await act(async () => root.render(createElement(CodeActions, { code, lang, onRun })));
  return onRun;
}

const button = (cls: string) => host.querySelector<HTMLButtonElement>(`.${cls}`);

async function click(cls: string) {
  const el = button(cls);
  if (!el) throw new Error(`no .${cls} button`);
  await act(async () => el.click());
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Copy", () => {
  it("puts the code on the clipboard and says so for a moment", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await mount("ts", vi.fn(), "const a = 1;\n  indented();");
    vi.useFakeTimers();
    await click("copy-btn");
    expect(write).toHaveBeenCalledWith("const a = 1;\n  indented();");
    expect(button("copy-btn")?.textContent).toBe("Copied");
    await act(async () => vi.advanceTimersByTime(1500));
    expect(button("copy-btn")?.textContent).toBe("Copy");
  });

  it("does not claim a copy the clipboard refused, and says why", async () => {
    // A refused copy used to do nothing at all: no tick, and no word why.
    useToastStore.setState({ toasts: [] });
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    await mount("ts");
    await click("copy-btn");
    expect(button("copy-btn")?.textContent).toBe("Copy");
    expect(useToastStore.getState().toasts.map((t) => [t.kind, t.message])).toEqual([
      [
        "error",
        "Couldn't copy to the clipboard: denied. Click the window to focus it, then copy again.",
      ],
    ]);
  });
});

describe("Run", () => {
  it.each(["bash", "sh", "zsh", "shell"])("is offered for a %s block", async (lang) => {
    await mount(lang);
    expect(button("run-btn")?.textContent).toBe("Run");
  });

  it.each([
    "text",
    "ts",
    "python",
    "powershell",
    "bashrc",
  ])("is not offered for a %s block", async (lang) => {
    await mount(lang);
    expect(button("run-btn")).toBeNull();
    expect(button("copy-btn")).not.toBeNull();
  });

  it("asks before running, and runs the block's code only on Yes", async () => {
    const onRun = await mount("bash", vi.fn(), "rm -rf build");
    await click("run-btn");
    expect(host.querySelector(".run-confirm-label")?.textContent).toBe(
      "Run this command?",
    );
    expect(onRun).not.toHaveBeenCalled();
    await click("run-confirm-yes");
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("rm -rf build");
    expect(host.querySelector(".run-confirm")).toBeNull();
  });

  it("runs nothing on Cancel and offers Run again", async () => {
    const onRun = await mount("bash");
    await click("run-btn");
    await click("run-confirm-no");
    expect(onRun).not.toHaveBeenCalled();
    expect(host.querySelector(".run-confirm")).toBeNull();
    expect(button("run-btn")?.textContent).toBe("Run");
  });

  it("shows the command as running and takes no second run until it ends", async () => {
    let finish: () => void = () => {};
    const onRun = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    await mount("bash", onRun);
    await click("run-btn");
    await click("run-confirm-yes");
    expect(button("run-btn")?.textContent).toBe("Running…");
    await click("run-btn");
    expect(host.querySelector(".run-confirm")).toBeNull();
    expect(onRun).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    expect(button("run-btn")?.textContent).toBe("Run");
    await click("run-btn");
    expect(host.querySelector(".run-confirm")).not.toBeNull();
  });

  it("moves keyboard focus to Cancel when it asks, so Enter twice runs nothing", async () => {
    const onRun = await mount("bash");
    button("run-btn")?.focus();
    await click("run-btn");
    expect(document.activeElement).toBe(button("run-confirm-no"));
    await act(async () => (document.activeElement as HTMLElement).click());
    expect(onRun).not.toHaveBeenCalled();
  });

  it.each([
    "run-confirm-no",
    "run-confirm-yes",
  ])("gives focus back to Run after %s", async (answer) => {
    await mount("bash");
    await click("run-btn");
    await click(answer);
    expect(document.activeElement).toBe(button("run-btn"));
  });

  it("leaves focus where it is when the block first renders", async () => {
    const elsewhere = document.createElement("input");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    await mount("bash");
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});
