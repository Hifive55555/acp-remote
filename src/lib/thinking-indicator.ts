export const THINKING_INDICATOR_STORAGE_KEY = "acp-remote-thinking-indicator";

export type ThinkingIndicatorStyle = "comet" | "glow";

export const DEFAULT_THINKING_INDICATOR: ThinkingIndicatorStyle = "comet";

export function normalizeThinkingIndicator(value: unknown): ThinkingIndicatorStyle {
  return value === "glow" ? "glow" : DEFAULT_THINKING_INDICATOR;
}
