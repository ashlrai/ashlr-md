import { BUILTIN_RULES } from "../../../lib/mdlint";
import { useSettingsStore } from "../../../store/settingsStore";

export function LinterRulesSection() {
  const linterConfig = useSettingsStore((s) => s.linterConfig);
  const toggleLinterRule = useSettingsStore((s) => s.toggleLinterRule);

  return (
    <div className="linter-rules-section">
      <p className="settings-description">
        All rules start enabled. These choices are saved for future lint suggestions.
      </p>
      {BUILTIN_RULES.map((rule) => {
        const enabled = !linterConfig.disabledRules.includes(rule.id);
        return (
          <div
            key={rule.id}
            className={enabled ? "linter-rule" : "linter-rule linter-rule--disabled"}
          >
            <label className="linter-rule__label">
              <input
                type="checkbox"
                className="linter-rule__checkbox"
                checked={enabled}
                onChange={() => toggleLinterRule(rule.id)}
                aria-label={`${enabled ? "Disable" : "Enable"} rule: ${rule.label}`}
              />
              <span className="linter-rule__name">{rule.label}</span>
              <span
                className={`linter-rule__severity linter-rule__severity--${rule.severity}`}
              >
                {rule.severity[0].toUpperCase() + rule.severity.slice(1)}
              </span>
            </label>
            <p className="linter-rule__description">{rule.description}</p>
          </div>
        );
      })}
    </div>
  );
}
