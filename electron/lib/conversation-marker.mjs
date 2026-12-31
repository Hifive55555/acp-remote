// Core-side validation for plugin-provided sidebar conversation markers.
// Plugins can only select bundled marker keys; arbitrary paths/URLs are
// dropped so a conversation snapshot never carries untrusted image sources.
export const CONVERSATION_MARKER_ICON_KINDS = Object.freeze([
  "antigravity",
  "auggie",
  "claude",
  "cline",
  "codex",
  "copilot",
  "cursor",
  "dsh",
  "factory-droid",
  "gemini",
  "goose",
  "kimi",
  "kiro",
  "mistral-vibe",
  "opencode",
  "qwen",
]);

export const CONVERSATION_MARKER_BADGE_KINDS = Object.freeze(["smartrouter"]);

const ICONS = new Set(CONVERSATION_MARKER_ICON_KINDS);
const BADGES = new Set(CONVERSATION_MARKER_BADGE_KINDS);

/** Normalize a plugin-provided marker to the known icon/badge keys. */
export function normalizeConversationMarker(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const icon = typeof value.icon === "string" ? value.icon.trim().toLowerCase() : "";
  const badge = typeof value.badge === "string" ? value.badge.trim().toLowerCase() : "";
  const marker = {};
  if (ICONS.has(icon)) marker.icon = icon;
  if (BADGES.has(badge)) marker.badge = badge;
  return Object.keys(marker).length ? marker : null;
}
