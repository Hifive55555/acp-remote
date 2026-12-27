import {
  AlertTriangle,
  Check,
  Copy,
  File,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Info,
  PanelLeftOpen,
  PanelRightClose,
  RefreshCw,
} from "lucide-react";
import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type {
  Conversation,
  SharedConversation,
  WorkspaceEntry,
  WorkspaceFilePreview,
} from "../lib/types";
import { filesPathOf, shortenPath } from "../lib/format";
import {
  fileNameOf,
  formatFileSize,
  isMarkdownPath,
  languageForPath,
  languageLabel,
  resolveWorkspaceLink,
} from "../lib/preview";
import { MarkdownBlock } from "./MarkdownBlock";
import { Spinner } from "./ui";
import { PREVIEW_MIN_WIDTH } from "../lib/layout";
import { t } from "../lib/i18n";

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

type FileState = {
  path: string;
  loading: boolean;
  file?: WorkspaceFilePreview;
  error?: string | null;
};

type NavigatorMode = "push" | "overlay" | "fill";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  if (file.kind === "binary") return t("Binary");
  if (isMarkdownPath(file.path)) return "Markdown";
  const language = languageForPath(file.path);
  return language ? languageLabel(language) : t("Text");
}

function entryIcon(entry: WorkspaceEntry, open: boolean) {
  if (entry.type === "directory") return open ? <FolderOpen size={13} /> : <Folder size={13} />;
  if (isMarkdownPath(entry.path) || /\.pdf$/i.test(entry.path)) return <FileText size={13} />;
  if (languageForPath(entry.path)) return <FileCode2 size={13} />;
  return <File size={13} />;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      return copied;
    } catch {
      return false;
    }
  }
}

