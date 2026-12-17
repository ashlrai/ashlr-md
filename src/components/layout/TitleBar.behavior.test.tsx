/**
 * The title bar over every window: the document's name and unsaved marker,
 * the Read/Edit/Source switch, and the row of actions (export, AI, settings,
 * theme, open). Exercised by what a person sees and clicks; the checks land
 * on the stores those controls drive.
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

const { pickAndOpen } = vi.hoisted(() => ({ pickAndOpen: vi.fn() }));
vi.mock("../../lib/openFile", () => ({ pickAndOpen }));

import { useAIStore } from "../../store/aiStore";
import { useDocumentStore } from "../../store/documentStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { TitleBar } from "./TitleBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const documentAtStart = useDocumentStore.getState();
const uiAtStart = useUiStore.getState();
const aiAtStart = useAIStore.getState().open;
const themeAtStart = useSettingsStore.getState().theme;

beforeEach(() => {
  pickAndOpen.mockClear();
  useDocumentStore.setState({
    path: null,
    fileName: "",
    isDirty: false,
    viewMode: "read",
  });
  useUiStore.setState({ exportOpen: false, settingsOpen: false });
  useAIStore.setState({ open: false });
  useSettingsStore.setState({ theme: "paper" });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDocumentStore.setState(documentAtStart, true);
  useUiStore.setState(uiAtStart, true);
  useAIStore.setState({ open: aiAtStart });
  useSettingsStore.setState({ theme: themeAtStart });
});

async function render() {
  await act(async () => root.render(createElement(TitleBar)));
}

function action(label: string): HTMLButtonElement {
  const el = host.querySelector<HTMLButtonElement>(
    `.titlebar-actions button[aria-label="${label}"], .titlebar-actions button[title^="${label}"]`,
  );
  expect(el, `action "${label}"`).not.toBeNull();
  return el!;
}

const modeButtons = () =>
  [...host.querySelectorAll<HTMLButtonElement>(".mode-btn")].map((b) => b.textContent);

describe("TitleBar title", () => {
  it("names the app when no document is open", async () => {
    await render();
    expect(host.querySelector(".titlebar-title")?.textContent).toBe("Ashlr MD");
    // Nothing to view or export yet: no mode switch, no export button.
    expect(modeButtons()).toEqual([]);
    expect(host.querySelector('.titlebar-actions button[title^="Export"]')).toBeNull();
  });

  it("names the open file and marks unsaved changes", async () => {
    useDocumentStore.setState({ path: "/notes/plan.md", fileName: "plan.md" });
    await render();
    expect(host.querySelector(".titlebar-title")?.textContent).toBe("plan.md");
    expect(host.querySelector('[aria-label="Unsaved changes"]')).toBeNull();

    await act(async () => {
      useDocumentStore.setState({ isDirty: true });
    });
    const dot = host.querySelector('[aria-label="Unsaved changes"]');
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute("title")).toBe("Unsaved changes");
  });
});

describe("TitleBar view modes", () => {
  it("offers Read, Edit and Source for an open document", async () => {
    useDocumentStore.setState({ path: "/a.md", fileName: "a.md" });
    await render();
    expect(modeButtons()).toEqual(["Read", "Edit", "Source"]);
    expect(host.querySelector(".mode-btn.active")?.textContent).toBe("Read");
  });

  it("switches the document's view mode and marks the choice", async () => {
    useDocumentStore.setState({ path: "/a.md", fileName: "a.md" });
    await render();

    const source = [...host.querySelectorAll<HTMLButtonElement>(".mode-btn")].find(
      (b) => b.textContent === "Source",
    )!;
    await act(async () => source.click());
    expect(useDocumentStore.getState().viewMode).toBe("source");
    expect(host.querySelector(".mode-btn.active")?.textContent).toBe("Source");
  });
});

describe("TitleBar actions", () => {
  it("opens the export dialog for an open document", async () => {
    useDocumentStore.setState({ path: "/a.md", fileName: "a.md" });
    await render();
    await act(async () => action("Export document").click());
    expect(useUiStore.getState().exportOpen).toBe(true);
  });

  it("toggles the AI sidebar and says whether it is on", async () => {
    await render();
    const ai = action("Toggle AI assistant");
    expect(ai.getAttribute("aria-pressed")).toBe("false");

    await act(async () => ai.click());
    expect(useAIStore.getState().open).toBe(true);
    expect(ai.getAttribute("aria-pressed")).toBe("true");
    expect(ai.className).toContain("active");
  });

  it("opens preferences", async () => {
    await render();
    await act(async () => action("Open preferences").click());
    expect(useUiStore.getState().settingsOpen).toBe(true);
  });

  it("names the current theme and cycles to the next", async () => {
    await render();
    const theme = action("Switch theme (current: Paper)");
    await act(async () => theme.click());
    expect(useSettingsStore.getState().theme).toBe("sepia");
    expect(
      host.querySelector('button[aria-label="Switch theme (current: Sepia)"]'),
    ).not.toBeNull();
  });

  it("opens a file", async () => {
    await render();
    await act(async () => action("Open a Markdown file").click());
    expect(pickAndOpen).toHaveBeenCalledTimes(1);
  });
});
