/**
 * The export-template section of Preferences is how a user picks the look of
 * an HTML/DOCX export: a listbox of built-ins and their own templates, a CSS
 * editor for user templates, and the per-profile availability switches the
 * export dialog later honors. The store actions are tested in
 * settingsStore.test.ts; here the contract is the component's wiring — which
 * item is selectable, which actions a built-in offers, what the editor saves
 * and refuses, and what the profile switches do.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ALL_PROFILE_IDS,
  BUILTIN_TEMPLATES,
  EXPORT_PROFILES,
  NO_TEMPLATE_ID,
} from "../../../lib/exportTemplates";
import { useSettingsStore } from "../../../store/settingsStore";
import { ExportTemplateSection } from "./ExportTemplateSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

/** The option row in the listbox (or the standalone "none" row) for `name`. */
function option(name: string): HTMLElement {
  const row = [...host.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
    el.textContent?.includes(name),
  );
  expect(row, `option "${name}"`).toBeDefined();
  return row!;
}

/** A button on `row`, located by its accessible name. */
function rowButton(row: Element, label: string): HTMLButtonElement | null {
  return (
    [...row.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.getAttribute("aria-label") === label || b.title === label,
    ) ?? null
  );
}

/** The button the section itself offers, found by visible text or label. */
function action(label: string): HTMLButtonElement {
  const btn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );
  expect(btn, `button "${label}"`).toBeDefined();
  return btn!;
}

function editor() {
  return {
    name: host.querySelector<HTMLInputElement>("input[aria-label='Template name']"),
    css: host.querySelector<HTMLTextAreaElement>("textarea[aria-label='Template CSS']"),
    alert: () => host.querySelector('[role="alert"]'),
  };
}

