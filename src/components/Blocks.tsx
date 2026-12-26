import {
  AlertTriangle,
  Brain,
  Check,
  Circle,
  ChevronRight,
  ListTodo,
  Loader2,
  TerminalSquare,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Block, ToolBlock } from "../lib/types";
import { MarkdownBlock } from "./MarkdownBlock";

function Disclosure({
  icon,
  title,
  trailing,
  hasBody = true,
  children,
}: {
  icon: ReactNode;
  title: string;
  trailing?: ReactNode;
  hasBody?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const Head = hasBody ? "button" : "div";
  return (
    <div className="disclosure">
      <Head
        // A disclosure with nothing to reveal must not be an interactive button.
        {...(hasBody ? { type: "button" as const } : {})}
        className="disclosure-head"
        onClick={() => hasBody && setOpen((value) => !value)}
        aria-expanded={hasBody ? open : undefined}
        style={{ cursor: hasBody ? "pointer" : "default" }}
      >
        <span className="disclosure-icon">{icon}</span>
        <span className="disclosure-title" title={title}>
          {title}
        </span>
        {trailing ? <span className="disclosure-trailing">{trailing}</span> : null}
        {hasBody ? (
          <ChevronRight size={13} className={`disclosure-chevron ${open ? "open" : ""}`} />
        ) : null}
      </Head>
      {open && hasBody ? <div className="disclosure-body">{children}</div> : null}
    </div>
  );
}

function ToolStatus({ status }: { status: ToolBlock["status"] }) {
  if (status === "completed") {
    return (
      <span className="tool-status completed" title="完成" aria-label="完成">
        <Check size={12} />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="tool-status failed" title="失败" aria-label="失败">
        <X size={12} />
      </span>
    );
  }
  if (status === "in_progress") {
    return (
      <span className="tool-status in_progress" title="执行中" aria-label="执行中">
        <Loader2 size={11} className="spin" />
      </span>
    );
  }
  return (
    <span className="tool-status pending" title="等待中" aria-label="等待中">
      <Circle size={8} />
    </span>
  );
}

function ToolCard({ block }: { block: ToolBlock }) {
  const hasDetails = Boolean(block.summary || block.rawInput);
  return (
    <Disclosure
      icon={<TerminalSquare size={13} />}
      title={block.title}
      trailing={<ToolStatus status={block.status} />}
      hasBody={hasDetails}
    >
      {block.rawInput ? <div className="tool-input">{block.rawInput}</div> : null}
      {block.summary ? <div className="tool-summary">{block.summary}</div> : null}
    </Disclosure>
  );
}

function PlanCard({ block }: { block: Extract<Block, { type: "plan" }> }) {
  const done = block.entries.filter((entry) => entry.status === "completed").length;
  return (
    <Disclosure
      icon={<ListTodo size={13} />}
      title="任务计划"
      trailing={<span className="plan-count">{done}/{block.entries.length}</span>}
    >
      <div className="plan-list">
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
    </Disclosure>
  );
}

export function BlockView({ block }: { block: Block }) {
  if (block.type === "text") return <MarkdownBlock text={block.text} />;
  if (block.type === "thought") {
    return (
      <Disclosure icon={<Brain size={14} />} title="思考过程">
        <div className="thought-body">{block.text}</div>
      </Disclosure>
    );
  }
  if (block.type === "tool") return <ToolCard block={block} />;
  if (block.type === "plan") return <PlanCard block={block} />;
  return null;
}

export function AlertIcon({ size = 14 }: { size?: number }) {
  return <AlertTriangle size={size} />;
}
