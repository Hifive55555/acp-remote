import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  History,
  Info,
  Tag,
} from "lucide-react";
import { Suspense, lazy, useMemo, useState, type ReactNode } from "react";
import type {
  GitChange,
  GitCommit,
  GitCommitDetail,
  GitDiff,
  GitDiffRequest,
  GitRefOption,
  GitStatus,
  GitTurnDiff,
} from "../lib/types";
import {
  GIT_LANE_COLOR_COUNT,
  layoutGitGraph,
  type GitGraphRow,
} from "../lib/git-graph";
import {
  diffRequestForChange,
  formatGitDate,
  formatGitDateTime,
  gitChangeStatusLabel,
  gitDiffScopeLabel,
  groupGitChanges,
  type GitChangeGroup,
} from "../lib/git";
import { intlLocaleFor, t, useLocale } from "../lib/i18n";
import { Spinner } from "./ui";

const CodePreview = lazy(() => import("./CodePreview").then((module) => ({ default: module.CodePreview })));

const LANE_WIDTH = 14;
const GRAPH_PAD = 8;
const ROW_HEIGHT = 38;
const NODE_Y = ROW_HEIGHT / 2;

function laneColor(color: number): string {
  return `var(--git-lane-${(color % GIT_LANE_COLOR_COUNT) + 1})`;
}

function laneX(lane: number): number {
  return GRAPH_PAD + lane * LANE_WIDTH;
}

function graphRowWidth(row: GitGraphRow): number {
  return GRAPH_PAD * 2 + Math.max(0, row.laneCount - 1) * LANE_WIDTH;
}

function statusTone(code: string): string {
  switch (String(code || "").trim().charAt(0).toUpperCase()) {
    case "M":
      return "modified";
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "typechange";
    case "U":
      return "conflict";
    case "?":
      return "untracked";
    default:
      return "other";
  }
}

function StatusBadge({ code }: { code: string }) {
  const letter = String(code || "?").trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      className={`git-status-badge tone-${statusTone(letter)}`}
      title={gitChangeStatusLabel(letter)}
      aria-label={gitChangeStatusLabel(letter)}
    >
      {letter}
    </span>
  );
}

function refTitle(type: string, current?: boolean): string {
  if (type === "tag") return t("Tag");
  if (type === "remote") return t("Remote branch");
  if (type === "head") return t("Detached HEAD");
  if (current) return t("Current branch");
  return t("Branch");
}

function RefBadges({ refs }: { refs: GitCommit["refs"] }) {
  if (!refs.length) return null;
  return (
    <span className="git-ref-list">
      {refs.map((ref) => (
        <span
          key={`${ref.type}:${ref.name}`}
          className={`git-ref-badge ref-${ref.type}${ref.current ? " current" : ""}`}
          title={refTitle(ref.type, ref.current)}
        >
          {ref.type === "tag" ? (
            <Tag size={10} />
          ) : ref.type === "head" ? (
            <GitCommitHorizontal size={10} />
          ) : (
            <GitBranch size={10} />
          )}
          <span>{ref.name}</span>
        </span>
      ))}
    </span>
  );
}

