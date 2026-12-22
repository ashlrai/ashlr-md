/**
 * useCopied: the one Copy-button behavior. The components that use it cover
 * the plain copy and the refusal; this pins what only the shared hook decides.
 */
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useToastStore } from "../store/toastStore";
import { clipboardError } from "./errorText";
import { mountRoot, unmountRoot } from "./test-react";
import { useCopied } from "./useCopied";

function CopyButton({ ms }: { ms?: number }) {
  const [copied, copy] = useCopied(ms);
  return (
    <button type="button" onClick={() => void copy("some text")}>
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

let host: HTMLDivElement;
let root: Root;
const label = () => host.querySelector("button")?.textContent;
const click = () => act(async () => host.querySelector("button")?.click());
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

beforeEach(() => {
  ({ host, root } = mountRoot());
  useToastStore.setState({ toasts: [] });
  vi.useFakeTimers();
});

afterEach(() => {
  unmountRoot(host, root);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useCopied", () => {
  it("says Copied for 1.4 seconds unless asked for longer", async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    act(() => root.render(<CopyButton />));
    await click();
    expect(write).toHaveBeenCalledWith("some text");
    await wait(1399);
    expect(label()).toBe("Copied");
    await wait(1);
    expect(label()).toBe("Copy");

    act(() => root.render(<CopyButton ms={2000} />));
    await click();
    await wait(1999);
    expect(label()).toBe("Copied");
    await wait(1);
    expect(label()).toBe("Copy");
  });

  it("a second copy restarts the moment instead of ending it early", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    act(() => root.render(<CopyButton />));
    await click();
    await wait(1000);
    await click();
    await wait(1000);
    expect(label()).toBe("Copied");
    await wait(400);
    expect(label()).toBe("Copy");
  });

  it("claims no copy the clipboard refused, and says why", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    act(() => root.render(<CopyButton />));
    await click();
    expect(label()).toBe("Copy");
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
      clipboardError(new Error("denied")),
    ]);
  });

  it("leaves no timer behind when the button goes away", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    act(() => root.render(<CopyButton />));
    await click();
    act(() => root.render(null));
    expect(vi.getTimerCount()).toBe(0);
  });
});
