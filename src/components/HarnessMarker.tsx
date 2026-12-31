import type { ConversationMarker } from "../lib/types";
import type { HarnessMarkerStyle } from "../lib/appearance";
import { harnessTone } from "../lib/format";
import { resolveHarnessMarker } from "../lib/harness-marker";
import "./HarnessMarker.css";

type Props = {
  kind: string;
  name: string;
  style: HarnessMarkerStyle;
  marker?: ConversationMarker | null;
};

function assetUrl(file: string) {
  return new URL(`../assets/harness/${file}`, import.meta.url).href;
}

function shortName(name: string, kind: string) {
  const value = String(name || kind || "?").trim();
  return value.slice(0, 1).toUpperCase();
}

function MarkerBadge({ file }: { file: string }) {
  if (!file) return null;
  return (
    <span className="chat-harness-badge" aria-hidden="true">
      <img src={assetUrl(file)} alt="" />
    </span>
  );
}

export function HarnessMarker({ kind, name, style, marker }: Props) {
  const resolved = resolveHarnessMarker(kind, marker);
  if (style === "icon" && resolved.iconFile) {
    return (
      <span className="chat-harness-icon" role="img" aria-label={name} data-tooltip={name}>
        <img src={assetUrl(resolved.iconFile)} alt="" />
        <MarkerBadge file={resolved.badgeFile} />
      </span>
    );
  }
  if (style === "icon") {
    return (
      <span className="chat-harness-icon chat-harness-fallback" role="img" aria-label={name} data-tooltip={name}>
        {shortName(name, resolved.kind)}
        <MarkerBadge file={resolved.badgeFile} />
      </span>
    );
  }
  return <span className={`chat-harness-bar ${harnessTone(kind)}`} role="img" aria-label={name} data-tooltip={name} />;
}
