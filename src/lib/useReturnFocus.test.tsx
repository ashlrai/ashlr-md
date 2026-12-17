/**
 * useReturnFocus / useFocusOnOpen: a side panel that stays in the DOM while
 * closed gives focus back to where it was, and takes it when it opens.
 */
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useFocusOnOpen, useReturnFocus } from "./useReturnFocus";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PREFERRED = ["input.search"] as const;

function Page({ open }: { open: boolean }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useReturnFocus(open, panelRef);
  useFocusOnOpen(open, panelRef, PREFERRED);
  return (
    <div>
      <button type="button" id="opener">
        open
      </button>
      <div ref={panelRef} id="panel">
        <button type="button" id="first">
          first
        </button>
        <input className="search" id="search" />
      </div>
    </div>
  );
}

let host: HTMLDivElement;
let root: Root;
const render = (open: boolean) => act(() => root.render(<Page open={open} />));
const el = (id: string) => document.getElementById(id) as HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("useFocusOnOpen", () => {
  it("focuses the preferred control when the panel opens", () => {
    render(false);
    render(true);
    expect(document.activeElement).toBe(el("search"));
  });

  it("falls back to the first focusable control", () => {
    function NoPreferred({ open }: { open: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useFocusOnOpen(open, ref, ["#missing"]);
      return (
        <div ref={ref}>
          <button type="button" id="only">
            only
          </button>
        </div>
      );
    }
    act(() => root.render(<NoPreferred open={true} />));
    expect(document.activeElement).toBe(el("only"));
  });

  it("leaves focus alone when it is already inside the panel", () => {
    render(false);
    el("first").focus();
    render(true);
    expect(document.activeElement).toBe(el("first"));
  });

  it("does not move focus while closed", () => {
    render(false);
    el("opener").focus();
    render(false);
    expect(document.activeElement).toBe(el("opener"));
  });
});

describe("useReturnFocus", () => {
  it("returns focus to what had it when the panel opened", () => {
    render(false);
    el("opener").focus();
    render(true);
    expect(document.activeElement).toBe(el("search"));
    render(false);
    expect(document.activeElement).toBe(el("opener"));
  });

  it("does not steal focus the user already moved elsewhere", () => {
    const other = document.createElement("button");
    document.body.appendChild(other);
    render(false);
    el("opener").focus();
    render(true);
    other.focus();
    render(false);
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("does not refocus an element that has left the page", () => {
    const gone = document.createElement("button");
    document.body.appendChild(gone);
    render(false);
    gone.focus();
    render(true);
    gone.remove();
    render(false);
    expect(document.activeElement).not.toBe(gone);
  });
});
