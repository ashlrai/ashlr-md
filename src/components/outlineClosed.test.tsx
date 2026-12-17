/**
 * Whole-document scans that used to run on every keystroke with nobody
 * looking: the Outline slugging every heading while its panel was closed,
 * and the first-run agent-doc banner analysing the document after the
 * first run, when it can never show.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));
const spies = vi.hoisted(() => ({
  parseHeadings: undefined as unknown as ReturnType<typeof vi.fn>,
  detectDocKind: undefined as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock("../lib/outline", async (actual) => {
  const real = await actual<typeof import("../lib/outline")>();
  spies.parseHeadings = vi.fn(real.parseHeadings);
  return { ...real, parseHeadings: spies.parseHeadings };
});
vi.mock("../lib/agent-detect", async (actual) => {
  const real = await actual<typeof import("../lib/agent-detect")>();
  spies.detectDocKind = vi.fn(real.detectDocKind);
  return { ...real, detectDocKind: spies.detectDocKind };
});

import { DOC_TYPE_TYPING_DELAY_MS } from "../lib/docTypeSync";
import { useActivationStore } from "../store/activationStore";
import { useActivityStore } from "../store/activityStore";
import { useDocumentStore } from "../store/documentStore";
import { useUiStore } from "../store/uiStore";
import { ActivationBanner } from "./ActivationBanner";
import { Outline } from "./Outline";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN = "# Plan\n\n- [ ] one\n- [ ] two\n- [ ] three\n";
let host: HTMLDivElement;
let root: Root;
const activationAtStart = useActivationStore.getState();

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useUiStore.setState({ outlineOpen: false });
  useActivityStore.setState({ watchedDir: null });
  useDocumentStore.setState({
    path: "/notes/a.md",
    content: "# First\n## Second\n",
    viewMode: "source",
    tabs: [],
    activeId: null,
  });
  spies.parseHeadings.mockClear();
  spies.detectDocKind.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useActivationStore.setState(activationAtStart, true);
});

const entries = () =>
  [...host.querySelectorAll(".outline-item__text")].map((el) => el.textContent);
const type = (content: string) =>
  act(() => useDocumentStore.setState({ content, isDirty: true }));

describe("closed outline", () => {
  it("does not parse headings while the document is edited", () => {
    act(() => root.render(<Outline />));
    const atMount = spies.parseHeadings.mock.calls.length;
    for (const n of [1, 2, 3]) type(`# First\n## Second ${n}\n`);
    expect(spies.parseHeadings.mock.calls.length).toBe(atMount);
  });

  it("reads the current headings when opened, and keeps them closing", () => {
    act(() => root.render(<Outline />));
    type("# Edited\n## While closed\n");
    act(() => useUiStore.setState({ outlineOpen: true }));
    expect(entries()).toEqual(["Edited", "While closed"]);
    type("# Edited\n## While open\n");
    expect(entries()).toEqual(["Edited", "While open"]);
    // Closed, the slide-out still shows what was there, and edits from here
    // on are not parsed.
    act(() => useUiStore.setState({ outlineOpen: false }));
    const closed = spies.parseHeadings.mock.calls.length;
    type("# Edited\n## After closing\n");
    expect(entries()).toEqual(["Edited", "While open"]);
    expect(spies.parseHeadings.mock.calls.length).toBe(closed);
    act(() => useUiStore.setState({ outlineOpen: true }));
    expect(entries()).toEqual(["Edited", "After closing"]);
  });
});

describe("agent-doc banner", () => {
  it("does not analyse the document once the user is activated", async () => {
    useActivationStore.setState({ activatedAt: Date.now() });
    useDocumentStore.setState({ content: PLAN });
    act(() => root.render(<ActivationBanner />));
    type(`${PLAN}- [ ] four\n`);
    await act(async () => {
      await new Promise((done) => setTimeout(done, DOC_TYPE_TYPING_DELAY_MS + 50));
    });
    expect(spies.detectDocKind).not.toHaveBeenCalled();
    expect(host.textContent).toBe("");
  });

  it("still offers to watch the folder of a first-time user's agent plan", () => {
    useActivationStore.setState({ activatedAt: null, agentPromptDismissed: false });
    useDocumentStore.setState({ content: PLAN });
    act(() => root.render(<ActivationBanner />));
    expect(host.textContent).toContain("Ashlr spotted an agent plan");
    expect(spies.detectDocKind).toHaveBeenCalled();
  });
});
