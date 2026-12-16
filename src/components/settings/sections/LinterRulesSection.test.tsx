import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { BUILTIN_RULES } from "../../../lib/mdlint";
import { useSettingsStore } from "../../../store/settingsStore";
import { LinterRulesSection } from "./LinterRulesSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("lists every rule once and preserves saved choices when toggling a rule", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const saved = useSettingsStore.getState().linterConfig;
  const [first, second] = BUILTIN_RULES;
  useSettingsStore.getState().setLinterConfig({ disabledRules: [second.id] });
  try {
    act(() => root.render(<LinterRulesSection />));
    const boxes = Array.from(host.querySelectorAll("input"));
    expect(boxes.map((box) => box.getAttribute("aria-label"))).toEqual(
      BUILTIN_RULES.map(
        (rule) => `${rule === second ? "Enable" : "Disable"} rule: ${rule.label}`,
      ),
    );
    expect(boxes[1].checked).toBe(false);
    act(() => boxes[0].click());
    expect(boxes[0].checked).toBe(false);
    expect(useSettingsStore.getState().linterConfig.disabledRules).toEqual([
      second.id,
      first.id,
    ]);
    expect(host.textContent).not.toMatch(/toast rules|inline editor squiggles/i);
  } finally {
    act(() => root.unmount());
    useSettingsStore.getState().setLinterConfig(saved);
  }
});
