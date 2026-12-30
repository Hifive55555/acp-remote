import type { HarnessMarkerStyle } from "../lib/appearance";
import { harnessTone } from "../lib/format";

type Props = { kind: string; name: string; style: HarnessMarkerStyle };

const ICONS: Record<string, string> = {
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

function normalizedKind(kind: string) {
  const value = String(kind || "").toLowerCase();
  if (value.startsWith("smartrouter")) return "smartrouter";
  return value;
}

function shortName(name: string, kind: string) {
  const value = String(name || kind || "?").trim();
  return value.slice(0, 1).toUpperCase();
}

export function HarnessMarker({ kind, name, style }: Props) {
  const normalized = normalizedKind(kind);
  const file = ICONS[normalized];
  if (style === "icon" && file) {
    return (
      <span className="chat-harness-icon" role="img" aria-label={name} data-tooltip={name}>
        <img src={new URL(`../assets/harness/${file}`, import.meta.url).href} alt="" />
      </span>
    );
  }
  if (style === "icon") {
    return (
      <span className="chat-harness-icon chat-harness-fallback" role="img" aria-label={name} data-tooltip={name}>
        {shortName(name, normalized)}
      </span>
    );
  }
  return <span className={`chat-harness-bar ${harnessTone(kind)}`} role="img" aria-label={name} data-tooltip={name} />;
}
