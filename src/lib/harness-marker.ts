import type { ConversationMarker } from "./types.ts";

export const HARNESS_MARKER_ICON_FILES: Record<string, string> = {
  antigravity: "antigravity.svg",
  auggie: "auggie.svg",
  claude: "claude.svg",
  cline: "cline.svg",
  codex: "codex.png",
  copilot: "copilot.svg",
  cursor: "cursor.svg",
  dsh: "dsh.ico",
  "factory-droid": "factory-droid.svg",
  gemini: "gemini.png",
  goose: "goose.ico",
  kimi: "kimi.png",
  kiro: "kiro.svg",
  "mistral-vibe": "mistral-vibe.png",
  opencode: "opencode.png",
  qwen: "qwen.png",
};

export const HARNESS_MARKER_BADGE_FILES: Record<string, string> = {
  smartrouter: "smartrouter.svg",
};

export function normalizedHarnessKind(kind: string): string {
  const value = String(kind || "").toLowerCase();
  if (value.startsWith("smartrouter")) return "smartrouter";
  return value;
}

/**
 * Resolve the base icon and optional plugin badge for one conversation.
 * A plugin marker may override the base icon while keeping the harness badge.
 */
export function resolveHarnessMarker(
  kind: string,
  marker?: ConversationMarker | null,
): { kind: string; iconFile: string; badgeFile: string } {
  const normalized = normalizedHarnessKind(kind);
  const markerIcon =
    marker && typeof marker.icon === "string" ? marker.icon.trim().toLowerCase() : "";
  const markerBadge =
    marker && typeof marker.badge === "string" ? marker.badge.trim().toLowerCase() : "";
  const resolvedKind = HARNESS_MARKER_ICON_FILES[markerIcon] ? markerIcon : normalized;
  return {
    kind: resolvedKind,
    iconFile: HARNESS_MARKER_ICON_FILES[resolvedKind] || "",
    badgeFile: HARNESS_MARKER_BADGE_FILES[markerBadge] || "",
  };
}