function GraphSvg({ row }: { row: GitGraphRow }) {
  const width = graphRowWidth(row);
  const nodeX = laneX(row.lane);
  const elements: ReactNode[] = [];

  for (let lane = 0; lane < row.before.length; lane += 1) {
    const expected = row.before[lane];
    if (!expected || expected === row.commit.hash) continue;
    const x = laneX(lane);
    elements.push(
      <line
        key={`through-${lane}`}
        x1={x}
        y1={0}
        x2={x}
        y2={ROW_HEIGHT}
        stroke={laneColor(row.afterColors[lane] ?? row.color)}
        strokeWidth={2}
        strokeLinecap="round"
      />,
    );
  }

  for (let lane = 0; lane < row.before.length; lane += 1) {
    if (row.before[lane] !== row.commit.hash) continue;
    const x = laneX(lane);
    if (lane === row.lane) {
      elements.push(
        <line
          key={`in-${lane}`}
          x1={x}
          y1={0}
          x2={x}
          y2={NODE_Y}
          stroke={laneColor(row.color)}
          strokeWidth={2}
          strokeLinecap="round"
        />,
      );
    } else {
      elements.push(
        <path
          key={`in-${lane}`}
          d={`M ${x} 0 C ${x} ${NODE_Y * 0.5}, ${nodeX} ${NODE_Y * 0.5}, ${nodeX} ${NODE_Y}`}
          fill="none"
          stroke={laneColor(row.color)}
          strokeWidth={2}
          strokeLinecap="round"
        />,
      );
    }
  }

  row.parentLanes.forEach((parentLane, index) => {
    const parentX = laneX(parentLane);
    const stroke = laneColor(row.afterColors[parentLane] ?? row.color);
    if (parentLane === row.lane) {
      elements.push(
        <line
          key={`out-${index}`}
          x1={nodeX}
          y1={NODE_Y}
          x2={parentX}
          y2={ROW_HEIGHT}
          stroke={stroke}
          strokeWidth={2}
          strokeLinecap="round"
        />,
      );
    } else {
      const midY = NODE_Y + (ROW_HEIGHT - NODE_Y) * 0.5;
      elements.push(
        <path
          key={`out-${index}`}
          d={`M ${nodeX} ${NODE_Y} C ${nodeX} ${midY}, ${parentX} ${midY}, ${parentX} ${ROW_HEIGHT}`}
          fill="none"
          stroke={stroke}
          strokeWidth={2}
          strokeLinecap="round"
        />,
      );
    }
  });

  elements.push(
    <circle
      key="node"
      cx={nodeX}
      cy={NODE_Y}
      r={3.7}
      fill={laneColor(row.color)}
      stroke="var(--background)"
      strokeWidth={1.5}
    />,
  );

  return (
    <svg
      className="git-graph-svg"
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      aria-hidden="true"
      focusable="false"
    >
      {elements}
    </svg>
  );
}

