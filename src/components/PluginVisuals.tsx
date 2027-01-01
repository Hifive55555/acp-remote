import { intlLocaleFor, t } from "../lib/i18n";
import type { PluginDonutItem, PluginGaugeItem, PluginVisualTone } from "../lib/types";

const TONE_COLORS: Record<PluginVisualTone, string> = {
  neutral: "var(--muted-foreground)",
  ok: "var(--ok)",
  warn: "var(--warn)",
  danger: "var(--destructive)",
  info: "var(--info)",
  violet: "var(--violet)",
};

const DONUT_PALETTE = [
  "var(--info)",
  "var(--violet)",
  "var(--warn)",
  "var(--ok)",
  "var(--destructive)",
  "var(--muted-foreground)",
];

function toneColor(tone: unknown, fallbackIndex = 0): string {
  if (typeof tone === "string" && Object.prototype.hasOwnProperty.call(TONE_COLORS, tone)) {
    return TONE_COLORS[tone as PluginVisualTone];
  }
  return DONUT_PALETTE[fallbackIndex % DONUT_PALETTE.length];
}

/** Clamp a plugin-provided ratio into 0..1; invalid values become null. */
export function clampRatio(ratio: unknown): number | null {
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return null;
  return Math.max(0, Math.min(1, ratio));
}

export function formatRatioPercent(ratio: unknown): string {
  const value = clampRatio(ratio);
  if (value == null) return "—";
  const percentage = value * 100;
  if (percentage > 0 && percentage < 0.1) return "<0.1%";
  if (percentage < 100 && percentage > 99.9) return ">99.9%";
  return `${Number(percentage.toFixed(1))}%`;
}

/** Ring gauge for a single ratio, with the percentage in the middle. */
export function PluginGaugeCard({
  item,
  compact = false,
}: {
  item: PluginGaugeItem;
  compact?: boolean;
}) {
  const ratio = clampRatio(item.ratio);
  const color = toneColor(item.tone);
  return (
    <div className={`plugin-gauge${compact ? " compact" : ""}`}>
      <div className="plugin-gauge-ring" style={{ color }}>
        <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
          <circle className="plugin-gauge-track" cx="32" cy="32" r="27" pathLength="100" />
          {ratio != null && ratio > 0 ? (
            <circle
              className="plugin-gauge-fill"
              cx="32"
              cy="32"
              r="27"
              pathLength="100"
              strokeDasharray={`${ratio * 100} 100`}
              transform="rotate(-90 32 32)"
            />
          ) : null}
        </svg>
        <span className="plugin-gauge-value">{formatRatioPercent(ratio)}</span>
      </div>
      <div className="plugin-gauge-main">
        <div className="plugin-gauge-label">{item.label}</div>
        {item.caption ? <div className="plugin-gauge-caption">{item.caption}</div> : null}
      </div>
    </div>
  );
}

/** Donut composition chart with a legend showing each slice's share and value. */
export function PluginDonutChart({
  items,
  center,
}: {
  items: PluginDonutItem[];
  center?: { value: string; label?: string };
}) {
  const rows = (Array.isArray(items) ? items : [])
    .map((item, index) => ({
      label: typeof item?.label === "string" && item.label ? item.label : "—",
      value:
        typeof item?.value === "number" && Number.isFinite(item.value)
          ? Math.max(0, item.value)
          : 0,
      display: item?.display,
      color: toneColor(item?.tone, index),
    }))
    .filter((row) => row.value > 0);
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  if (!rows.length || !(total > 0)) {
    return <div className="field-hint">{t("No share data yet")}</div>;
  }

  let offset = 0;
  const arcs = rows.map((row, index) => {
    const size = (row.value / total) * 100;
    const gap = size < 100 ? Math.min(0.6, size * 0.15, (100 - size) * 0.15) : 0;
    const arc = (
      <circle
        className="plugin-donut-arc"
        key={`${row.label}-${row.value}-${index}`}
        cx="60"
        cy="60"
        r="51"
        pathLength="100"
        stroke={row.color}
        strokeDasharray={`${size - gap} 100`}
        strokeDashoffset={-offset - gap / 2}
      />
    );
    offset += size;
    return arc;
  });
  const top = rows.reduce((best, row) => (row.value > best.value ? row : best), rows[0]);
  const centerValue = center?.value || formatRatioPercent(top.value / total);
  const centerLabel = center?.label || t("Largest share");

  return (
    <div className="plugin-donut">
      <div className="plugin-donut-chart">
        <svg
          viewBox="0 0 120 120"
          fill="none"
          role="img"
          aria-label={`${centerLabel} ${centerValue}`}
        >
          <circle className="plugin-donut-track" cx="60" cy="60" r="51" pathLength="100" />
          {arcs}
        </svg>
        <div className="plugin-donut-center">
          <b>{centerValue}</b>
          <span>{centerLabel}</span>
        </div>
      </div>
      <div className="plugin-donut-legend">
        {rows.map((row, index) => (
          <div className="plugin-donut-legend-row" key={`${row.label}-${index}`}>
            <span
              className="plugin-donut-swatch"
              style={{ background: row.color }}
              aria-hidden="true"
            />
            <span className="plugin-donut-legend-label" data-tooltip={row.label}>
              {row.label}
            </span>
            <span className="plugin-donut-legend-share">{formatRatioPercent(row.value / total)}</span>
            <span className="plugin-donut-legend-value">
              {row.display ?? row.value.toLocaleString(intlLocaleFor())}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
