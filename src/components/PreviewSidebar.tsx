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
  RefreshCw,
  X,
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

const MIN_WIDTH = 300;
const MAX_WIDTH = 760;
const DEFAULT_WIDTH = 460;
const WIDTH_STORAGE_KEY = "acp-remote-preview-width";
const CodePreview = lazy(() => import("./CodePreview").then((module) => ({ default: module.CodePreview })));
const PdfPreview = lazy(() => import("./PdfPreview").then((module) => ({ default: module.PdfPreview })));

type FileState = {
  path: string;
  loading: boolean;
  file?: WorkspaceFilePreview;
  error?: string | null;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fileKindLabel(file: WorkspaceFilePreview): string {
  if (file.kind === "pdf") return "PDF";
  if (file.kind === "binary") return "二进制";
  if (isMarkdownPath(file.path)) return "Markdown";
  const language = languageForPath(file.path);
  return language ? languageLabel(language) : "文本";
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
  onClose,
}: {
  conversation: Conversation | SharedConversation;
  api: AcpRemoteBridge;
  onClose: () => void;
}) {
  const shared = "shared" in conversation ? conversation.shared : null;
  const workspacePath = shared ? shared.workspacePath : filesPathOf(conversation);
  const workspaceSource = shared
    ? `来自 ${shared.peerName}`
    : conversation.filesSide === "B"
      ? `服务器 ${conversation.hostName || ""}`.trim()
      : "本机";

  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : DEFAULT_WIDTH;
  });
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const leftSidebarWidth = windowWidth <= 960 ? 236 : 272;
  const maxAllowedWidth = Math.max(
    MIN_WIDTH,
    Math.min(MAX_WIDTH, windowWidth - leftSidebarWidth - 420),
  );
  const effectiveWidth = Math.max(MIN_WIDTH, Math.min(width, maxAllowedWidth));

  const [dirs, setDirs] = useState<Record<string, WorkspaceEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [rootLoading, setRootLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileState, setFileState] = useState<FileState | null>(null);
  const [markdownMode, setMarkdownMode] = useState<"preview" | "source">("preview");
  const [copied, setCopied] = useState(false);

  const treeGeneration = useRef(0);
  const fileGeneration = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
    } catch {
      /* localStorage can be unavailable in restricted preview contexts */
    }
  }, [width]);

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
            firstError = item.result.error || "加载文件列表失败";
          }
        }
        setDirs(next);
        setTreeError(firstError);
      } catch (error) {
        if (generation === treeGeneration.current) {
          setTreeError(errorText(error) || "加载文件列表失败");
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
    async (filePath: string) => {
      const generation = ++fileGeneration.current;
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
            error: result.error || "读取文件失败",
          });
        }
      } catch (error) {
        if (generation !== fileGeneration.current) return;
        setFileState({
          path: filePath,
          loading: false,
          error: errorText(error) || "读取文件失败",
        });
      }
    },
    [api, conversation.id],
  );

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
          setTreeError(result.error || "加载文件列表失败");
        }
      } catch (error) {
        if (generation === treeGeneration.current) {
          setTreeError(errorText(error) || "加载文件列表失败");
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
    if (selectedFile) void openFile(selectedFile);
  };

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = effectiveWidth;
    const onMove = (moveEvent: PointerEvent) => {
      const next = startWidth + (startX - moveEvent.clientX);
      setWidth(Math.max(MIN_WIDTH, Math.min(maxAllowedWidth, next)));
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
    setWidth((value) => Math.max(MIN_WIDTH, Math.min(maxAllowedWidth, effectiveWidth + delta)));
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
                    正在加载…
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
              空目录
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
      aria-label="文件预览"
      style={{ width: effectiveWidth }}
    >
      <div
        className="preview-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整文件预览栏宽度"
        tabIndex={0}
        onPointerDown={startResize}
        onKeyDown={onResizerKeyDown}
      />
      <div className="preview-sidebar-head">
        <div className="preview-sidebar-heading">
          <div className="preview-sidebar-title">文件预览</div>
          <div className="preview-workspace-line" title={workspacePath}>
            <span className="preview-source-badge">{workspaceSource}</span>
            <span className="preview-workspace-path">{shortenPath(workspacePath, 36)}</span>
          </div>
        </div>
        <div className="preview-head-actions">
          <button
            type="button"
            className="icon-btn"
            title="刷新文件列表"
            aria-label="刷新文件列表"
            onClick={refresh}
            disabled={rootLoading}
          >
            <RefreshCw size={14} className={rootLoading ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="关闭文件预览"
            aria-label="关闭文件预览"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {treeError ? (
        <div className="preview-error" role="alert">
          <AlertTriangle size={13} />
          <span>{treeError}</span>
        </div>
      ) : null}

      <div className="preview-tree" role="tree" aria-label="工作区文件">
        {rootLoading && !dirs[""] ? (
          <div className="preview-tree-state">
            <Spinner size={14} />
            正在加载文件…
          </div>
        ) : !rootLoading && !dirs[""] && treeError ? (
          <div className="preview-tree-state">无法加载文件列表</div>
        ) : !rootLoading && dirs[""] && dirs[""].length === 0 ? (
          <div className="preview-tree-state">工作区是空的</div>
        ) : (
          renderEntries("", 0)
        )}
      </div>

      <div className="preview-main">
        {selectedFile ? (
          <>
            <div className="preview-doc-head">
              <div className="preview-doc-info">
                <div className="preview-doc-title-row">
                  <span className="preview-doc-name" title={currentPath}>
                    {file?.name || fileNameOf(currentPath)}
                  </span>
                  {file ? <span className="preview-kind-badge">{fileKindLabel(file)}</span> : null}
                </div>
                <div className="preview-doc-meta" title={currentPath}>
                  {metadata || currentPath}
                </div>
              </div>
              <div className="preview-doc-actions">
                {showMarkdown ? (
                  <div className="preview-mode-switch" role="group" aria-label="Markdown 显示方式">
                    <button
                      type="button"
                      className={markdownMode === "preview" ? "active" : ""}
                      aria-pressed={markdownMode === "preview"}
                      onClick={() => setMarkdownMode("preview")}
                    >
                      预览
                    </button>
                    <button
                      type="button"
                      className={markdownMode === "source" ? "active" : ""}
                      aria-pressed={markdownMode === "source"}
                      onClick={() => setMarkdownMode("source")}
                    >
                      源码
                    </button>
                  </div>
                ) : null}
                {file?.kind === "text" && !isMarkdownPreview ? (
                  <button
                    type="button"
                    className="icon-btn"
                    title={copied ? "已复制" : "复制内容"}
                    aria-label={copied ? "已复制" : "复制内容"}
                    onClick={() => void copyFileText(file.text)}
                  >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-btn"
                  title="重新加载文件"
                  aria-label="重新加载文件"
                  onClick={() => void openFile(currentPath)}
                >
                  <RefreshCw size={13} />
                </button>
              </div>
            </div>
            <div className="preview-doc-body" key={currentPath}>
              {fileState?.loading ? (
                <div className="preview-content-state">
                  <Spinner size={16} />
                  正在读取文件…
                </div>
              ) : fileState?.error ? (
                <div className="preview-content-state error" role="alert">
                  <AlertTriangle size={16} />
                  <div>{fileState.error}</div>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => void openFile(currentPath)}
                  >
                    重试
                  </button>
                </div>
              ) : file?.kind === "pdf" ? (
                <Suspense
                  fallback={
                    <div className="preview-content-state">
                      <Spinner size={16} />
                      正在加载 PDF 预览…
                    </div>
                  }
                >
                  <PdfPreview base64={file.base64} />
                </Suspense>
              ) : file?.kind === "binary" ? (
                <div className="preview-content-state">
                  <Info size={18} />
                  <div>
                    暂不支持预览此二进制文件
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
                        正在加载代码高亮…
                      </div>
                    }
                  >
                    <CodePreview text={file.text} language={languageForPath(file.path)} />
                  </Suspense>
                )
              ) : (
                <div className="preview-content-state">
                  <Spinner size={16} />
                  正在读取文件…
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="preview-placeholder">
            <div className="preview-placeholder-icon">
              <FileText size={22} />
            </div>
            <div className="preview-placeholder-title">选择一个文件进行预览</div>
            <div className="preview-placeholder-sub">
              支持代码、Markdown 与 PDF 文件。点击上方文件树里的文件即可查看内容。
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
