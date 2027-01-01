import {
  AlertTriangle,
  Brain,
  Check,
  Layers,
  Circle,
  ChevronRight,
  ListTodo,
  Loader2,
  Shrink,
  TerminalSquare,
  X,
} from "lucide-react";
import { memo, useState, type ReactNode } from "react";
import type { Block, CompactionBlock, ImageBlock, TextBlock, ThoughtBlock, ToolBlock } from "../lib/types";
import { intlLocaleFor, t, useLocale } from "../lib/i18n";
import { formatTurnDuration } from "../lib/turn";
import { MarkdownBlock } from "./MarkdownBlock";
import { ReplyImageBlock } from "./ReplyImage";
import type { AcpRemoteBridge } from "../lib/bridge";
import { thoughtPreview } from "../lib/thought-preview";

/**
 * Content comparison for blocks. IPC snapshots (and streamed updates) create
 * fresh objects/arrays every time, so reference equality would rerender the
 * whole transcript; the fields below are exactly the ones the views read.
 */
function blockEquals(a: Block, b: Block): boolean {
  if (a === b) return true;
  if (a.type !== b.type) return false;
  switch (a.type) {
    case "text": {
      const other = b as TextBlock;
      return a.text === other.text;
    }
    case "thought": {
      const other = b as ThoughtBlock;
      return a.text === other.text;
    }
    case "image": {
      const other = b as ImageBlock;
      return (
        a.mimeType === other.mimeType &&
        a.name === other.name &&
        a.attachmentId === other.attachmentId &&
        a.size === other.size &&
        a.data === other.data
      );
    }
    case "tool": {
      const other = b as ToolBlock;
      return (
        a.toolCallId === other.toolCallId &&
        a.title === other.title &&
        a.status === other.status &&
        a.rawInput === other.rawInput &&
        a.summary === other.summary
      );
    }
    case "plan": {
      const other = b as Extract<Block, { type: "plan" }>;
      if (a.entries.length !== other.entries.length) return false;
      return a.entries.every(
        (entry, index) =>
          entry.content === other.entries[index].content &&
          entry.status === other.entries[index].status,
      );
    }
    case "compaction": {
      const other = b as CompactionBlock;
      return (
        a.status === other.status &&
        a.trigger === other.trigger &&
        a.items === other.items &&
        a.tokens === other.tokens &&
        a.preTokens === other.preTokens &&
        a.postTokens === other.postTokens &&
        a.durationMs === other.durationMs &&
        a.summary === other.summary &&
        a.error === other.error &&
        a.id === other.id
      );
    }
    default:
      return false;
  }
}

export function blocksEqual(previous: Block[] | undefined, next: Block[] | undefined): boolean {
  if (previous === next) return true;
  const left = previous ?? [];
  const right = next ?? [];
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (!blockEquals(left[index], right[index])) return false;
  }
  return true;
}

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
    <div className={`disclosure${open ? " open" : ""}`}>
      <Head
        // A disclosure with nothing to reveal must not be an interactive button.
        {...(hasBody ? { type: "button" as const } : {})}
        className="disclosure-head"
        onClick={() => hasBody && setOpen((value) => !value)}
        aria-expanded={hasBody ? open : undefined}
        style={{ cursor: hasBody ? "pointer" : "default" }}
      >
        <span className="disclosure-icon">{icon}</span>
        <span className="disclosure-title" data-tooltip={title}>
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
  useLocale();
  if (status === "completed") {
    return (
      <span className="tool-status completed" data-tooltip={t("Done")} aria-label={t("Done")}>
        <Check size={12} />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="tool-status failed" data-tooltip={t("Failed")} aria-label={t("Failed")}>
        <X size={12} />
      </span>
    );
  }
  if (status === "in_progress") {
    return (
      <span className="tool-status in_progress" data-tooltip={t("In progress")} aria-label={t("In progress")}>
        <Loader2 size={11} className="spin" />
      </span>
    );
  }
  return (
    <span className="tool-status pending" data-tooltip={t("Waiting")} aria-label={t("Waiting")}>
      <Circle size={8} />
    </span>
  );
}