function ChangeGroup({
  title,
  group,
  items,
  onOpenDiff,
}: {
  title: string;
  group: GitChangeGroup;
  items: GitChange[];
  onOpenDiff: (request: GitDiffRequest) => void;
}) {
  const [open, setOpen] = useState(true);
  if (items.length === 0) return null;
  return (
    <div className="git-change-group">
      <button
        type="button"
        className="git-section-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="git-section-title">{title}</span>
        <span className="git-count">{items.length}</span>
      </button>
      {open ? (
        <div className="git-change-list">
          {items.map((change) => {
            const code =
              group === "conflicts"
                ? "U"
                : group === "staged"
                  ? change.indexStatus
                  : group === "unstaged"
                    ? change.worktreeStatus
                    : "?";
            const label = change.oldPath
              ? `${change.oldPath} → ${change.path}`
              : change.path;
            return (
              <button
                key={`${group}:${change.oldPath || ""}:${change.path}`}
                type="button"
                className="git-change-row"
                data-change-path={change.path}
                data-change-group={group}
                title={label}
                onClick={() => onOpenDiff(diffRequestForChange(change, group))}
              >
                <StatusBadge code={code} />
                <span className="git-change-path">{label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function CommitRow({
  row,
  localeTag,
  onOpenCommit,
}: {
  row: GitGraphRow;
  localeTag: string;
  onOpenCommit: (hash: string) => void;
}) {
  const width = graphRowWidth(row);
  return (
    <button
      type="button"
      className={`git-commit-row${row.isMerge ? " merge" : ""}`}
      data-commit-hash={row.commit.hash}
      onClick={() => onOpenCommit(row.commit.hash)}
    >
      <span className="git-graph-cell" style={{ width, flexBasis: width }}>
        <GraphSvg row={row} />
      </span>
      <span className="git-commit-main">
        <span className="git-commit-subject">{row.commit.subject || t("(no subject)")}</span>
        <span className="git-commit-meta">
          <span className="git-commit-hash">{row.commit.shortHash}</span>
          <RefBadges refs={row.commit.refs} />
          <span className="git-commit-author">{row.commit.author.name}</span>
          <span className="git-commit-date" title={row.commit.date}>
            {formatGitDate(row.commit.date, localeTag)}
          </span>
          {row.isMerge ? <span className="git-merge-badge">{t("Merge")}</span> : null}
        </span>
      </span>
    </button>
  );
}

export type GitOverviewProps = {
  status: GitStatus | null;
  statusLoading: boolean;
  statusError: string | null;
  commits: GitCommit[];
  logLoading: boolean;
  logLoadingMore: boolean;
  logError: string | null;
  hasMore: boolean;
  refs: GitRefOption[];
  refFilter: string;
  onRefFilterChange: (ref: string) => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onOpenCommit: (hash: string) => void;
  onOpenDiff: (request: GitDiffRequest) => void;
};

export function GitOverview({
  status,
  statusLoading,
  statusError,
  commits,
  logLoading,
  logLoadingMore,
  logError,
  hasMore,
  refs,
  refFilter,
  onRefFilterChange,
  onRetry,
  onLoadMore,
  onOpenCommit,
  onOpenDiff,
}: GitOverviewProps) {
  const localeTag = intlLocaleFor(useLocale());
  const grouped = useMemo(() => groupGitChanges(status?.changes ?? []), [status?.changes]);
  const rows = useMemo(() => layoutGitGraph(commits), [commits]);
  const branchRefs = useMemo(() => refs.filter((ref) => ref.type === "branch"), [refs]);
  const remoteRefs = useMemo(() => refs.filter((ref) => ref.type === "remote"), [refs]);
  const tagRefs = useMemo(() => refs.filter((ref) => ref.type === "tag"), [refs]);

  if (!status) {
    if (statusError) {
      return (
        <div className="git-panel">
          <div className="preview-content-state error" role="alert">
            <AlertTriangle size={18} />
            <div>{statusError}</div>
            <button type="button" className="btn sm" onClick={onRetry}>
              {t("Retry")}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="git-panel">
        <div className="preview-content-state">
          <Spinner size={16} />
          {t("Loading Git repository…")}
        </div>
      </div>
    );
  }

  const hasChanges = status.changes.length > 0;
  return (
    <div className="git-panel">
      <div className="git-repo-header">
        <div className="git-repo-branch-row">
          <span className="git-branch-icon">
            <GitBranch size={14} />
          </span>
          <span className="git-branch-name" title={status.branch || "HEAD"}>
            {status.detached ? `HEAD ${status.head?.slice(0, 7) ?? ""}`.trim() : status.branch || "HEAD"}
          </span>
          {status.detached ? <span className="git-meta-badge">{t("Detached HEAD")}</span> : null}
          {status.shallow ? <span className="git-meta-badge">{t("Shallow clone")}</span> : null}
          <span className={`git-repo-cleanliness ${status.dirty ? "dirty" : "clean"}`}>
            {status.dirty ? t("Changes") : t("Clean")}
          </span>
        </div>
        <div className="git-repo-meta-row">
          <span className="git-head-hash" title={status.head || undefined}>
            {status.head ? status.head.slice(0, 7) : t("No commits yet")}
          </span>
          {status.upstream ? (
            <span className="git-upstream" title={status.upstream}>
              <span className="git-upstream-name">{status.upstream}</span>
              {status.ahead === 0 && status.behind === 0 ? (
                <span>{t("Up to date")}</span>
              ) : (
                <>
                  {status.ahead > 0 ? (
                    <span
                      className="git-ahead"
                      title={t("{count} commits ahead", { count: status.ahead })}
                    >
                      <ArrowUp size={10} />
                      {status.ahead}
                    </span>
                  ) : null}
                  {status.behind > 0 ? (
                    <span
                      className="git-behind"
                      title={t("{count} commits behind", { count: status.behind })}
                    >
                      <ArrowDown size={10} />
                      {status.behind}
                    </span>
                  ) : null}
                </>
              )}
            </span>
          ) : null}
        </div>
      </div>

      {statusError ? (
        <div className="git-inline-error" role="alert">
          <AlertTriangle size={13} />
          <span>{statusError}</span>
          <button type="button" className="git-link-btn" onClick={onRetry}>
            {t("Retry")}
          </button>
        </div>
      ) : null}

      <div className="git-panel-scroll">
        <section className="git-changes-section" aria-label={t("Working changes")}>
          {!hasChanges ? (
            <div className="git-empty-note">{t("Working tree clean")}</div>
          ) : (
            <>
              <ChangeGroup
                title={t("Conflicts")}
                group="conflicts"
                items={grouped.conflicts}
                onOpenDiff={onOpenDiff}
              />
              <ChangeGroup
                title={t("Staged changes")}
                group="staged"
                items={grouped.staged}
                onOpenDiff={onOpenDiff}
              />
              <ChangeGroup
                title={t("Unstaged changes")}
                group="unstaged"
                items={grouped.unstaged}
                onOpenDiff={onOpenDiff}
              />
              <ChangeGroup
                title={t("Untracked files")}
                group="untracked"
                items={grouped.untracked}
                onOpenDiff={onOpenDiff}
              />
            </>
          )}
        </section>

        <section className="git-history-section" aria-label={t("History")}>
          <div className="git-history-head">
            <History size={13} />
            <span className="git-section-title">{t("History")}</span>
            {commits.length > 0 ? <span className="git-count">{commits.length}</span> : null}
            {refs.length > 0 || refFilter ? (
              <select
                className="git-ref-filter"
                aria-label={t("Filter history by ref")}
                data-tooltip={t("Filter history by ref")}
                value={refFilter}
                onChange={(event) => onRefFilterChange(event.target.value)}
              >
                <option value="">{t("All branches and tags")}</option>
                {refFilter && !refs.some((ref) => ref.fullName === refFilter) ? (
                  <option value={refFilter}>
                    {refFilter.replace(/^refs\/(?:heads|tags|remotes)\//, "")}
                  </option>
                ) : null}
                {branchRefs.length > 0 ? (
                  <optgroup label={t("Branches")}>
                    {branchRefs.map((ref) => (
                      <option key={ref.fullName} value={ref.fullName}>
                        {ref.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {remoteRefs.length > 0 ? (
                  <optgroup label={t("Remote branches")}>
                    {remoteRefs.map((ref) => (
                      <option key={ref.fullName} value={ref.fullName}>
                        {ref.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {tagRefs.length > 0 ? (
                  <optgroup label={t("Tags")}>
                    {tagRefs.map((ref) => (
                      <option key={ref.fullName} value={ref.fullName}>
                        {ref.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            ) : null}
          </div>
          {(logLoading && commits.length > 0) || (statusLoading && !logLoading) ? (
            <div className="git-inline-loading">
              <Spinner size={12} />
              {t("Refreshing…")}
            </div>
          ) : null}
          {logError ? (
            <div className="git-inline-error" role="alert">
              <AlertTriangle size={13} />
              <span>{logError}</span>
              <button type="button" className="git-link-btn" onClick={onRetry}>
                {t("Retry")}
              </button>
            </div>
          ) : null}
          {logLoading && commits.length === 0 ? (
            <div className="preview-tree-state">
              <Spinner size={14} />
              {t("Loading history…")}
            </div>
          ) : null}
          {!logLoading && !logError && commits.length === 0 ? (
            <div className="git-empty-note">
              {status.head ? t("No commits to show") : t("No commits yet")}
            </div>
          ) : null}
          {commits.length > 0 ? (
            <div className="git-commit-list">
              {rows.map((row) => (
                <CommitRow
                  key={row.commit.hash}
                  row={row}
                  localeTag={localeTag}
                  onOpenCommit={onOpenCommit}
                />
              ))}
            </div>
          ) : null}
          {hasMore ? (
            <div className="git-load-more">
              <button
                type="button"
                className="btn sm"
                disabled={logLoadingMore}
                onClick={onLoadMore}
              >
                {logLoadingMore ? (
                  <>
                    <Spinner size={12} />
                    {t("Loading more…")}
                  </>
                ) : (
                  t("Load more")
                )}
              </button>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

export function GitCommitView({
  commit,
  loading,
  error,
  onRetry,
  onOpenCommit,
  onOpenDiff,
}: {
  commit: GitCommitDetail | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onOpenCommit: (hash: string) => void;
  onOpenDiff: (request: GitDiffRequest) => void;
}) {
  const localeTag = intlLocaleFor(useLocale());
  if (loading) {
    return (
      <div className="git-commit-view">
        <div className="preview-content-state">
          <Spinner size={16} />
          {t("Reading commit…")}
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="git-commit-view">
        <div className="preview-content-state error" role="alert">
          <AlertTriangle size={18} />
          <div>{error}</div>
          <button type="button" className="btn sm" onClick={onRetry}>
            {t("Retry")}
          </button>
        </div>
      </div>
    );
  }
  if (!commit) {
    return (
      <div className="git-commit-view">
        <div className="preview-content-state">
          <Spinner size={16} />
          {t("Reading commit…")}
        </div>
      </div>
    );
  }
  return (
    <div className="git-commit-view">
      <div className="git-commit-detail-scroll">
        <header className="git-commit-detail-head">
          <div className="git-commit-detail-title-row">
            <h3 className="git-commit-detail-subject">{commit.subject || t("(no subject)")}</h3>
            <code className="git-commit-detail-hash" title={commit.hash}>
              {commit.shortHash}
            </code>
          </div>
          {commit.refs.length ? <RefBadges refs={commit.refs} /> : null}
          {commit.body ? <pre className="git-commit-body">{commit.body}</pre> : null}
          <div className="git-commit-detail-meta">
            <span className="git-commit-author">{commit.author.name}</span>
            {commit.author.email ? (
              <span className="git-commit-email">&lt;{commit.author.email}&gt;</span>
            ) : null}
            <span title={commit.date}>{formatGitDateTime(commit.date, localeTag)}</span>
          </div>
          {commit.parents.length ? (
            <div className="git-commit-parents">
              <span>{t("Parents")}</span>
              {commit.parents.map((parent) => (
                <button
                  key={parent}
                  type="button"
                  className="git-parent-btn"
                  title={parent}
                  onClick={() => onOpenCommit(parent)}
                >
                  {parent.slice(0, 7)}
                </button>
              ))}
            </div>
          ) : null}
        </header>

        <section className="git-commit-files">
          <div className="git-detail-section-head">
            <span className="git-section-title">{t("Changed files")}</span>
            <span className="git-count">{commit.fileCount}</span>
          </div>
          {commit.files.length === 0 ? (
            <div className="git-empty-note">{t("No changed files")}</div>
          ) : (
            <div className="git-file-list">
              {commit.files.map((file) => {
                const label = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
                return (
                  <button
                    key={`${file.status}:${file.oldPath || ""}:${file.path}`}
                    type="button"
                    className="git-file-row"
                    title={label}
                    onClick={() =>
                      onOpenDiff({
                        scope: "commit",
                        hash: commit.hash,
                        path: file.path,
                        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
                      })
                    }
                  >
                    <StatusBadge code={file.status} />
                    <span className="git-file-path">{label}</span>
                  </button>
                );
              })}
            </div>
          )}
          {commit.filesTruncated ? (
            <div className="git-empty-note">
              {t("Only the first {count} changed files are shown", { count: commit.files.length })}
            </div>
          ) : null}
        </section>

        <section className="git-commit-patch">
          <div className="git-detail-section-head">
            <span className="git-section-title">{t("Patch")}</span>
            {commit.patchTruncated ? <span className="git-meta-badge">{t("Truncated")}</span> : null}
          </div>
          {commit.patchTruncated ? (
            <div className="git-truncated-note">{t("Diff truncated because it is too large")}</div>
          ) : null}
          {commit.patch ? (
            <div className="git-diff-body">
              <Suspense
                fallback={
                  <div className="preview-content-state">
                    <Spinner size={16} />
                    {t("Loading code highlighting…")}
                  </div>
                }
              >
                <CodePreview text={commit.patch} language="diff" />
              </Suspense>
            </div>
          ) : (
            <div className="git-empty-note">{t("No patch available")}</div>
          )}
        </section>
      </div>
    </div>
  );
}

export function GitDiffView({
  diff,
  loading,
  error,
  onRetry,
}: {
  diff: GitDiff | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <div className="git-diff-view">
        <div className="preview-content-state">
          <Spinner size={16} />
          {t("Reading diff…")}
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="git-diff-view">
        <div className="preview-content-state error" role="alert">
          <AlertTriangle size={18} />
          <div>{error}</div>
          <button type="button" className="btn sm" onClick={onRetry}>
            {t("Retry")}
          </button>
        </div>
      </div>
    );
  }
  if (!diff) {
    return (
      <div className="git-diff-view">
        <div className="preview-content-state">
          <Spinner size={16} />
          {t("Reading diff…")}
        </div>
      </div>
    );
  }
  return (
    <div className="git-diff-view">
      <div className="git-diff-info">
        <span className="preview-kind-badge">{gitDiffScopeLabel(diff.scope)}</span>
        <code className="git-diff-path" title={diff.path}>
          {diff.path}
        </code>
        {diff.oldPath && diff.oldPath !== diff.path ? (
          <span className="git-diff-old-path" title={diff.oldPath}>
            ← {diff.oldPath}
          </span>
        ) : null}
        {diff.hash ? (
          <code className="git-diff-hash" title={diff.hash}>
            {diff.hash.slice(0, 7)}
          </code>
        ) : null}
        {diff.truncated ? <span className="git-meta-badge">{t("Truncated")}</span> : null}
      </div>
      {diff.truncated ? (
        <div className="git-truncated-note">{t("Diff truncated because it is too large")}</div>
      ) : null}
      {diff.binary ? (
        <div className="preview-content-state">
          <Info size={18} />
          <div>{t("Binary file: no text diff to show")}</div>
        </div>
      ) : diff.text ? (
        <div className="git-diff-body">
          <Suspense
            fallback={
              <div className="preview-content-state">
                <Spinner size={16} />
                {t("Loading code highlighting…")}
              </div>
            }
          >
            <CodePreview text={diff.text} language="diff" />
          </Suspense>
        </div>
      ) : (
        <div className="preview-content-state">
          <Info size={18} />
          <div>{t("No changes to show")}</div>
        </div>
      )}
    </div>
  );
}

export function GitTurnDiffView({
  diff,
  loading,
  error,
  onRetry,
}: {
  diff: GitTurnDiff | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  if (loading) {
    return (
      <div className="git-turn-view">
        <div className="preview-content-state">
          <Spinner size={16} />
          {t("Reading turn changes…")}
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="git-turn-view">
        <div className="preview-content-state error" role="alert">
          <AlertTriangle size={18} />
          <div>{error}</div>
          <button type="button" className="btn sm" onClick={onRetry}>
            {t("Retry")}
          </button>
        </div>
      </div>
    );
  }
  if (!diff) {
    return (
      <div className="git-turn-view">
        <div className="preview-content-state">
          <Spinner size={16} />
          {t("Reading turn changes…")}
        </div>
      </div>
    );
  }
  return (
    <div className="git-turn-view">
      <div className="git-turn-summary">
        <span className="preview-kind-badge">{t("Turn changes")}</span>
        <span className="git-summary-add">+{diff.additions}</span>
        <span className="git-summary-del">-{diff.deletions}</span>
        <span className="git-turn-file-count">
          {t("{count} files", { count: diff.fileCount })}
        </span>
        {diff.patchTruncated ? <span className="git-meta-badge">{t("Truncated")}</span> : null}
      </div>
      {diff.patchTruncated ? (
        <div className="git-truncated-note">{t("Diff truncated because it is too large")}</div>
      ) : null}
      <div className="git-turn-detail-scroll">
        <section className="git-commit-files">
          <div className="git-detail-section-head">
            <FileDiff size={12} />
            <span className="git-section-title">{t("Changed files")}</span>
            <span className="git-count">{diff.fileCount}</span>
          </div>
          {diff.files.length === 0 ? (
            <div className="git-empty-note">{t("No changed files")}</div>
          ) : (
            <div className="git-file-list">
              {diff.files.map((file) => {
                const label = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
                return (
                  <div
                    key={`${file.status}:${file.oldPath || ""}:${file.path}`}
                    className="git-file-row git-file-row-static"
                    title={label}
                  >
                    <StatusBadge code={file.status} />
                    <span className="git-file-path">{label}</span>
                  </div>
                );
              })}
            </div>
          )}
          {diff.filesTruncated ? (
            <div className="git-empty-note">
              {t("Only the first {count} changed files are shown", { count: diff.files.length })}
            </div>
          ) : null}
        </section>
        <section className="git-commit-patch">
          <div className="git-detail-section-head">
            <span className="git-section-title">{t("Patch")}</span>
          </div>
          {diff.patch ? (
            <div className="git-diff-body">
              <Suspense
                fallback={
                  <div className="preview-content-state">
                    <Spinner size={16} />
                    {t("Loading code highlighting…")}
                  </div>
                }
              >
                <CodePreview text={diff.patch} language="diff" />
              </Suspense>
            </div>
          ) : (
            <div className="git-empty-note">{t("No changes to show")}</div>
          )}
        </section>
      </div>
    </div>
  );
}
