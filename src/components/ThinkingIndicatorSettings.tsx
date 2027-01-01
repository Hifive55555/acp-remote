import { t } from "../lib/i18n";
import {
  normalizeThinkingIndicator,
  type ThinkingIndicatorStyle,
} from "../lib/thinking-indicator";
import { Dropdown } from "./Dropdown";

export function ThinkingIndicatorSettings({
  value,
  onChange,
}: {
  value: ThinkingIndicatorStyle;
  onChange: (value: ThinkingIndicatorStyle) => void;
}) {
  return (
    <div className="field">
      <div className="field-label">{t("Thinking indicator light")}</div>
      <Dropdown
        className="select"
        value={value}
        onChange={(next) => onChange(normalizeThinkingIndicator(next))}
        ariaLabel={t("Thinking indicator light")}
        options={[
          { value: "comet", label: t("Slim comet trail") },
          { value: "glow", label: t("Soft glow trail") },
        ]}
      />
      <div className="field-hint">
        {t("Choose the light ring shown around the message box while the model is thinking.")}
      </div>
    </div>
  );
}