const ToolCard = memo(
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
  },
  (previous, next) => blockEquals(previous.block, next.block),
);

const PlanCard = memo(
  function PlanCard({ block }: { block: Extract<Block, { type: "plan" }> }) {
    useLocale();
    const done = block.entries.filter((entry) => entry.status === "completed").length;
    return (
      <Disclosure
        icon={<ListTodo size={13} />}
        title={t("Task plan")}
        trailing={<span className="plan-count">{done}/{block.entries.length}</span>}
      >
        <div className="plan-list">
          {block.entries.map((entry, index) => (
            // Plan entries carry no id; the list only grows/updates in place.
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
  },
  (previous, next) => blockEquals(previous.block, next.block),
);

const CompactionCard = memo(
  function CompactionCard({ block }: { block: CompactionBlock }) {
    useLocale();
    const locale = intlLocaleFor();
    const integer = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
    const failed = block.status === "failed";
    const cancelled = block.status === "cancelled";
    const running = block.status === "running";
    const title = failed
      ? t("Context compaction failed")
      : cancelled
        ? t("Context compaction cancelled")
        : running
          ? t("Compacting context…")
          : t("Context compacted");
    const details: string[] = [];
    if (typeof block.items === "number") {
      details.push(
        t(block.items === 1 ? "1 history item compacted" : "{count} history items compacted", {
          count: integer.format(block.items),
        }),
      );
    }
    if (typeof block.tokens === "number") {
      details.push(t("~{tokens} tokens", { tokens: integer.format(block.tokens) }));
    }
    if (typeof block.preTokens === "number" && typeof block.postTokens === "number") {
      details.push(
        t("{pre} → {post} tokens", {
          pre: integer.format(block.preTokens),
          post: integer.format(block.postTokens),
        }),
      );
    } else if (typeof block.postTokens === "number") {
      details.push(t("~{tokens} tokens", { tokens: integer.format(block.postTokens) }));
    }
    const duration = formatTurnDuration(block.durationMs);
    if (duration) details.push(t("Took {duration}", { duration }));
    const hasSummary = typeof block.summary === "string" && block.summary.trim().length > 0;
    return (
      <div className={`compaction-notice ${block.status}`}>
        <Disclosure
          icon={
            failed ? (
              <AlertTriangle size={13} />
            ) : cancelled ? (
              <X size={13} />
            ) : running ? (
              <Loader2 size={13} className="spin" />
            ) : (
              <Shrink size={13} />
            )
          }
          title={title}
          trailing={
            details.length ? <span className="compaction-detail">{details.join(" · ")}</span> : undefined
          }
          hasBody={hasSummary}
        >
          {hasSummary ? (
            <div className="compaction-summary">
              <MarkdownBlock text={block.summary as string} />
            </div>
          ) : null}
        </Disclosure>
        {(failed || cancelled) && block.error ? <div className="compaction-error">{block.error}</div> : null}
      </div>
    );
  },
  (previous, next) => blockEquals(previous.block, next.block),
);

export const BlockView = memo(
  function BlockView({ block }: { block: Block }) {
    useLocale();
    if (block.type === "text") return <MarkdownBlock text={block.text} />;
    if (block.type === "thought") {
      const title = thoughtPreview(block.text) || t("Thinking");
      return (
        <Disclosure icon={<Brain size={14} />} title={title}>
          <div className="thought-body">{block.text}</div>
        </Disclosure>
      );
    }
    if (block.type === "tool") return <ToolCard block={block} />;
    if (block.type === "plan") return <PlanCard block={block} />;
    if (block.type === "compaction") return <CompactionCard block={block} />;
    return null;
  },
  (previous, next) => blockEquals(previous.block, next.block),
);

type ActivityBlock = Exclude<Block, { type: "text" } | { type: "compaction" }>;

function activitySummary(blocks: ActivityBlock[]): string {
  const thoughtBlocks = blocks.filter(
    (block): block is ThoughtBlock => block.type === "thought",
  );
  const thoughts = thoughtBlocks.length;
  const tools = blocks.filter((block) => block.type === "tool").length;
  const plans = blocks.filter((block) => block.type === "plan").length;
  const parts: string[] = [];
  if (thoughts > 0) {
    const latestThought = thoughtBlocks[thoughts - 1];
    parts.push(thoughtPreview(latestThought.text) || t("Thinking"));
  }
  if (tools > 0) {
    parts.push(t(tools === 1 ? "1 tool call" : "{count} tool calls", { count: tools }));
  }
  if (plans > 0) parts.push(t("Task plan"));
  return parts.join(" · ") || t("Activity");
}

/**
 * Everything between two text outputs: consecutive thought / tool / plan rows
 * belong to one collapsible parent so the transcript reads as text outputs
 * separated by a single summary line.
 */
const ActivityGroup = memo(
  function ActivityGroup({ blocks }: { blocks: ActivityBlock[] }) {
    useLocale();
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
              data-tooltip={t(failed === 1 ? "1 tool call failed" : "{count} tool calls failed", { count: failed })}
              aria-label={t(failed === 1 ? "1 tool call failed" : "{count} tool calls failed", { count: failed })}
            >
              <X size={12} />
            </span>
          ) : undefined
        }
      >
        <div className="activity-list">
          {blocks.map((block, index) => (
            // Tools have a stable toolCallId; thought/plan blocks have no id
            // and are only appended (never reordered), so their index is safe.
            <BlockView
              key={block.type === "tool" ? `tool-${block.toolCallId}` : `${block.type}-${index}`}
              block={block}
            />
          ))}
        </div>
      </Disclosure>
    );
  },
  (previous, next) => blocksEqual(previous.blocks, next.blocks),
);

type Segment = { key: string; blocks: Block[] };

function buildSegments(blocks: Block[]): Segment[] {
  const segments: Segment[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    const last = segments[segments.length - 1];
    if (block.type === "text" || block.type === "image" || block.type === "compaction") {
      segments.push({ key: `${block.type}-${index}`, blocks: [block] });
    } else if (
      last &&
      last.blocks[0].type !== "text" &&
      last.blocks[0].type !== "image" &&
      last.blocks[0].type !== "compaction"
    ) {
      last.blocks.push(block);
    } else {
      // First block of an activity run: prefer the tool's stable id so the
      // Disclosure's open state follows the tool when earlier blocks change.
      const key = block.type === "tool" ? `tool-${block.toolCallId}` : `${block.type}-${index}`;
      segments.push({ key, blocks: [block] });
    }
  }
  return segments;
}

/**
 * Render a message's blocks, folding each run of thought / tool / plan blocks
 * between text outputs into one parent row. A lone non-text block renders on
 * its own so revealing it still takes a single click.
 *
 * Text blocks render as Markdown immediately, including while the turn is
 * still streaming.
 */
export const BlockList = memo(
  function BlockList({
    blocks,
    api,
    conversationId,
  }: {
    blocks: Block[];
    api: AcpRemoteBridge;
    conversationId: string;
  }) {
    const segments = buildSegments(blocks);
    return (
      <>
        {segments.map((segment) => {
          const first = segment.blocks[0];
          if (first.type === "text") {
            return (
              <MarkdownBlock key={segment.key} text={(first as TextBlock).text} />
            );
          }
          if (first.type === "image") {
            return (
              <ReplyImageBlock
                key={segment.key}
                block={first}
                api={api}
                conversationId={conversationId}
              />
            );
          }
          if (segment.blocks.length === 1) {
            return <BlockView key={segment.key} block={first} />;
          }
          return (
            <ActivityGroup
              key={segment.key}
              blocks={segment.blocks as ActivityBlock[]}
            />
          );
        })}
      </>
    );
  },
  (previous, next) =>
    blocksEqual(previous.blocks, next.blocks) &&
    previous.api === next.api &&
    previous.conversationId === next.conversationId,
);

export function AlertIcon({ size = 14 }: { size?: number }) {
  return <AlertTriangle size={size} />;
}