/** Set a controlled input/textarea's value the way React expects it. */
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  useSettingsStore.setState({
    userTemplates: [],
    activeTemplateId: NO_TEMPLATE_ID,
    disabledProfileIds: [],
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render() {
  await act(async () => root.render(createElement(ExportTemplateSection)));
}

describe("Preferences: export templates", () => {
  it("offers base styles plus every built-in, and marks the active one", async () => {
    await render();
    const listbox = host.querySelector('[role="listbox"]')!;
    // Every option — including "no template" — belongs to the listbox, or
    // assistive tech announces a stray option that does not.
    for (const opt of host.querySelectorAll('[role="option"]')) {
      expect(listbox.contains(opt)).toBe(true);
    }
    expect(option("Default (no template)").getAttribute("aria-selected")).toBe("true");
    for (const t of BUILTIN_TEMPLATES) {
      const row = option(t.name);
      expect(row.textContent).toContain("built-in");
      expect(row.getAttribute("aria-selected")).toBe("false");
    }
  });

  it("choosing a template makes it the active export template", async () => {
    await render();
    await act(async () =>
      rowButton(option("GitHub Readme"), 'Use "GitHub Readme" template')!.click(),
    );
    expect(useSettingsStore.getState().activeTemplateId).toBe("builtin-github");
    expect(option("GitHub Readme").getAttribute("aria-selected")).toBe("true");

    await act(async () =>
      rowButton(
        option("Default (no template)"),
        "No template: use base styles",
      )!.click(),
    );
    expect(useSettingsStore.getState().activeTemplateId).toBe(NO_TEMPLATE_ID);
  });

  it("lets a built-in be duplicated but not edited or deleted", async () => {
    await render();
    const row = option("Notion-style");
    expect(rowButton(row, "Duplicate Notion-style")).not.toBeNull();
    expect(rowButton(row, "Edit Notion-style")).toBeNull();
    expect(rowButton(row, "Delete Notion-style")).toBeNull();
  });

  it("duplicating a built-in copies it into a user template opened in the editor", async () => {
    await render();
    await act(async () =>
      rowButton(option("GitHub Readme"), "Duplicate GitHub Readme")!.click(),
    );

    const { userTemplates } = useSettingsStore.getState();
    expect(userTemplates).toHaveLength(1);
    expect(userTemplates[0].name).toBe("GitHub Readme (copy)");
    expect(userTemplates[0].css).toBe(BUILTIN_TEMPLATES[0].css);
    expect(userTemplates[0].builtin).toBe(false);
    // The copy opens in the CSS editor for immediate renaming/editing.
    expect(editor().name?.value).toBe("GitHub Readme (copy)");
  });

  it("New template opens the editor; saving stores it and returns to the list", async () => {
    await render();
    await act(async () => action("New template").click());

    const fields = editor();
    expect(fields.name?.value).toBe("My Template");
    await act(async () => {
      type(fields.name!, "Release Notes");
      type(fields.css!, ".reading-surface { max-width: 40em; }");
    });
    await act(async () => action("Save").click());

    const { userTemplates } = useSettingsStore.getState();
    expect(userTemplates).toHaveLength(1);
    expect(userTemplates[0].name).toBe("Release Notes");
    expect(userTemplates[0].css).toBe(".reading-surface { max-width: 40em; }");
    // Back on the list, the new template can be picked like any other.
    expect(editor().name).toBeNull();
    expect(option("Release Notes")).toBeDefined();
  });

  it("refuses an empty name and CSS that would break the export", async () => {
    await render();
    await act(async () => action("New template").click());
    const fields = editor();

    await act(async () => type(fields.name!, "   "));
    await act(async () => action("Save").click());
    expect(fields.alert()?.textContent).toBe(
      "Could not save template: template name cannot be empty. Enter a name above, then click Save again.",
    );
    expect(useSettingsStore.getState().userTemplates[0].name).toBe("My Template");

    await act(async () => {
      type(fields.name!, "Mine");
      type(fields.css!, "body{}</style><script>alert(1)</script>");
    });
    await act(async () => action("Save").click());
    expect(fields.alert()?.textContent).toContain("Could not save template:");
    expect(fields.alert()?.textContent).toContain("must not contain");
    expect(fields.alert()?.textContent).toContain("click Save again");

    // The unsaved template keeps its starter content until a valid save.
    expect(useSettingsStore.getState().userTemplates[0].name).toBe("My Template");
  });

  it("previews edited CSS in the sandboxed frame a beat after typing", async () => {
    await render();
    await act(async () => action("New template").click());
    const fields = editor();
    const frame = host.querySelector<HTMLIFrameElement>(
      "iframe.export-tpl-preview-frame",
    )!;
    await act(async () => {
      type(fields.css!, "h1 { color: rebeccapurple; }");
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
    const doc = frame.contentDocument;
    expect(doc?.querySelector("style")?.textContent).toContain(
      "h1 { color: rebeccapurple; }",
    );
    expect(doc?.body.textContent).toContain("Document Title");
  });

  it("Cancel in the editor keeps the template as it was", async () => {
    await render();
    await act(async () => action("New template").click());
    await act(async () => {
      const fields = editor();
      type(fields.name!, "Renamed");
      type(fields.css!, "p{color:red}");
    });
    await act(async () => action("Cancel").click());

    const { userTemplates } = useSettingsStore.getState();
    expect(userTemplates[0].name).toBe("My Template");
    expect(editor().name).toBeNull();
  });

  it("deleting the active user template falls back to base styles", async () => {
    useSettingsStore.getState().addUserTemplate({ name: "Mine", css: "p{}" });
    const id = useSettingsStore.getState().userTemplates[0].id;
    useSettingsStore.setState({ activeTemplateId: id });
    await render();

    await act(async () => rowButton(option("Mine"), "Delete Mine")!.click());
    expect(useSettingsStore.getState().userTemplates).toHaveLength(0);
    expect(useSettingsStore.getState().activeTemplateId).toBe(NO_TEMPLATE_ID);
    expect(option("Default (no template)").getAttribute("aria-selected")).toBe("true");
  });

  it("editing a user template saves name and CSS through the same row", async () => {
    useSettingsStore.getState().addUserTemplate({ name: "Mine", css: "p{}" });
    await render();
    await act(async () => rowButton(option("Mine"), "Edit Mine")!.click());

    await act(async () => {
      const fields = editor();
      type(fields.name!, "Mine v2");
      type(fields.css!, "h1{font-size:2em}");
    });
    await act(async () => action("Save").click());

    const [t] = useSettingsStore.getState().userTemplates;
    expect(t.name).toBe("Mine v2");
    expect(t.css).toBe("h1{font-size:2em}");
  });

  it("offers every export profile as a switch that starts on", async () => {
    await render();
    const switches = [...host.querySelectorAll<HTMLElement>('[role="switch"]')];
    expect(switches).toHaveLength(ALL_PROFILE_IDS.length);
    for (const sw of switches) {
      expect(sw.getAttribute("aria-checked")).toBe("true");
    }
    for (const p of EXPORT_PROFILES) {
      expect(host.textContent).toContain(p.name);
    }
  });

  it("turning a profile off takes it out of the export dialog's set", async () => {
    await render();
    const slack = host.querySelector<HTMLElement>(
      '[aria-label="Disable Slack export profile"]',
    )!;
    await act(async () => slack.click());
    expect(useSettingsStore.getState().disabledProfileIds).toEqual(["slack-html"]);
    expect(slack.getAttribute("aria-checked")).toBe("false");

    const again = host.querySelector<HTMLElement>(
      '[aria-label="Enable Slack export profile"]',
    )!;
    await act(async () => again.click());
    expect(useSettingsStore.getState().disabledProfileIds).toEqual([]);
  });
});
