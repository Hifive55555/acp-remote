import {
  AlertTriangle,
  Check,
  Circle,
  ChevronDown,
  ChevronRight,
  Loader2,
  TerminalSquare,
  X,
} from "lucide-react";
import { useState } from "react";
import type { Block, ToolBlock } from "../lib/types";
import { toolStatusLabel } from "../lib/format";
import { MarkdownBlock } from "./MarkdownBlock";

function ToolCard({ block }: { block: ToolBlock }) {
  const [open, setOpen] = useState(false);
  const hasDetails = Boolean(block.summary || block.rawInput);
  const statusIcon =
    block.status === "completed" ? (
      <Check size={12} />
    ) : block.status === "failed" ? (
      <X size={12} />
    ) : block.status === "in_progress" ? (
      <Loader2 size={12} className="spin" />
    ) : (
      <Circle size={9} />
    );
  return (
    <div className="tool-card">
      <div
        className="tool-head"
        onClick={() => hasDetails && setOpen((v) => !v)}
        style={{ cursor: hasDetails ? "pointer" : "default" }}
      >
        <span className="tool-icon">
          <TerminalSquare size={13} />
        </span>
        <span className="tool-title">{block.title}</span>
        <span className={`tool-status ${block.status}`}>
          {block.status === "in_progress" ? <Loader2 size={11} className="spin" /> : statusIcon}
          {toolStatusLabel(block.status)}
        </span>
        {hasDetails ? (
          <span style={{ color: "var(--muted-foreground)", display: "grid", placeItems: "center" }}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
        ) : null}
      </div>
      {open && block.rawInput ? (
        <div className="tool-input">{block.rawInput}</div>
      ) : null}
      {open && block.summary ? <div className="tool-summary">{block.summary}</div> : null}
    </div>
  );
}

function PlanCard({ block }: { block: Extract<Block, { type: "plan" }> }) {
  return (
    <div className="plan-card">
      <div className="plan-title">任务计划</div>
      {block.entries.map((entry, index) => (
        <div className="plan-row" key={index}>
          <span className={`plan-mark ${entry.status}`}>
            {entry.status === "completed" ? (
              <Check size={12} />
            ) : entry.status === "in_progress" ? (
              <Loader2 size={11} className="spin" />
            ) : (
              <Circle size={8} />
            )}
          </span>
          <span>{entry.content}</span>
        </div>
      ))}
    </div>
  );
}

export function BlockView({ block }: { block: Block }) {
  if (block.type === "text") return <MarkdownBlock text={block.text} />;
  if (block.type === "thought") {
    return (
      <details className="thought">
        <summary>
          <ChevronRight size={12} className="thought-chevron" />
          思考过程
        </summary>
        <div className="thought-body">{block.text}</div>
      </details>
    );
  }
  if (block.type === "tool") return <ToolCard block={block} />;
  if (block.type === "plan") return <PlanCard block={block} />;
  return null;
}

export function AlertIcon({ size = 14 }: { size?: number }) {
  return <AlertTriangle size={size} />;
}