export function PreviewSidebar({
  conversation,
  api,
  width,
  maxWidth,
  onWidthChange,
  onClose,
  fullscreen,
  onOpenLeft,
  openFileRequest,
  onOpenFileRequestHandled,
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
  onOpenLeft?: () => void;
  /** A file requested by a link in the transcript; opened once per request. */
  openFileRequest?: { path: string; token: number } | null;
  onOpenFileRequestHandled?: () => void;
}) {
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
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileState, setFileState] = useState<FileState | null>(null);
  const [markdownMode, setMarkdownMode] = useState<"preview" | "source">("preview");
  const [copied, setCopied] = useState(false);

  const treeGeneration = useRef(0);
  const fileGeneration = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentRowRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    setDirs({});
    setExpanded(new Set());
    setLoadingDirs({});
    setTreeError(null);
    setTreeOpen(false);
    setSelectedFile(null);
    setFileState(null);
    setMarkdownMode("preview");
    setCopied(false);
    fileGeneration.current += 1;
    void reloadTree([""]);
    return () => {
      treeGeneration.current += 1;
      fileGeneration.current += 1;
    };
  }, [conversation.id, reloadTree]);

  const openFile = useCallback(
    async (filePath: string, { fromTree = true } = {}) => {
      const generation = ++fileGeneration.current;
      if (fromTree && navigatorMode === "fill") setTreeOpen(false);
      setSelectedFile(filePath);
      setMarkdownMode("preview");
      setCopied(false);
      setFileState({ path: filePath, loading: true, error: null });
      try {
        const result = await api.readWorkspaceFile(conversation.id, filePath);
        if (generation !== fileGeneration.current) return;
        if (result.ok && result.file) {
          setFileState({ path: filePath, loading: false, file: result.file, error: null });
        } else {
          setFileState({
            path: filePath,
            loading: false,
            error: result.error || t("Failed to read file"),
          });
        }
      } catch (error) {
        if (generation !== fileGeneration.current) return;
        setFileState({
          path: filePath,
          loading: false,
          error: errorText(error) || t("Failed to read file"),
        });
      }
    },
    [api, conversation.id, navigatorMode],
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

  const refresh = () => {
    setLoadingDirs({});
    void reloadTree(["", ...Array.from(expanded)]);
    if (selectedFile) void openFile(selectedFile, { fromTree: false });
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
    const ok = await copyToClipboard(text);
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1600);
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
            aria-selected={selectedFile === entry.path}
            className={`preview-tree-row ${selectedFile === entry.path ? "selected" : ""}`}
            style={{ paddingLeft: 10 + depth * 14 }}
            aria-expanded={isDirectory ? isOpen : undefined}
            aria-current={selectedFile === entry.path ? "true" : undefined}
            title={entry.path}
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

  const file = fileState?.file;
  const showMarkdown = Boolean(file?.kind === "text" && isMarkdownPath(file.path));
  const isMarkdownPreview = showMarkdown && markdownMode === "preview";
  const currentPath = file?.path || selectedFile || "";
  const metadata = useMemo(() => {
    if (!file) return "";
    return `${file.path} · ${formatFileSize(file.size)}`;
  }, [file]);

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
        {onOpenLeft ? (
          <button
            type="button"
            className="icon-btn sidebar-switch-btn"
            title={t("Expand sidebar")}
            aria-label={t("Expand sidebar")}
            onClick={onOpenLeft}
          >
            <PanelLeftOpen size={15} />
          </button>
        ) : null}
        <div className="preview-topbar-info">
          {selectedFile ? (
            <>
              <div className="preview-topbar-title">
                <span className="preview-topbar-name" title={currentPath}>
                  {file?.name || fileNameOf(currentPath)}
                </span>
                {file ? <span className="preview-kind-badge">{fileKindLabel(file)}</span> : null}
              </div>
              <div className="preview-topbar-sub" title={currentPath}>
                {metadata || currentPath}
              </div>
            </>
          ) : (
            <>
              <div className="preview-topbar-title">{t("File Preview")}</div>
              <div className="preview-topbar-sub" title={workspacePath}>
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
                onClick={() => setMarkdownMode("preview")}
              >
                {t("Preview")}
              </button>
              <button
                type="button"
                className={markdownMode === "source" ? "active" : ""}
                aria-pressed={markdownMode === "source"}
                onClick={() => setMarkdownMode("source")}
              >
                {t("Source")}
              </button>
            </div>
          ) : null}
          {file?.kind === "text" && !isMarkdownPreview ? (
            <button
              type="button"
              className="icon-btn"
              title={copied ? t("Copied") : t("Copy contents")}
              aria-label={copied ? t("Copied") : t("Copy contents")}
              onClick={() => void copyFileText(file.text)}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-btn"
            title={t("Refresh file list and current file")}
            aria-label={t("Refresh file list and current file")}
            onClick={refresh}
            disabled={rootLoading}
          >
            <RefreshCw size={14} className={rootLoading ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className={`icon-btn preview-tree-toggle ${treeOpen ? "active" : ""}`}
            title={treeOpen ? t("Hide file list") : t("Show file list")}
            aria-label={treeOpen ? t("Hide file list") : t("Show file list")}
            aria-expanded={treeOpen}
            onClick={() => setTreeOpen((open) => !open)}
          >
            {treeOpen ? <FolderOpen size={15} /> : <Folder size={15} />}
          </button>
          <button
            type="button"
            className="icon-btn preview-collapse-btn"
            title={t("Collapse preview")}
            aria-label={t("Collapse preview")}
            onClick={onClose}
          >
            <PanelRightClose size={16} />
          </button>
        </div>
      </div>

      <div className="preview-content-row" ref={contentRowRef}>
        <div className={`preview-main ${treeOpen && navigatorMode === "fill" ? "covered" : ""}`}>
          {selectedFile ? (
            <div className="preview-file-view" key={currentPath}>
              {fileState?.loading ? (
                <div className="preview-content-state">
                  <Spinner size={16} />
                  {t("Reading file…")}
                </div>
              ) : fileState?.error ? (
                <div className="preview-content-state error" role="alert">
                  <AlertTriangle size={16} />
                  <div>{fileState.error}</div>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => void openFile(currentPath, { fromTree: false })}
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
                        const target = resolveWorkspaceLink(file.path, href);
                        if (target) void openFile(target);
                      }}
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
          ) : (
            <div className="preview-placeholder">
              <div className="preview-placeholder-icon">
                <FileText size={22} />
              </div>
              <div className="preview-placeholder-title">{t("Select a file to preview")}</div>
              <div className="preview-placeholder-sub">
                {t(
                  "Supports code, Markdown, and PDF files. Open the file list and click a file to view its contents.",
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
