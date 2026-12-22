// The landing page's own script (landing/index.html), run against the page's
// real markup: what a visitor sees when they click the copy buttons, the
// theme swatches and cards, the mobile menu and the FAQ. No other test runs
// that script, and the site serves it as is.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const html = readFileSync(join(__dirname, "..", "landing", "index.html"), "utf8");
// The one script that is code, not ld+json data.
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

/** Load the page body and run its script, as the browser does on load. */
function loadPage() {
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] ?? "";
  document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/g, "");
  for (const code of script) new Function(code)();
}

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const $$ = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const lit = (sel: string) => $$(sel).filter((b) => b.classList.contains("active")).map((b) => b.dataset.t);

/** Let the awaited clipboard call and its fallback finish. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("the page has exactly one script to run", () => {
  expect(script).toHaveLength(1);
});

describe("copy buttons", () => {
  function stubClipboard(writeText: (t: string) => Promise<void>) {
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  }

  it("copy the command shown beside them and then show their label again", async () => {
    const writes: string[] = [];
    stubClipboard(async (t) => {
      writes.push(t);
    });
    loadPage();
    const button = $<HTMLButtonElement>('[data-copy="cmd-install"]');
    button.click();
    await settle();
    expect(writes).toEqual(["SKIP_APP_BUILD=1 bash scripts/install.sh"]);
    expect(button.textContent).toBe("Copied");
    await vi.advanceTimersByTimeAsync(1200);
    expect(button.textContent).toBe("Copy");
  });

  it("a second click before the label returns does not leave it on Copied", async () => {
    stubClipboard(async () => {});
    loadPage();
    const button = $<HTMLButtonElement>('[data-copy="cmd-json"]');
    button.click();
    await vi.advanceTimersByTimeAsync(600);
    button.click();
    await vi.advanceTimersByTimeAsync(600);
    // The first click's timer must not restore early either.
    expect(button.textContent).toBe("Copied");
    await vi.advanceTimersByTimeAsync(600);
    expect(button.textContent).toBe("Copy");
    await vi.advanceTimersByTimeAsync(5000);
    expect(button.textContent).toBe("Copy");
  });

  it("fall back to the copy command when the clipboard API refuses", async () => {
    stubClipboard(() => Promise.reject(new DOMException("denied", "NotAllowedError")));
    let copied = "";
    const exec = vi.fn(() => {
      copied = document.querySelector("textarea")?.value ?? "";
      return true;
    });
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
    loadPage();
    const button = $<HTMLButtonElement>('[data-copy="cmd-open"]');
    button.click();
    await settle();
    expect(exec).toHaveBeenCalledWith("copy");
    expect(copied).toBe("mdopen samples/agent-plan.md");
    expect(button.textContent).toBe("Copied");
    // The stand-in text area is gone again.
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("say a copy failed, and select the command, when both ways are refused", async () => {
    stubClipboard(() => Promise.reject(new Error("no clipboard")));
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
    loadPage();
    const button = $<HTMLButtonElement>('[data-copy="cmd-claude"]');
    button.click();
    await settle();
    expect(button.textContent).toBe("Copy failed");
    expect(window.getSelection()?.toString()).toBe(
      'claude mcp add --scope user ashlr-md "$(command -v mdopener-mcp)"',
    );
    await vi.advanceTimersByTimeAsync(1200);
    expect(button.textContent).toBe("Copy");
  });
});

describe("themes", () => {
  it("the swatches and the theme cards mark the theme the preview shows", () => {
    loadPage();
    const win = $("#mockWin");
    expect(win.dataset.theme).toBe("paper");
    expect(lit(".theme-switch button")).toEqual(["paper"]);
    expect(lit(".theme-card")).toEqual(["paper"]);

    $('.theme-switch button[data-t="midnight"]').click();
    expect(win.dataset.theme).toBe("midnight");
    expect(lit(".theme-switch button")).toEqual(["midnight"]);
    expect(lit(".theme-card")).toEqual(["midnight"]);

    $('.theme-card[data-t="sepia"]').click();
    expect(win.dataset.theme).toBe("sepia");
    expect(lit(".theme-switch button")).toEqual(["sepia"]);
    expect(lit(".theme-card")).toEqual(["sepia"]);
  });

  it("the preview cycles themes until one is picked, then stays on it", async () => {
    loadPage();
    const win = $("#mockWin");
    await vi.advanceTimersByTimeAsync(2600);
    expect(win.dataset.theme).toBe("sepia");
    expect(lit(".theme-card")).toEqual(["sepia"]);
    await vi.advanceTimersByTimeAsync(2600);
    expect(win.dataset.theme).toBe("midnight");

    $('.theme-switch button[data-t="paper"]').click();
    await vi.advanceTimersByTimeAsync(2600 * 3);
    expect(win.dataset.theme).toBe("paper");
    expect(lit(".theme-switch button")).toEqual(["paper"]);
  });
});

describe("menu, preview modes, steps and FAQ", () => {
  it("the menu button opens and closes the menu, and a link closes it", () => {
    loadPage();
    const button = $<HTMLButtonElement>(".nav-toggle");
    const menu = $("#nav-links");
    button.click();
    expect(menu.classList.contains("open")).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.textContent).toBe("Close");
    menu.querySelector("a")?.click();
    expect(menu.classList.contains("open")).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toBe("Menu");
  });

  it("each preview mode and each step shows its own panel only", () => {
    loadPage();
    for (const [buttons, key, panelAttr] of [
      [".win-modes button", "view", "viewPanel"],
      [".step", "step", "stepPanel"],
    ] as const) {
      const all = $$(buttons);
      expect(all.length).toBeGreaterThan(1);
      for (const b of all) {
        b.click();
        const shown = $$(`[data-${key}-panel]`).filter((p) => !p.hidden);
        expect(shown.map((p) => p.dataset[panelAttr])).toEqual([b.dataset[key]]);
      }
    }
    const last = $$(".step").at(-1);
    expect($$(".step").map((s) => s.getAttribute("aria-selected"))).toEqual(
      $$(".step").map((s) => String(s === last)),
    );
  });

  it("a FAQ question toggles its answer", () => {
    loadPage();
    const item = $(".faq-item");
    const button = item.querySelector("button") as HTMLButtonElement;
    const answer = item.querySelector(".a") as HTMLElement;
    const was = button.getAttribute("aria-expanded") === "true";
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe(String(!was));
    expect(answer.hidden).toBe(was);
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe(String(was));
    expect(answer.hidden).toBe(!was);
  });
});
