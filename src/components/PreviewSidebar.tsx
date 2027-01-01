import {
  AlertTriangle,
  Check,
  Copy,
  File,
  FileCode2,
  FileDiff,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Image as ImageIcon,
  Info,
  PanelRightClose,
  RefreshCw,
  X,
} from "lucide-react";
import {
  Fragment,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AcpRemoteBridge } from "../lib/bridge";
import type {
  Conversation,
  GitCommit,
  GitCommitDetail,
  GitDiff,
  GitDiffRequest,
  GitRefOption,
  GitStatus,
  GitTurnDiff,
  MessageAttachment,
  SharedConversation,
  WorkspaceEntry,
  WorkspaceFilePreview,
} from "../lib/types";
import { filesPathOf, shortenPath } from "../lib/format";
import {
  fileNameOf,
  formatFileSize,
  isImagePath,
  isMarkdownPath,
  languageForPath,
  languageLabel,
  resolveWorkspaceLink,
} from "../lib/preview";
import { MarkdownBlock } from "./MarkdownBlock";
import { ImagePreview } from "./ImagePreview";
import { Spinner } from "./ui";
import { PREVIEW_MIN_WIDTH } from "../lib/layout";
import { intlLocaleFor, t, useLocale } from "../lib/i18n";
import { copyTextToClipboard } from "../lib/clipboard";
import { formatGitDateTime, gitDiffScopeLabel } from "../lib/git";
import { GitCommitView, GitDiffView, GitOverview, GitTurnDiffView } from "./GitPanel";

const TREE_DEFAULT_WIDTH = 260;
const TREE_MIN_WIDTH = 180;
const TREE_ROW_REMAINDER = 120;
const TREE_PUSH_FROM = 560;
const TREE_FILL_BELOW = 400;
const TREE_BODY_MIN_WIDTH = 336;
const TREE_MARGIN = 16;
const TREE_WIDTH_STORAGE_KEY = "acp-remote-preview-tree-width";
const CodePreview = lazy(() => import("./CodePreview").then((module) => ({ default: module.CodePreview })));
const PdfPreview = lazy(() => import("./PdfPreview").then((module) => ({ default: module.PdfPreview })));
const GIT_OVERVIEW_KEY = "git:overview";
const GIT_PAGE_SIZE = 50;

type GitTabTarget =
  | { kind: "commit"; hash: string }
  | { kind: "diff"; request: GitDiffRequest }
  | { kind: "turn"; turnId: string };

type PreviewTab = {
  /** Stable identity: `file:<path>` for workspace files, `attachment:<id>` for message attachments. */
  key: string;
  /** Workspace-relative path for workspace tabs. */
  path?: string;
  /** Attachment metadata for tabs opened from sent messages. */
  attachment?: MessageAttachment;
  /** Git commit or diff tabs (Beta13 experiment). */
  git?: GitTabTarget;
  loading: boolean;
  file?: WorkspaceFilePreview;
  commit?: GitCommitDetail;
  diff?: GitDiff;
  turnDiff?: GitTurnDiff;
  error?: string | null;
  markdownMode: "preview" | "source";
};

type NavigatorMode = "push" | "overlay" | "fill";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function previewTabName(tab: PreviewTab): string {
  if (tab.git?.kind === "commit") return tab.commit?.shortHash || tab.git.hash.slice(0, 7);
  if (tab.git?.kind === "diff") return fileNameOf(tab.git.request.path);
  if (tab.git?.kind === "turn") return t("Turn changes");
  return tab.file?.name || tab.attachment?.name || fileNameOf(tab.path || "");
}

function previewTabTitle(tab: PreviewTab): string {
  if (tab.git?.kind === "commit") return tab.commit?.subject || tab.git.hash;
  if (tab.git?.kind === "diff") {
    const { request } = tab.git;
    return `${gitDiffScopeLabel(request.scope)} · ${request.path}${
      request.hash ? ` · ${request.hash.slice(0, 7)}` : ""
    }`;
  }
  if (tab.git?.kind === "turn") return t("Changes in this turn");
  return tab.path || tab.attachment?.name || tab.key;
}

function readStoredWidth(key: string, fallback: number): number {
  try {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved > 0 ? saved : fallback;
  } catch {
    return fallback;
  }
}

function fileKindLabel(file: WorkspaceFilePreview): string {
  if (file.kind === "pdf") return "PDF";
  if (file.kind === "image") return t("Image");
  if (file.kind === "audio") return t("Audio");
  if (file.kind === "binary") return t("Binary");
  if (isMarkdownPath(file.path)) return "Markdown";
  const language = languageForPath(file.path);
  return language ? languageLabel(language) : t("Text");
}

function entryIcon(entry: WorkspaceEntry, open: boolean) {
  if (entry.type === "directory") return open ? <FolderOpen size={13} /> : <Folder size={13} />;
  if (isMarkdownPath(entry.path) || /\.pdf$/i.test(entry.path)) return <FileText size={13} />;
  if (isImagePath(entry.path)) return <ImageIcon size={13} />;
  if (languageForPath(entry.path)) return <FileCode2 size={13} />;
  return <File size={13} />;
}

type TabMenuState = { key: string; x: number; y: number };

function TabContextMenu({
  x,
  y,
  canReveal,
  onCloseAll,
  onCloseOthers,
  onReveal,
  onDismiss,
}: {
  x: number;
  y: number;
  canReveal: boolean;
  onCloseAll: () => void;
  onCloseOthers: () => void;
  onReveal: () => void;
  onDismiss: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    const dismiss = () => onDismiss();
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [onDismiss]);

  return createPortal(
    <div
      ref={menuRef}
      className="dropdown-menu preview-tab-menu"
      role="menu"
      aria-label={t("Tab actions")}
      style={position}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button type="button" role="menuitem" className="dropdown-option" onClick={onCloseAll}>
        {t("Close all")}
      </button>
      <button type="button" role="menuitem" className="dropdown-option" onClick={onCloseOthers}>
        {t("Close others")}
      </button>
      <button
        type="button"
        role="menuitem"
        className="dropdown-option"
        disabled={!canReveal}
        data-tooltip={
          canReveal ? undefined : t("Files in this workspace are not on this computer.")
        }
        onClick={onReveal}
      >
        {t("Reveal in folder")}
      </button>
    </div>,
    document.body,
  );
}

