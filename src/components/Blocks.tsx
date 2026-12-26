import {
  AlertTriangle,
  Brain,
  Check,
  Layers,
  Circle,
  ChevronRight,
  ListTodo,
  Loader2,
  TerminalSquare,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Block, TextBlock, ToolBlock } from "../lib/types";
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

type ActivityBlock = Exclude<Block, { type: "text" }>;

function activitySummary(blocks: ActivityBlock[]): string {
  const thoughts = blocks.filter((block) => block.type === "thought").length;
  const tools = blocks.filter((block) => block.type === "tool").length;
  const plans = blocks.filter((block) => block.type === "plan").length;
  const parts: string[] = [];
  if (thoughts > 0) parts.push("思考过程");
  if (tools > 0) parts.push(`${tools} 个工具调用`);
  if (plans > 0) parts.push("任务计划");
  return parts.join(" · ") || "过程";
}

/**
 * Everything between two text outputs: consecutive thought / tool / plan rows
 * belong to one collapsible parent so the transcript reads as text outputs
 * separated by a single summary line.
 */
function ActivityGroup({ blocks }: { blocks: ActivityBlock[] }) {
  const tools = blocks.filter((block): block is ToolBlock => block.type === "tool");
  const running = tools.some((tool) => tool.status === "pending" || tool.status === "in_progress");
  const failed = tools.filter((tool) => tool.status === "failed").length;
  return (
    <Disclosure
      icon={running ? <Loader2 size={13} className="spin" /> : <Layers size={13} />}
      title={activitySummary(blocks)}
      trailing={
        failed > 0 ? (
          <span
            className="tool-status failed"
            title={`${failed} 个工具调用失败`}
            aria-label={`${failed} 个工具调用失败`}
          >
            <X size={12} />
          </span>
        ) : undefined
      }
    >
      <div className="activity-list">
        {blocks.map((block, index) => (
          <BlockView
            key={block.type === "tool" ? `tool-${block.toolCallId}` : `${block.type}-${index}`}
            block={block}
          />
        ))}
      </div>
    </Disclosure>
  );
}

/**
 * Render a message's blocks, folding each run of thought / tool / plan blocks
 * between text outputs into one parent row. A lone non-text block renders on
 * its own so revealing it still takes a single click.
 */
export function BlockList({ blocks }: { blocks: Block[] }) {
  const segments: { key: string; blocks: Block[] }[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    const last = segments[segments.length - 1];
    if (block.type === "text") {
      segments.push({ key: `text-${index}`, blocks: [block] });
    } else if (last && last.blocks[0].type !== "text") {
      last.blocks.push(block);
    } else {
      segments.push({ key: `activity-${index}`, blocks: [block] });
    }
  }
  return (
    <>
      {segments.map((segment) => {
        const first = segment.blocks[0];
        if (first.type === "text") {
          return <MarkdownBlock key={segment.key} text={(first as TextBlock).text} />;
        }
        if (segment.blocks.length === 1) {
          return <BlockView key={segment.key} block={first} />;
        }
        return <ActivityGroup key={segment.key} blocks={segment.blocks as ActivityBlock[]} />;
      })}
    </>
  );
}

export function AlertIcon({ size = 14 }: { size?: number }) {
  return <AlertTriangle size={size} />;
}
