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
    <div className="setting-row">
      <div className="setting-row-copy">
        <div className="setting-row-label">{t("Thinking indicator light")}</div>
        <div className="setting-row-hint">
          {t("Choose the light ring shown around the message box while the model is thinking.")}
        </div>
      </div>
      <div className="setting-row-control">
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
      </div>
    </div>
  );
}