export function PreviewSidebar({
  conversation,
  api,
  width,
  maxWidth,
  onWidthChange,
  onClose,
  fullscreen,
  openFileRequest,
  onOpenFileRequestHandled,
  openAttachmentRequest,
  onOpenAttachmentRequestHandled,
  openTurnChangesRequest,
  onOpenTurnChangesRequestHandled,
  onToast,
}: {
  conversation: Conversation | SharedConversation;
  api: AcpRemoteBridge;
  /** Effective width chosen by the layout (clamped for the center column). */
  width: number;
  /** Largest width the layout allows right now. */
  maxWidth: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
  fullscreen: boolean;
  /** A file requested by a link in the transcript; opened once per request. */
  openFileRequest?: { path: string; token: number } | null;
  onOpenFileRequestHandled?: () => void;
  /** An attachment clicked on a sent message; opened once per request. */
  openAttachmentRequest?: { attachment: MessageAttachment; token: number } | null;
  onOpenAttachmentRequestHandled?: () => void;
  /** A completed turn's "view changes" action; opened once per request. */
  openTurnChangesRequest?: { turnId: string; token: number } | null;
  onOpenTurnChangesRequestHandled?: () => void;
  onToast?: (text: string, error?: boolean) => void;
}) {
  const localeTag = intlLocaleFor(useLocale());
  const shared = "shared" in conversation ? conversation.shared : null;
  const workspacePath = shared ? shared.workspacePath : filesPathOf(conversation);
  const workspaceSource = shared
    ? t("From {peer}", { peer: shared.peerName })
    : conversation.filesSide === "B"
      ? t("Server {name}", { name: conversation.hostName || "" }).trim()
      : t("Local");

  const [treeWidth, setTreeWidth] = useState(() =>
    readStoredWidth(TREE_WIDTH_STORAGE_KEY, TREE_DEFAULT_WIDTH),
  );
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [rowWidth, setRowWidth] = useState(0);
  const effectiveWidth = fullscreen ? width : Math.max(PREVIEW_MIN_WIDTH, Math.min(width, maxWidth));

  const [dirs, setDirs] = useState<Record<string, WorkspaceEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [rootLoading, setRootLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(false);
  const [tabs, setTabs] = useState<PreviewTab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitStatusError, setGitStatusError] = useState<string | null>(null);
  const [gitStatusLoading, setGitStatusLoading] = useState(false);
  const [gitCommits, setGitCommits] = useState<GitCommit[]>([]);
  const [gitHasMore, setGitHasMore] = useState(false);
  const [gitLogError, setGitLogError] = useState<string | null>(null);
  const [gitLogLoading, setGitLogLoading] = useState(false);
  const [gitLogLoadingMore, setGitLogLoadingMore] = useState(false);
  const [gitLoaded, setGitLoaded] = useState(false);
  const [gitRefs, setGitRefs] = useState<GitRefOption[]>([]);
  const [gitRefFilter, setGitRefFilter] = useState("");

  const treeGeneration = useRef(0);
  const fileGeneration = useRef(0);
  const gitGeneration = useRef(0);
  const gitLogGeneration = useRef(0);
  const gitCommitsRef = useRef<GitCommit[]>([]);
  const gitLoadedRef = useRef(false);
  const gitRefFilterRef = useRef("");
  const lastFocusRefreshRef = useRef(0);
  const fileRequests = useRef<Record<string, number>>({});
  const tabsRef = useRef<PreviewTab[]>([]);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentRowRef = useRef<HTMLDivElement>(null);
  const tabBarRef = useRef<HTMLDivElement>(null);
  const dismissTabMenu = useCallback(() => setTabMenu(null), []);
  /** Whether the previewed workspace files live on this computer. */
  const canReveal = !shared && (Boolean(conversation.local) || conversation.filesSide !== "B");
  const setTabsSynced = useCallback((updater: (previous: PreviewTab[]) => PreviewTab[]) => {
    const next = updater(tabsRef.current);
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const navigatorMode: NavigatorMode =
    windowWidth < 768 || (rowWidth > 0 && rowWidth < TREE_FILL_BELOW)
      ? "fill"
      : rowWidth >= TREE_PUSH_FROM
        ? "push"
        : "overlay";
  const maxTreeWidth =
    navigatorMode === "push"
      ? Math.max(TREE_MIN_WIDTH, rowWidth - TREE_MARGIN - TREE_BODY_MIN_WIDTH)
      : Math.max(TREE_MIN_WIDTH, rowWidth - TREE_ROW_REMAINDER);
  const effectiveTreeWidth = Math.max(TREE_MIN_WIDTH, Math.min(treeWidth, maxTreeWidth));

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const element = contentRowRef.current;
    if (!element) return;
    const update = () => setRowWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(TREE_WIDTH_STORAGE_KEY, String(treeWidth));
    } catch {
      /* ignore */
    }
  }, [treeWidth]);

  useEffect(() => {
    const bar = tabBarRef.current;
    if (!bar || !activeKey) return;
    const activeTab = Array.from(bar.querySelectorAll<HTMLElement>(".preview-tab")).find(
      (element) => element.dataset.tabKey === activeKey,
    );
    if (!activeTab) return;
    const barRect = bar.getBoundingClientRect();
    const tabRect = activeTab.getBoundingClientRect();
    if (tabRect.left < barRect.left) bar.scrollLeft -= barRect.left - tabRect.left;
    else if (tabRect.right > barRect.right) bar.scrollLeft += tabRect.right - barRect.right;
  }, [activeKey, tabs.length]);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const reloadTree = useCallback(
    async (paths: string[]) => {
      const generation = ++treeGeneration.current;
      setRootLoading(true);
      setTreeError(null);
      try {
        const results = await Promise.all(
          paths.map(async (path) => ({
            path,
            result: await api.listWorkspaceFiles(conversation.id, path),
          })),
        );
        if (generation !== treeGeneration.current) return;
        const next: Record<string, WorkspaceEntry[]> = {};
        let firstError: string | null = null;
        for (const item of results) {
          if (item.result.ok) {
            next[item.path] = item.result.entries ?? [];
          } else if (!firstError) {
            firstError = item.result.error || t("Failed to load file list");
          }
        }
        setDirs(next);
        setTreeError(firstError);
      } catch (error) {
        if (generation === treeGeneration.current) {
          setTreeError(errorText(error) || t("Failed to load file list"));
        }
      } finally {
        if (generation === treeGeneration.current) setRootLoading(false);
      }
    },
    [api, conversation.id],
  );

  const refreshGit = useCallback(async (options: { fresh?: boolean } = {}) => {
    const fresh = options?.fresh === true;
    const generation = ++gitGeneration.current;
    const logGeneration = ++gitLogGeneration.current;
    setGitStatusLoading(true);
    setGitLogLoading(true);
    setGitLogLoadingMore(false);
    setGitStatusError(null);
    setGitLogError(null);
    const ref = gitRefFilterRef.current || undefined;
    try {
      const [statusResult, logResult, refsResult] = await Promise.all([
        api.getWorkspaceGitStatus(conversation.id, { fresh }),
        api.getWorkspaceGitLog(conversation.id, {
          skip: 0,
          limit: GIT_PAGE_SIZE,
          ...(ref ? { ref } : {}),
          fresh,
        }),
        api.getWorkspaceGitRefs(conversation.id, { fresh }),
      ]);
      if (generation === gitGeneration.current) {
        if (statusResult.ok && statusResult.status) {
          setGitStatus(statusResult.status);
          setGitStatusError(null);
        } else {
          setGitStatusError(statusResult.error || t("Failed to load Git repository"));
        }
        if (refsResult.ok) setGitRefs(refsResult.refs ?? []);
        setGitStatusLoading(false);
        gitLoadedRef.current = true;
        setGitLoaded(true);
      }
      if (logGeneration === gitLogGeneration.current) {
        if (logResult.ok) {
          const commits = logResult.commits ?? [];
          gitCommitsRef.current = commits;
          setGitCommits(commits);
          setGitHasMore(Boolean(logResult.hasMore));
          setGitLogError(null);
        } else {
          setGitLogError(logResult.error || t("Failed to load Git history"));
        }
        setGitLogLoading(false);
      }
    } catch (error) {
      const message = errorText(error) || t("Failed to load Git repository");
      if (generation === gitGeneration.current) {
        setGitStatusError(message);
        setGitStatusLoading(false);
        gitLoadedRef.current = true;
        setGitLoaded(true);
      }
      if (logGeneration === gitLogGeneration.current) {
        setGitLogError(message);
        setGitLogLoading(false);
      }
    }
  }, [api, conversation.id]);

  const changeGitRef = useCallback(async (nextRefValue: string) => {
    const nextRef = typeof nextRefValue === "string" ? nextRefValue : "";
    if (nextRef === gitRefFilterRef.current) return;
    gitRefFilterRef.current = nextRef;
    setGitRefFilter(nextRef);
    const logGeneration = ++gitLogGeneration.current;
    setGitLogLoading(true);
    setGitLogLoadingMore(false);
    setGitLogError(null);
    try {
      const result = await api.getWorkspaceGitLog(conversation.id, {
        skip: 0,
        limit: GIT_PAGE_SIZE,
        ...(nextRef ? { ref: nextRef } : {}),
      });
      if (logGeneration !== gitLogGeneration.current) return;
      if (result.ok) {
        const commits = result.commits ?? [];
        gitCommitsRef.current = commits;
        setGitCommits(commits);
        setGitHasMore(Boolean(result.hasMore));
        setGitLogError(null);
      } else {
        gitCommitsRef.current = [];
        setGitCommits([]);
        setGitHasMore(false);
        setGitLogError(result.error || t("Failed to load Git history"));
      }
    } catch (error) {
      if (logGeneration === gitLogGeneration.current) {
        gitCommitsRef.current = [];
        setGitCommits([]);
        setGitHasMore(false);
        setGitLogError(errorText(error) || t("Failed to load Git history"));
      }
    } finally {
      if (logGeneration === gitLogGeneration.current) setGitLogLoading(false);
    }
  }, [api, conversation.id]);

  const loadMoreGit = useCallback(async () => {
    if (gitLogLoadingMore) return;
    const generation = gitLogGeneration.current;
    const skip = gitCommitsRef.current.length;
    const ref = gitRefFilterRef.current || undefined;
    setGitLogLoadingMore(true);
    setGitLogError(null);
    try {
      const result = await api.getWorkspaceGitLog(conversation.id, {
        skip,
        limit: GIT_PAGE_SIZE,
        ...(ref ? { ref } : {}),
      });
      if (generation !== gitLogGeneration.current) return;
      if (!result.ok) {
        setGitLogError(result.error || t("Failed to load Git history"));
        return;
      }
      const seen = new Set(gitCommitsRef.current.map((commit) => commit.hash));
      const appended = (result.commits ?? []).filter((commit) => !seen.has(commit.hash));
      const merged = [...gitCommitsRef.current, ...appended];
      gitCommitsRef.current = merged;
      setGitCommits(merged);
      setGitHasMore(Boolean(result.hasMore));
    } catch (error) {
      if (generation === gitGeneration.current) {
        setGitLogError(errorText(error) || t("Failed to load Git history"));
      }
    } finally {
      setGitLogLoadingMore(false);
    }
  }, [api, conversation.id, gitLogLoadingMore]);

  useEffect(() => {
    setDirs({});
    setExpanded(new Set());
    setLoadingDirs({});
    setTreeError(null);
    setTreeOpen(false);
    setTabsSynced(() => []);
    setActiveKey(null);
    setCopied(false);
    setTabMenu(null);
    setGitStatus(null);
    setGitStatusError(null);
    setGitStatusLoading(false);
    setGitCommits([]);
    setGitHasMore(false);
    setGitLogError(null);
    setGitLogLoading(false);
    setGitLogLoadingMore(false);
    setGitLoaded(false);
    setGitRefs([]);
    setGitRefFilter("");
    gitCommitsRef.current = [];
    gitLoadedRef.current = false;
    gitRefFilterRef.current = "";
    fileRequests.current = {};
    fileGeneration.current += 1;
    gitGeneration.current += 1;
    gitLogGeneration.current += 1;
    lastFocusRefreshRef.current = 0;
    void reloadTree([""]);
    return () => {
      treeGeneration.current += 1;
      fileGeneration.current += 1;
      gitGeneration.current += 1;
      gitLogGeneration.current += 1;
    };
  }, [conversation.id, reloadTree, setTabsSynced]);

  useEffect(() => {
    if (activeKey === GIT_OVERVIEW_KEY && !gitLoaded && !gitStatusLoading) {
      void refreshGit();
    }
  }, [activeKey, gitLoaded, gitStatusLoading, refreshGit]);

  const loadTabFile = useCallback(
    async (key: string) => {
      const tab = tabsRef.current.find((item) => item.key === key);
      if (!tab) return;
      const generation = fileGeneration.current;
      const requestId = (fileRequests.current[key] ?? 0) + 1;
      fileRequests.current[key] = requestId;
      setTabsSynced((previous) =>
        previous.map((tab) =>
          tab.key === key ? { ...tab, loading: true, error: null } : tab,
        ),
      );
      try {
        let file: WorkspaceFilePreview | undefined;
        let commit: GitCommitDetail | undefined;
        let diff: GitDiff | undefined;
        let turnDiff: GitTurnDiff | undefined;
        let failure: string | null = null;
        if (tab.git?.kind === "commit") {
          const result = await api.getWorkspaceGitCommit(conversation.id, tab.git.hash);
          if (result.ok && result.commit) commit = result.commit;
          else failure = result.error || t("Failed to read commit");
        } else if (tab.git?.kind === "diff") {
          const result = await api.getWorkspaceGitDiff(conversation.id, tab.git.request);
          if (result.ok && result.diff) diff = result.diff;
          else failure = result.error || t("Failed to read diff");
        } else if (tab.git?.kind === "turn") {
          const result = await api.getWorkspaceGitTurnDiff(conversation.id, tab.git.turnId);
          if (result.ok && result.diff) turnDiff = result.diff;
          else failure = result.error || t("Failed to read turn changes");
        } else {
          const result = tab.attachment
            ? await api.readMessageAttachment(conversation.id, tab.attachment.id)
            : await api.readWorkspaceFile(conversation.id, tab.path ?? "");
          if (result.ok && result.file) file = result.file;
          else failure = result.error || t("Failed to read file");
        }
        if (generation !== fileGeneration.current) return;
        if (fileRequests.current[key] !== requestId) return;
        setTabsSynced((previous) =>
          previous.map((tab) => {
            if (tab.key !== key) return tab;
            if (!failure) {
              return { ...tab, loading: false, file, commit, diff, turnDiff, error: null };
            }
            return {
              ...tab,
              loading: false,
              file: undefined,
              commit: undefined,
              diff: undefined,
              turnDiff: undefined,
              error: failure,
            };
          }),
        );
      } catch (error) {
        if (generation !== fileGeneration.current) return;
        if (fileRequests.current[key] !== requestId) return;
        const fallbackError =
          tab.git?.kind === "commit"
            ? t("Failed to read commit")
            : tab.git?.kind === "diff"
              ? t("Failed to read diff")
              : tab.git?.kind === "turn"
                ? t("Failed to read turn changes")
                : t("Failed to read file");
        setTabsSynced((previous) =>
          previous.map((tab) =>
            tab.key === key
              ? {
                  ...tab,
                  loading: false,
                  file: undefined,
                  commit: undefined,
                  diff: undefined,
                  turnDiff: undefined,
                  error: errorText(error) || fallbackError,
                }
              : tab,
          ),
        );
      }
    },
    [api, conversation.id, setTabsSynced],
  );

  const openFile = useCallback(
    (filePath: string, { fromTree = true } = {}) => {
      if (fromTree && navigatorMode === "fill") setTreeOpen(false);
      const key = `file:${filePath}`;
      const existing = tabsRef.current.some((tab) => tab.key === key);
      if (!existing) {
        setTabsSynced((previous) => [
          ...previous,
          { key, path: filePath, loading: true, error: null, markdownMode: "preview" },
        ]);
      }
      setActiveKey(key);
      setCopied(false);
      if (!existing) void loadTabFile(key);
    },
    [loadTabFile, navigatorMode, setTabsSynced],
  );

  const openAttachment = useCallback(
    (attachment: MessageAttachment) => {
      const key = `attachment:${attachment.id}`;
      const existing = tabsRef.current.some((tab) => tab.key === key);
      if (!existing) {
        setTabsSynced((previous) => [
          ...previous,
          { key, attachment, loading: true, error: null, markdownMode: "preview" },
        ]);
      }
      setActiveKey(key);
      setCopied(false);
      if (!existing) void loadTabFile(key);
    },
    [loadTabFile, setTabsSynced],
  );

  const selectGitOverview = useCallback(() => {
    if (navigatorMode === "fill") setTreeOpen(false);
    setActiveKey(GIT_OVERVIEW_KEY);
    setCopied(false);
  }, [navigatorMode]);

  const openGitCommit = useCallback(
    (hash: string) => {
      const key = `git-commit:${hash}`;
      const existing = tabsRef.current.some((tab) => tab.key === key);
      if (!existing) {
        setTabsSynced((previous) => [
          ...previous,
          {
            key,
            git: { kind: "commit", hash },
            loading: true,
            error: null,
            markdownMode: "preview",
          },
        ]);
      }
      setActiveKey(key);
      setCopied(false);
      if (!existing) void loadTabFile(key);
    },
    [loadTabFile, setTabsSynced],
  );

  const openGitDiff = useCallback(
    (request: GitDiffRequest) => {
      const key = `git-diff:${request.scope}:${request.hash || ""}:${request.oldPath || ""}:${request.path}`;
      const existing = tabsRef.current.some((tab) => tab.key === key);
      if (!existing) {
        setTabsSynced((previous) => [
          ...previous,
          {
            key,
            git: { kind: "diff", request: { ...request } },
            loading: true,
            error: null,
            markdownMode: "preview",
          },
        ]);
      }
      setActiveKey(key);
      setCopied(false);
      if (!existing) void loadTabFile(key);
    },
    [loadTabFile, setTabsSynced],
  );

  const openGitTurn = useCallback(
    (turnId: string) => {
      if (!turnId) return;
      const key = `git-turn:${turnId}`;
      const existing = tabsRef.current.some((tab) => tab.key === key);
      if (!existing) {
        setTabsSynced((previous) => [
          ...previous,
          {
            key,
            git: { kind: "turn", turnId },
            loading: true,
            error: null,
            markdownMode: "preview",
          },
        ]);
      }
      if (navigatorMode === "fill") setTreeOpen(false);
      setActiveKey(key);
      setCopied(false);
      if (!existing) void loadTabFile(key);
    },
    [loadTabFile, navigatorMode, setTabsSynced],
  );

  const autoRefreshGit = useCallback(() => {
    if (shared) return;
    const gitActive =
      activeKey === GIT_OVERVIEW_KEY ||
      tabsRef.current.some((tab) => Boolean(tab.git));
    if (!gitLoaded && !gitActive) return;
    void refreshGit({ fresh: true });
    for (const tab of tabsRef.current) {
      if (tab.git?.kind === "diff" && tab.git.request.scope !== "commit") {
        void loadTabFile(tab.key);
      }
    }
  }, [activeKey, gitLoaded, loadTabFile, refreshGit, shared]);

  const conversationRunning =
    conversation.status === "running" || conversation.status === "starting";
  const previousRunningRef = useRef(conversationRunning);
  useEffect(() => {
    const wasRunning = previousRunningRef.current;
    previousRunningRef.current = conversationRunning;
    if (wasRunning && !conversationRunning) autoRefreshGit();
  }, [autoRefreshGit, conversationRunning]);

  useEffect(() => {
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 1500) return;
      lastFocusRefreshRef.current = now;
      autoRefreshGit();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [autoRefreshGit]);

  const activateTab = useCallback((key: string) => {
    setActiveKey(key);
    setCopied(false);
  }, []);

  const closeTab = useCallback(
    (key: string) => {
      const current = tabsRef.current;
      const index = current.findIndex((tab) => tab.key === key);
      if (index < 0) return;
      const remaining = current.filter((tab) => tab.key !== key);
      setTabsSynced(() => remaining);
      // Invalidate any in-flight read without reusing its request id later.
      fileRequests.current[key] = (fileRequests.current[key] ?? 0) + 1;
      setActiveKey((active) => {
        if (active !== key) return active;
        return remaining[index]?.key ?? remaining[index - 1]?.key ?? null;
      });
    },
    [setTabsSynced],
  );

  const invalidateFileRequest = (key: string) => {
    fileRequests.current[key] = (fileRequests.current[key] ?? 0) + 1;
  };

  const closeAllTabs = useCallback(() => {
    for (const tab of tabsRef.current) invalidateFileRequest(tab.key);
    setTabsSynced(() => []);
    setActiveKey(null);
    setCopied(false);
  }, [setTabsSynced]);

  const closeOtherTabs = useCallback(
    (keepKey: string) => {
      const current = tabsRef.current;
      const keep = current.find((tab) => tab.key === keepKey);
      if (!keep) return;
      for (const tab of current) {
        if (tab.key !== keepKey) invalidateFileRequest(tab.key);
      }
      setTabsSynced(() => [keep]);
      setActiveKey(keepKey);
      setCopied(false);
    },
    [setTabsSynced],
  );

  const revealTab = useCallback(
    async (filePath: string) => {
      try {
        const result = await api.revealWorkspaceFile(conversation.id, filePath);
        if (!result.ok) {
          onToast?.(result.error || t("Failed to show file in folder"), true);
        }
      } catch (error) {
        onToast?.(errorText(error) || t("Failed to show file in folder"), true);
      }
    },
    [api, conversation.id, onToast],
  );

  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;
  useEffect(() => {
    if (!openFileRequest) return;
    void openFileRef.current(openFileRequest.path);
    onOpenFileRequestHandled?.();
    // Only a new request token should trigger a file open; changing layout
    // modes or callback identities must not reopen the file. StrictMode runs
    // this effect twice on mount, which is safe: the reset effect cancels the
    // first read and the second one loads the file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openFileRequest?.token]);

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      const generation = treeGeneration.current;
      setLoadingDirs((previous) => ({ ...previous, [dirPath]: true }));
      try {
        const result = await api.listWorkspaceFiles(conversation.id, dirPath);
        if (generation !== treeGeneration.current) return;
        if (result.ok) {
          setDirs((previous) => ({
            ...previous,
            [dirPath]: result.entries ?? [],
          }));
          setTreeError(null);
        } else {
          setTreeError(result.error || t("Failed to load file list"));
        }
      } catch (error) {
        if (generation === treeGeneration.current) {
          setTreeError(errorText(error) || t("Failed to load file list"));
        }
      } finally {
        if (generation === treeGeneration.current) {
          setLoadingDirs((previous) => ({ ...previous, [dirPath]: false }));
        }
      }
    },
    [api, conversation.id],
  );

  const toggleDirectory = (entry: WorkspaceEntry) => {
    const willOpen = !expanded.has(entry.path);
    setExpanded((previous) => {
      const next = new Set(previous);
      if (willOpen) next.add(entry.path);
      else next.delete(entry.path);
      return next;
    });
    if (willOpen && !dirs[entry.path] && !loadingDirs[entry.path]) {
      void loadDirectory(entry.path);
    }
  };

  const openAttachmentRef = useRef(openAttachment);
  openAttachmentRef.current = openAttachment;
  useEffect(() => {
    if (!openAttachmentRequest) return;
    openAttachmentRef.current(openAttachmentRequest.attachment);
    onOpenAttachmentRequestHandled?.();
    // Only a new request token should open the attachment again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAttachmentRequest?.token]);

  const openTurnChangesRef = useRef(openGitTurn);
  openTurnChangesRef.current = openGitTurn;
  useEffect(() => {
    if (!openTurnChangesRequest) return;
    openTurnChangesRef.current(openTurnChangesRequest.turnId);
    onOpenTurnChangesRequestHandled?.();
    // Only a new request token should open the turn changes tab again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTurnChangesRequest?.token]);

  const refresh = () => {
    setLoadingDirs({});
    void reloadTree(["", ...Array.from(expanded)]);
    for (const tab of tabsRef.current) void loadTabFile(tab.key);
    if (gitLoaded || activeKey === GIT_OVERVIEW_KEY) void refreshGit({ fresh: true });
  };

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = effectiveWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const next = startWidth + (startX - moveEvent.clientX);
      onWidthChange(Math.max(PREVIEW_MIN_WIDTH, Math.min(maxWidth, next)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("preview-resizing");
    };
    document.body.classList.add("preview-resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const onResizerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? 24 : -24;
    onWidthChange(
      Math.max(PREVIEW_MIN_WIDTH, Math.min(maxWidth, effectiveWidth + delta)),
    );
  };

  const startTreeResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = effectiveTreeWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const next = startWidth + (startX - moveEvent.clientX);
      setTreeWidth(Math.max(TREE_MIN_WIDTH, Math.min(maxTreeWidth, next)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("preview-tree-resizing");
    };
    document.body.classList.add("preview-tree-resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const onTreeResizerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Home") {
      event.preventDefault();
      setTreeWidth(TREE_MIN_WIDTH);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setTreeWidth(maxTreeWidth);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowLeft" ? 20 : -20;
    setTreeWidth(
      Math.max(TREE_MIN_WIDTH, Math.min(maxTreeWidth, effectiveTreeWidth + delta)),
    );
  };

  const copyFileText = async (text: string) => {
    const ok = await copyTextToClipboard(text);
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1600);
  };

  const activeTab = activeKey
    ? tabs.find((tab) => tab.key === activeKey) ?? null
    : null;
  const gitOverviewActive = activeKey === GIT_OVERVIEW_KEY;
  const activeGitCommitTab = activeTab?.git?.kind === "commit" ? activeTab : null;
  const activeGitDiffTab = activeTab?.git?.kind === "diff" ? activeTab : null;
  const activeGitTurnTab = activeTab?.git?.kind === "turn" ? activeTab : null;
  const workspaceBusy =
    rootLoading ||
    gitStatusLoading ||
    gitLogLoading ||
    gitLogLoadingMore ||
    Boolean(activeTab?.loading);
  const file = activeTab?.file;
  const selectedTreePath = activeTab?.path ?? null;
  const showMarkdown = Boolean(file?.kind === "text" && isMarkdownPath(file.path));
  const markdownMode = activeTab?.markdownMode ?? "preview";
  const isMarkdownPreview = showMarkdown && markdownMode === "preview";
  const currentPath = activeTab?.path || activeTab?.attachment?.name || file?.path || "";
  const metadata = useMemo(() => {
    if (!file) return "";
    return `${file.path} · ${formatFileSize(file.size)}`;
  }, [file]);
  const setActiveMarkdownMode = (mode: "preview" | "source") => {
    if (!activeKey) return;
    setTabsSynced((previous) =>
      previous.map((tab) =>
        tab.key === activeKey ? { ...tab, markdownMode: mode } : tab,
      ),
    );
  };

  const renderEntries = (dirPath: string, depth: number) =>
    (dirs[dirPath] || []).map((entry) => {
      const isDirectory = entry.type === "directory";
      const isOpen = isDirectory && expanded.has(entry.path);
      const children =
        isOpen && isDirectory
          ? dirs[entry.path]
            ? renderEntries(entry.path, depth + 1)
            : loadingDirs[entry.path]
              ? [
                  <div
                    key={`${entry.path}-loading`}
                    className="preview-tree-state inline"
                    style={{ paddingLeft: 12 + (depth + 1) * 14 }}
                  >
                    <Spinner size={11} />
                    {t("Loading…")}
                  </div>,
                ]
              : []
          : null;
      const isEmptyOpen =
        isOpen && isDirectory && Array.isArray(dirs[entry.path]) && dirs[entry.path].length === 0;
      return (
        <Fragment key={entry.path}>
          <button
            type="button"
            role="treeitem"
            aria-level={depth + 1}
            aria-selected={selectedTreePath === entry.path}
            className={`preview-tree-row ${selectedTreePath === entry.path ? "selected" : ""}`}
            style={{ paddingLeft: 10 + depth * 14 }}
            aria-expanded={isDirectory ? isOpen : undefined}
            aria-current={selectedTreePath === entry.path ? "true" : undefined}
            data-tooltip={entry.path}
            onClick={() => {
              if (isDirectory) toggleDirectory(entry);
              else void openFile(entry.path);
            }}
          >
            <span className={`preview-tree-chevron ${isOpen ? "open" : ""}`}>
              {isDirectory ? "›" : ""}
            </span>
            <span className="preview-tree-icon">{entryIcon(entry, isOpen)}</span>
            <span className="preview-tree-name">{entry.name}</span>
          </button>
          {children}
          {isEmptyOpen ? (
            <div
              className="preview-tree-state inline"
              style={{ paddingLeft: 12 + (depth + 1) * 14 }}
            >
              {t("Empty directory")}
            </div>
          ) : null}
        </Fragment>
      );
    });

  return (
    <aside
      className="preview-sidebar"
      aria-label={t("File Preview")}
      style={{ width: effectiveWidth }}
    >
      {!fullscreen ? (
        <div
          className="preview-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("Resize File Preview panel")}
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={onResizerKeyDown}
        />
      ) : null}
      <div className="preview-topbar">
        <div className="preview-topbar-info">
          {activeGitTurnTab ? (
            <>
              <div className="preview-topbar-title">
                <span className="preview-topbar-name">{t("Changes in this turn")}</span>
                <span className="preview-kind-badge">{t("Turn changes")}</span>
              </div>
              <div className="preview-topbar-sub">
                {activeGitTurnTab.turnDiff ? (
                  <>
                    <span className="git-summary-add">
                      +{activeGitTurnTab.turnDiff.additions}
                    </span>
                    <span className="git-summary-del">
                      -{activeGitTurnTab.turnDiff.deletions}
                    </span>
                    <span>
                      {t("{count} files", { count: activeGitTurnTab.turnDiff.fileCount })}
                    </span>
                  </>
                ) : activeGitTurnTab.git?.kind === "turn" ? (
                  <code>{activeGitTurnTab.git.turnId.slice(0, 8)}</code>
                ) : null}
              </div>
            </>
          ) : activeGitCommitTab ? (
            <>
              <div className="preview-topbar-title">
                <span
                  className="preview-topbar-name"
                  data-tooltip={
                    activeGitCommitTab.commit?.subject ||
                    (activeGitCommitTab.git?.kind === "commit"
                      ? activeGitCommitTab.git.hash
                      : undefined)
                  }
                >
                  {activeGitCommitTab.commit?.subject ||
                    (activeGitCommitTab.git?.kind === "commit"
                      ? activeGitCommitTab.git.hash.slice(0, 7)
                      : "")}
                </span>
                <span className="preview-kind-badge">{t("Commit")}</span>
              </div>
              <div className="preview-topbar-sub">
                {activeGitCommitTab.commit ? (
                  <>
                    <code>{activeGitCommitTab.commit.shortHash}</code>
                    <span>{activeGitCommitTab.commit.author.name}</span>
                    <span title={activeGitCommitTab.commit.date}>
                      {formatGitDateTime(activeGitCommitTab.commit.date, localeTag)}
                    </span>
                  </>
                ) : activeGitCommitTab.git?.kind === "commit" ? (
                  <code>{activeGitCommitTab.git.hash.slice(0, 7)}</code>
                ) : null}
              </div>
            </>
          ) : activeGitDiffTab ? (
            <>
              <div className="preview-topbar-title">
                <span
                  className="preview-topbar-name"
                  data-tooltip={
                    activeGitDiffTab.git?.kind === "diff"
                      ? activeGitDiffTab.git.request.path
                      : undefined
                  }
                >
                  {activeGitDiffTab.git?.kind === "diff"
                    ? fileNameOf(activeGitDiffTab.git.request.path)
                    : t("Diff")}
                </span>
                {activeGitDiffTab.git?.kind === "diff" ? (
                  <span className="preview-kind-badge">
                    {gitDiffScopeLabel(activeGitDiffTab.git.request.scope)}
                  </span>
                ) : null}
              </div>
              <div
                className="preview-topbar-sub"
                data-tooltip={
                  activeGitDiffTab.git?.kind === "diff"
                    ? activeGitDiffTab.git.request.path
                    : undefined
                }
              >
                {activeGitDiffTab.git?.kind === "diff" ? (
                  <>
                    <code>{activeGitDiffTab.git.request.path}</code>
                    {activeGitDiffTab.git.request.oldPath &&
                    activeGitDiffTab.git.request.oldPath !== activeGitDiffTab.git.request.path ? (
                      <span>← {activeGitDiffTab.git.request.oldPath}</span>
                    ) : null}
                    {activeGitDiffTab.git.request.hash ? (
                      <code>{activeGitDiffTab.git.request.hash.slice(0, 7)}</code>
                    ) : null}
                  </>
                ) : null}
              </div>
            </>
          ) : activeTab ? (
            <>
              <div className="preview-topbar-title">
                <span className="preview-topbar-name" data-tooltip={currentPath}>
                  {file?.name || fileNameOf(currentPath)}
                </span>
                {file ? <span className="preview-kind-badge">{fileKindLabel(file)}</span> : null}
              </div>
              <div className="preview-topbar-sub" data-tooltip={currentPath}>
                {metadata || currentPath}
              </div>
            </>
          ) : gitOverviewActive ? (
            <>
              <div className="preview-topbar-title">
                <span className="preview-topbar-name">{t("Git")}</span>
                <span className="preview-beta-badge">{t("Beta13 experiment")}</span>
              </div>
              <div className="preview-topbar-sub" data-tooltip={workspacePath}>
                <span className="preview-source-badge">{workspaceSource}</span>
                <span className="preview-workspace-path">{shortenPath(workspacePath, 40)}</span>
              </div>
            </>
          ) : (
            <>
              <div className="preview-topbar-title">{t("File Preview")}</div>
              <div className="preview-topbar-sub" data-tooltip={workspacePath}>
                <span className="preview-source-badge">{workspaceSource}</span>
                <span className="preview-workspace-path">{shortenPath(workspacePath, 40)}</span>
              </div>
            </>
          )}
        </div>
        <div className="preview-topbar-actions">
          {showMarkdown ? (
            <div
              className="preview-mode-switch"
              role="group"
              aria-label={t("Markdown display mode")}
            >
              <button
                type="button"
                className={markdownMode === "preview" ? "active" : ""}
                aria-pressed={markdownMode === "preview"}
                onClick={() => setActiveMarkdownMode("preview")}
              >
                {t("Preview")}
              </button>
              <button
                type="button"
                className={markdownMode === "source" ? "active" : ""}
                aria-pressed={markdownMode === "source"}
                onClick={() => setActiveMarkdownMode("source")}
              >
                {t("Source")}
              </button>
            </div>
          ) : null}
          {file?.kind === "text" && !isMarkdownPreview ? (
            <button
              type="button"
              className="icon-btn"
              data-tooltip={copied ? t("Copied") : t("Copy contents")}
              aria-label={copied ? t("Copied") : t("Copy contents")}
              onClick={() => void copyFileText(file.text)}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-btn"
            data-tooltip={t("Refresh files and Git")}
            aria-label={t("Refresh files and Git")}
            onClick={refresh}
            disabled={workspaceBusy}
          >
            <RefreshCw size={14} className={workspaceBusy ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className={`icon-btn preview-tree-toggle ${treeOpen ? "active" : ""}`}
            data-tooltip={treeOpen ? t("Hide file list") : t("Show file list")}
            aria-label={treeOpen ? t("Hide file list") : t("Show file list")}
            aria-expanded={treeOpen}
            onClick={() => setTreeOpen((open) => !open)}
          >
            {treeOpen ? <FolderOpen size={15} /> : <Folder size={15} />}
          </button>
          <button
            type="button"
            className="icon-btn preview-collapse-btn"
            data-tooltip={t("Collapse preview")}
            aria-label={t("Collapse preview")}
            onClick={onClose}
          >
            <PanelRightClose size={16} />
          </button>
        </div>
      </div>

      <div
        ref={tabBarRef}
        className="preview-tabbar"
        role="tablist"
        aria-label={t("Open files")}
      >
        <button
          type="button"
          role="tab"
          className={`preview-tab preview-tab-pinned ${gitOverviewActive ? "active" : ""}`}
          aria-selected={gitOverviewActive}
          data-tab-key={GIT_OVERVIEW_KEY}
          data-tooltip={t("Git history (Beta13 experiment)")}
          onClick={selectGitOverview}
        >
          <GitBranch size={12} />
          <span className="preview-tab-name">{t("Git")}</span>
          <span className="preview-beta-badge">{t("Beta13 experiment")}</span>
        </button>
        {tabs.map((tab) => {
          const active = tab.key === activeKey;
          const name = previewTabName(tab);
          const title = previewTabTitle(tab);
          return (
            <div
              key={tab.key}
              data-tab-key={tab.key}
              role="presentation"
              className={`preview-tab ${active ? "active" : ""}`}
              onContextMenu={(event) => {
                event.preventDefault();
                setTabMenu({ key: tab.key, x: event.clientX, y: event.clientY });
              }}
            >
              <button
                type="button"
                role="tab"
                className="preview-tab-main"
                aria-selected={active}
                aria-busy={tab.loading || undefined}
                data-tooltip={title}
                onClick={() => activateTab(tab.key)}
              >
                {tab.git ? (
                  <span className="preview-tab-icon">
                    {tab.git.kind === "commit" ? (
                      <GitCommitHorizontal size={11} />
                    ) : (
                      <FileDiff size={11} />
                    )}
                  </span>
                ) : null}
                <span className="preview-tab-name">{name}</span>
              </button>
              <button
                type="button"
                className="preview-tab-close"
                data-tooltip={t("Close tab")}
                aria-label={t("Close {name}", { name })}
                onClick={(event) => {
                  event.stopPropagation();
                  closeTab(tab.key);
                }}
              >
                <X size={11} />
              </button>
            </div>
          );
        })}
      </div>

      {tabMenu ? (
        <TabContextMenu
          x={tabMenu.x}
          y={tabMenu.y}
          canReveal={
            canReveal && Boolean(tabs.find((tab) => tab.key === tabMenu.key)?.path)
          }
          onCloseAll={() => {
            setTabMenu(null);
            closeAllTabs();
          }}
          onCloseOthers={() => {
            const keepKey = tabMenu.key;
            setTabMenu(null);
            closeOtherTabs(keepKey);
          }}
          onReveal={() => {
            const filePath = tabs.find((tab) => tab.key === tabMenu.key)?.path;
            setTabMenu(null);
            if (filePath) void revealTab(filePath);
          }}
          onDismiss={dismissTabMenu}
        />
      ) : null}

      <div className="preview-content-row" ref={contentRowRef}>
        <div
          className={`preview-main ${treeOpen && navigatorMode === "fill" ? "covered" : ""}`}
          // Clicking the preview dismisses the floating file list.
          onClick={treeOpen ? () => setTreeOpen(false) : undefined}
        >
          {activeTab ? (
            <div className="preview-file-view" key={activeTab.key}>
              {activeTab.git ? (
                activeTab.git.kind === "commit" ? (
                  <GitCommitView
                    commit={activeTab.commit ?? null}
                    loading={activeTab.loading}
                    error={activeTab.error ?? null}
                    onRetry={() => void loadTabFile(activeTab.key)}
                    onOpenCommit={openGitCommit}
                    onOpenDiff={openGitDiff}
                  />
                ) : activeTab.git.kind === "turn" ? (
                  <GitTurnDiffView
                    diff={activeTab.turnDiff ?? null}
                    loading={activeTab.loading}
                    error={activeTab.error ?? null}
                    onRetry={() => void loadTabFile(activeTab.key)}
                  />
                ) : (
                  <GitDiffView
                    diff={activeTab.diff ?? null}
                    loading={activeTab.loading}
                    error={activeTab.error ?? null}
                    onRetry={() => void loadTabFile(activeTab.key)}
                  />
                )
              ) : activeTab.loading ? (
                <div className="preview-content-state">
                  <Spinner size={16} />
                  {t("Reading file…")}
                </div>
              ) : activeTab.error ? (
                <div className="preview-content-state error" role="alert">
                  <AlertTriangle size={16} />
                  <div>{activeTab.error}</div>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => void loadTabFile(activeTab.key)}
                  >
                    {t("Retry")}
                  </button>
                </div>
              ) : file?.kind === "pdf" ? (
                <Suspense
                  fallback={
                    <div className="preview-content-state">
                      <Spinner size={16} />
                      {t("Loading PDF preview…")}
                    </div>
                  }
                >
                  <PdfPreview base64={file.base64} />
                </Suspense>
              ) : file?.kind === "image" ? (
                <ImagePreview
                  name={file.name}
                  mimeType={file.mimeType}
                  base64={file.base64}
                />
              ) : file?.kind === "audio" ? (
                <div className="preview-audio-scroll">
                  <audio
                    className="preview-audio"
                    controls
                    src={`data:${file.mimeType};base64,${file.base64}`}
                  />
                </div>
              ) : file?.kind === "binary" ? (
                <div className="preview-content-state">
                  <Info size={18} />
                  <div>
                    {t("This binary file cannot be previewed")}
                    <div className="preview-binary-hint">{formatFileSize(file.size)}</div>
                  </div>
                </div>
              ) : file?.kind === "text" ? (
                isMarkdownPreview ? (
                  <div className="preview-markdown-scroll">
                    <MarkdownBlock
                      text={file.text}
                      onOpenFile={(href) => {
                        const target = resolveWorkspaceLink(file.path, href, workspacePath);
                        if (target) void openFile(target);
                      }}
                      resolveFileLink={(href) =>
                        resolveWorkspaceLink(file.path, href, workspacePath)
                      }
                    />
                  </div>
                ) : (
                  <Suspense
                    fallback={
                      <div className="preview-content-state">
                        <Spinner size={16} />
                        {t("Loading code highlighting…")}
                      </div>
                    }
                  >
                    <CodePreview text={file.text} language={languageForPath(file.path)} />
                  </Suspense>
                )
              ) : (
                <div className="preview-content-state">
                  <Spinner size={16} />
                  {t("Reading file…")}
                </div>
              )}
            </div>
          ) : gitOverviewActive ? (
            <div className="preview-file-view" key="git-overview">
              <GitOverview
                status={gitStatus}
                statusLoading={gitStatusLoading}
                statusError={gitStatusError}
                commits={gitCommits}
                logLoading={gitLogLoading}
                logLoadingMore={gitLogLoadingMore}
                logError={gitLogError}
                hasMore={gitHasMore}
                refs={gitRefs}
                refFilter={gitRefFilter}
                onRefFilterChange={(nextRef) => void changeGitRef(nextRef)}
                onRetry={() => void refreshGit({ fresh: true })}
                onLoadMore={() => void loadMoreGit()}
                onOpenCommit={openGitCommit}
                onOpenDiff={openGitDiff}
              />
            </div>
          ) : (
            <div className="preview-placeholder">
              <div className="preview-placeholder-icon">
                <FileText size={22} />
              </div>
              <div className="preview-placeholder-title">{t("Select a file to preview")}</div>
              <div className="preview-placeholder-sub">
                {t(
                  "Supports code, Markdown, PDF, and image files. Open the file list and click a file to view its contents.",
                )}
              </div>
              {!treeOpen ? (
                <button
                  type="button"
                  className="btn sm preview-browse-btn"
                  onClick={() => setTreeOpen(true)}
                >
                  <Folder size={13} />
                  {t("Browse Workspace Files")}
                </button>
              ) : null}
            </div>
          )}
        </div>

        {treeOpen ? (
          <div
            className={`file-navigator navigator-${navigatorMode}`}
            style={navigatorMode === "fill" ? undefined : { width: effectiveTreeWidth }}
          >
            <div
              className="file-navigator-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label={t("Resize file list")}
              tabIndex={0}
              onPointerDown={startTreeResize}
              onKeyDown={onTreeResizerKeyDown}
            />
            {treeError ? (
              <div className="preview-tree-error" role="alert">
                <AlertTriangle size={13} />
                <span>{treeError}</span>
              </div>
            ) : null}
            <div
              className="file-navigator-body preview-tree"
              role="tree"
              aria-label={t("Workspace Files")}
            >
              {rootLoading && !dirs[""] ? (
                <div className="preview-tree-state">
                  <Spinner size={14} />
                  {t("Loading files…")}
                </div>
              ) : !rootLoading && !dirs[""] && treeError ? (
                <div className="preview-tree-state">{t("Unable to load file list")}</div>
              ) : !rootLoading && dirs[""] && dirs[""].length === 0 ? (
                <div className="preview-tree-state">{t("Workspace is empty")}</div>
              ) : (
                renderEntries("", 0)
              )}
            </div>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
