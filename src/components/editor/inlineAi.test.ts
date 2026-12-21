/**
 * The inline-AI overlay both editors share, driven directly: what each
 * phase shows, what each control does, and which next step a failure is
 * given. The editors' own suites reach it only through a failed Rewrite.
 * Then the run both editors share (useInlineTransform), over a plain string
 * standing in for the editor.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The model a transform streams from. Each test says what it sends.
const model = vi.hoisted(() => ({
  run: (_opts: {
    onDelta: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<void> => Promise.resolve(),
}));
vi.mock("../../ai/inline", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../ai/inline")>();
  return { ...real, runInlineTransform: vi.fn((opts) => model.run(opts)) };
});

import { ANTHROPIC_BILLING_URL, NO_PROVIDER_MESSAGE } from "../../ai/errors";
import {
  INLINE_RETRY_DELAY_MS,
  NoProviderError,
  runInlineTransform,
} from "../../ai/inline";
import { useAIStore } from "../../store/aiStore";
import { useUiStore } from "../../store/uiStore";
import {
  estimateTokens,
  INLINE_ACTIONS,
  InlineAiOverlay,
  type InlinePhase,
  type InlineSelection,
  inlineFailurePhase,
  useInlineTransform,
} from "./inlineAi";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const errorPhase = (e: unknown, retry: (() => void) | null = null) => {
  const phase = inlineFailurePhase(e, retry);
  if (phase === "dismiss" || phase.kind !== "error") {
    throw new Error("expected an error phase");
  }
  return phase;
};

describe("estimateTokens", () => {
  it("counts one token per four characters, rounded up", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("a")).toBe(1);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });
});

describe("inlineFailurePhase", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a cancelled transform dismisses the overlay instead of showing an error", () => {
    expect(inlineFailurePhase(new DOMException("Aborted", "AbortError"), vi.fn())).toBe(
      "dismiss",
    );
    // The bridge's own word for a cancel, as the AI sidebar accepts it.
    expect(inlineFailurePhase(new Error("Aborted"), vi.fn())).toBe("dismiss");
  });

  it("no provider offers setup and no retry, even when one is possible", () => {
    expect(errorPhase(new NoProviderError(), vi.fn())).toEqual({
      kind: "error",
      message: NO_PROVIDER_MESSAGE,
      retryFn: null,
      setup: true,
    });
  });

  it("a failure a retry can fix runs the retry once, after the pause", () => {
    const retry = vi.fn();
    const phase = errorPhase(new Error("Anthropic error 529: overloaded_error"), retry);
    expect(phase.fix).toBeUndefined();
    expect(phase.message).toContain("overloaded");
    expect(phase.detail).toBe("Anthropic error 529: overloaded_error");

    phase.retryFn?.();
    vi.advanceTimersByTime(INLINE_RETRY_DELAY_MS - 1);
    expect(retry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(retry).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("offers no retry when the caller has none to give", () => {
    expect(errorPhase(new Error("Anthropic error 529: overloaded_error")).retryFn).toBe(
      null,
    );
  });

  it.each([
    ["key", 'Anthropic error 401 Unauthorized: {"type":"authentication_error"}'],
    [
      "credit",
      'Anthropic error 400 Bad Request: {"message":"credit balance is too low"}',
    ],
    [
      "config",
      "ANTHROPIC_BASE_URL refused: it is not a valid URL. No request was sent.",
    ],
  ] as const)("a failure that needs a %s fix offers that, not a retry", (fix, raw) => {
    const phase = errorPhase(new Error(raw), vi.fn());
    expect(phase.fix).toBe(fix);
    expect(phase.retryFn).toBeNull();
  });

  it("puts the command a fix needs on the one line the overlay has", () => {
    const phase = errorPhase(new Error("Ollama not reachable"), vi.fn());
    expect(phase.message).toContain("(ollama serve)");
  });
});

describe("InlineAiOverlay", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onAction = vi.fn();
  const onAbort = vi.fn();
  const onClose = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useUiStore.setState({ settingsOpen: false });
    useAIStore.setState({ open: false });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  function show(phase: InlinePhase, anchor: { top: number; left: number } | null) {
    act(() =>
      root.render(
        createElement(InlineAiOverlay, { anchor, phase, onAction, onAbort, onClose }),
      ),
    );
  }
  const at = { top: 120, left: 40 };
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  const click = (el: Element | undefined) => {
    expect(el).toBeDefined();
    act(() => (el as HTMLElement).click());
  };

  it("renders nothing until there is a selection to anchor to", () => {
    show({ kind: "menu" }, null);
    expect(host.innerHTML).toBe("");
  });

  it("sits at the anchor it is given", () => {
    show({ kind: "menu" }, at);
    const overlay = host.querySelector<HTMLElement>(".inline-ai");
    expect(overlay?.style.top).toBe("120px");
    expect(overlay?.style.left).toBe("40px");
  });

  it("the menu lists every action, and each runs with its id and label", () => {
    show({ kind: "menu" }, at);
    const toolbar = host.querySelector('[role="toolbar"]');
    expect(toolbar?.getAttribute("aria-label")).toBe("AI actions for selection");
    expect(toolbar?.querySelectorAll("button").length).toBe(INLINE_ACTIONS.length);
    for (const a of INLINE_ACTIONS) click(button(a.label));
    expect(onAction.mock.calls).toEqual(INLINE_ACTIONS.map((a) => [a.id, a.label]));
  });

  it("pressing on the overlay does not take the selection from the editor", () => {
    show({ kind: "menu" }, at);
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    act(() => {
      button("Rewrite")?.dispatchEvent(press);
    });
    expect(press.defaultPrevented).toBe(true);
  });

  it("a running transform names the action, its token counts and a way to stop", () => {
    show({ kind: "running", label: "Rewrite", inputTokens: 12, outputTokens: 3 }, at);
    const pill = host.querySelector(".inline-ai-pill");
    expect(pill?.textContent).toContain("Rewrite…");
    expect(host.querySelector(".inline-ai-tokens")?.textContent).toBe("12↓→3");
    expect(host.querySelector('[role="toolbar"]')).toBeNull();

    const stop = host.querySelector('button[aria-label="Abort generation"]');
    click(stop ?? undefined);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("an error is announced, with the provider's own words as its tooltip", () => {
    show(
      { kind: "error", message: "It failed.", detail: "raw 500", retryFn: null },
      at,
    );
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("It failed.");
    expect(host.querySelector(".inline-ai-error-msg")?.getAttribute("title")).toBe(
      "raw 500",
    );
    expect(host.querySelectorAll("button, a").length).toBe(0);
  });

  it("Retry runs the retry it was given", () => {
    const retryFn = vi.fn();
    show({ kind: "error", message: "It failed.", retryFn }, at);
    click(button("Retry"));
    expect(retryFn).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a key to replace opens Preferences and closes the overlay", () => {
    show({ kind: "error", message: "Key refused.", retryFn: null, fix: "key" }, at);
    expect(button("Retry")).toBeUndefined();
    click(button("Open Preferences"));
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("an empty account links to where credit is added, in the browser", () => {
    show({ kind: "error", message: "No credit.", retryFn: null, fix: "credit" }, at);
    const link = host.querySelector("a");
    expect(link?.textContent).toBe("Add credit");
    expect(link?.getAttribute("href")).toBe(ANTHROPIC_BILLING_URL);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noreferrer");
    expect(host.querySelectorAll("button").length).toBe(0);
  });

  it("a setting to change shows the message alone: it names the fix", () => {
    show({ kind: "error", message: "Unset X.", retryFn: null, fix: "config" }, at);
    expect(host.querySelectorAll("button, a").length).toBe(0);
  });

  it("no provider offers Set up AI, which opens the sidebar and closes the overlay", () => {
    show(errorPhase(new NoProviderError()), at);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      NO_PROVIDER_MESSAGE,
    );
    click(button("Set up AI"));
    expect(useAIStore.getState().open).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("useInlineTransform", () => {
  let host: HTMLDivElement;
  let root: Root;
  /** The editor: its text, its selection, and what the hook did to it. */
  let doc: string;
  let range: { from: number; to: number } | null;
  let settled: string[];
  let api: ReturnType<typeof useInlineTransform>;

  function select(): InlineSelection | null {
    if (!range || range.from === range.to) return null;
    return {
      ...range,
      text: doc.slice(range.from, range.to),
      replace: (from, to, text) => {
        doc = doc.slice(0, from) + text + doc.slice(to);
      },
      settled: () => settled.push(doc),
    };
  }
  function Probe() {
    api = useInlineTransform(select);
    return api.overlay;
  }
  const run = (retryCount?: number) =>
    act(() => api.runTransformRef.current("rewrite", "Rewriting", retryCount));
  const alert = () => host.querySelector('[role="alert"]');

  beforeEach(() => {
    vi.mocked(runInlineTransform).mockClear();
    doc = "one two three";
    range = { from: 4, to: 7 };
    settled = [];
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(createElement(Probe)));
    act(() => api.setAnchor({ top: 120, left: 40 }));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("replaces the selection with the output as it grows, then closes the overlay", async () => {
    const seen: string[] = [];
    model.run = async ({ onDelta }) => {
      onDelta("2");
      seen.push(doc);
      onDelta(" (dos)");
      seen.push(doc);
    };
    await run();
    expect(runInlineTransform).toHaveBeenCalledWith(
      expect.objectContaining({ text: "two", actionId: "rewrite" }),
    );
    // Each delta replaces the output so far, not the three characters selected.
    expect(seen).toEqual(["one 2 three", "one 2 (dos) three"]);
    expect(doc).toBe("one 2 (dos) three");
    expect(settled).toEqual(["one 2 (dos) three"]);
    expect(host.innerHTML).toBe("");
    expect(api.runningRef.current).toBe(false);
    expect(api.abortRef.current).toBeNull();
  });

  it("puts the original back over whatever had streamed when the model fails", async () => {
    model.run = async ({ onDelta }) => {
      onDelta("a much longer rewrite");
      throw new Error("boom");
    };
    await run();
    expect(doc).toBe("one two three");
    expect(settled).toEqual(["one two three"]);
    expect(alert()).not.toBeNull();
    expect(api.runningRef.current).toBe(false);
  });

  it("puts the original back once when the model fails before any output", async () => {
    model.run = async () => {
      throw new Error("boom");
    };
    await run();
    expect(doc).toBe("one two three");
  });

  it("a cancel restores the text and closes the overlay without an error", async () => {
    model.run = ({ onDelta, signal }) =>
      new Promise((_resolve, reject) => {
        onDelta("partial");
        signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    let done: Promise<void> | undefined;
    act(() => {
      done = api.runTransformRef.current("rewrite", "Rewriting");
    });
    expect(doc).toBe("one partial three");
    expect(api.runningRef.current).toBe(true);
    // A second run while one is writing is ignored.
    await run();
    expect(runInlineTransform).toHaveBeenCalledTimes(1);

    await act(async () => {
      api.abortRef.current?.abort();
      await done;
    });
    expect(doc).toBe("one two three");
    expect(host.innerHTML).toBe("");
  });

  it("does not run without a selection, or over a blank one", async () => {
    range = null;
    await run();
    range = { from: 3, to: 4 };
    await run();
    expect(runInlineTransform).not.toHaveBeenCalled();
    expect(doc).toBe("one two three");
  });

  it("offers one Retry, and a failed retry offers none", async () => {
    model.run = async () => {
      throw new Error("boom");
    };
    const retry = () =>
      [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Retry"),
      );
    await run();
    expect(retry()).toBeDefined();
    await run(1);
    expect(alert()).not.toBeNull();
    expect(retry()).toBeUndefined();
  });
});
