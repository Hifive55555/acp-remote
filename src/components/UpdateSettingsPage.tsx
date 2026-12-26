import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  Info,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { ActionResult, UpdateState } from "../lib/types";
import { BrandMark, Spinner } from "./ui";

const RELEASES_URL = "https://github.com/Hifive55555/acp-remote/releases";

function platformLabel(platform: string): string {
  switch ((platform || "").toLowerCase()) {
    case "win32":
    case "windows":
      return "Windows";
    case "darwin":
    case "macos":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return platform || "未知平台";
  }
}

function formatBytes(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value < 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 || size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

function formatCheckedAt(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function statusTitle(state: UpdateState): string {
  switch (state.status) {
    case "checking":
      return "正在检查更新…";
    case "available":
      return `发现新版本 ${state.availableVersion ?? ""}`.trim();
    case "downloading":
      return `正在下载更新 ${state.availableVersion ?? ""}`.trim();
    case "downloaded":
      return `更新 ${state.availableVersion ?? ""} 已下载`;
    case "installing":
      return "正在重启并安装…";
    case "not-available":
      return "已是最新版本";
    case "error":
      return "检查更新失败";
    case "unsupported":
      return "无法在应用内检查更新";
    default:
      return "尚未检查更新";
  }
}

function statusDetail(state: UpdateState): string {
  switch (state.status) {
    case "checking":
      return "正在连接 GitHub Releases 获取最新版本信息。";
    case "available":
      return `当前版本 ${state.currentVersion}，可下载新版本 ${state.availableVersion ?? ""}。`;
    case "downloading":
      return "下载完成后可以选择立即重启安装。";
    case "downloaded":
      return "重启应用即可完成安装；如果暂不重启，也会在退出应用时自动安装。";
    case "installing":
      return "应用即将退出并重新启动，请稍候。";
    case "not-available":
      return `当前版本 ${state.currentVersion} 已是最新版本。`;
    case "error":
      return "请检查网络连接后重试，或前往 GitHub Releases 手动下载。";
    case "unsupported":
      return state.reason || "当前版本不支持应用内自动更新。";
    default:
      return "应用启动时会自动检查 GitHub Releases，也可以立即手动检查。";
  }
}

function progressText(state: UpdateState): string {
  if (state.status === "downloaded") {
    const size = state.total ?? state.transferred;
    return size != null ? `下载完成 · ${formatBytes(size)}` : "下载完成";
  }
  const percent = Math.round(state.percent ?? 0);
  const parts = [`${percent}%`];
  if (state.transferred != null && state.total != null) {
    parts.push(`${formatBytes(state.transferred)} / ${formatBytes(state.total)}`);
  } else if (state.transferred != null) {
    parts.push(formatBytes(state.transferred));
  }
  if (state.bytesPerSecond != null && state.status === "downloading") {
    parts.push(`${formatBytes(state.bytesPerSecond)}/s`);
  }
  return parts.join(" · ");
}

function errorPrefix(status: UpdateState["status"]): string {
  if (status === "available") return "下载失败：";
  if (status === "downloaded") return "安装失败：";
  return "检查更新失败：";
}

function statusIcon(state: UpdateState) {
  switch (state.status) {
    case "checking":
    case "downloading":
    case "installing":
      return <Spinner size={15} />;
    case "available":
      return <Download size={15} />;
    case "downloaded":
    case "not-available":
      return <Check size={15} />;
    case "error":
      return <AlertTriangle size={15} />;
    case "unsupported":
      return <Info size={15} />;
    default:
      return <Info size={15} />;
  }
}

function statusTone(state: UpdateState): string {
  switch (state.status) {
    case "checking":
    case "downloading":
    case "installing":
    case "available":
      return "busy";
    case "downloaded":
    case "not-available":
      return "done";
    case "error":
      return "error";
    case "unsupported":
      return "warn";
    default:
      return "";
  }
}

export function UpdateSettingsPage({ api }: { api: AcpRemoteBridge }) {
  const [state, setState] = useState<UpdateState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<"check" | "download" | "install" | null>(null);

  useEffect(() => {
    let alive = true;
    let gotEvent = false;
    const off = api.onUpdateState((next) => {
      if (!alive) return;
      gotEvent = true;
      setState(next);
      setLoadError(null);
    });
    void api
      .getUpdateState()
      .then((next) => {
        if (!alive || gotEvent) return;
        setState(next);
      })
      .catch((error) => {
        if (alive) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  const run = async (
    action: "check" | "download" | "install",
    fn: () => Promise<ActionResult>,
  ) => {
    if (pendingAction) return;
    setPendingAction(action);
    setActionError(null);
    try {
      const result = await fn();
      if (!result.ok) setActionError(result.error || "操作失败，请稍后重试。");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setPendingAction(null);
    }
  };

  if (!state) {
    if (loadError) {
      return (
        <div className="banner error" role="alert">
          <AlertTriangle size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>读取版本信息失败：{loadError}</div>
        </div>
      );
    }
    return (
      <div className="settings-loading">
        <Spinner size={16} />
        正在读取版本信息…
      </div>
    );
  }

  const busy = state.status === "checking" || state.status === "downloading" || state.status === "installing";
  const working = busy || pendingAction !== null;
  const error = actionError || state.error;
  const prerelease = state.currentVersion.includes("-");
  const showProgress = (state.status === "downloading" || state.status === "downloaded") && state.percent != null;
  const percent = Math.max(0, Math.min(100, Math.round(state.percent ?? 0)));

  return (
    <>
      <div className="field">
        <div className="field-label">当前版本</div>
        <div className="about-card">
          <span className="about-mark">
            <BrandMark size={20} />
          </span>
          <div className="about-info">
            <div className="about-name">ACP Remote</div>
            <div className="about-version">
              <span>版本 {state.currentVersion}</span>
              {prerelease ? <span className="about-badge">预发布</span> : null}
            </div>
          </div>
          <span className="about-platform">{platformLabel(state.platform)}</span>
        </div>
      </div>

      <div className="field">
        <div className="field-label">软件更新</div>
        <div className={`update-card ${busy ? "busy" : ""}`} aria-busy={busy}>
          <div className="update-main">
            <span className={`update-icon ${statusTone(state)}`}>{statusIcon(state)}</span>
            <div className="update-info">
              <div className="update-title">{statusTitle(state)}</div>
              <div className="update-sub">{statusDetail(state)}</div>
            </div>
          </div>

          {showProgress ? (
            <div className={`update-progress ${state.status === "downloaded" ? "done" : ""}`}>
              <div
                className="update-progress-track"
                role="progressbar"
                aria-label="更新下载进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <div className="update-progress-fill" style={{ width: `${percent}%` }} />
              </div>
              <div className="update-progress-text">{progressText(state)}</div>
            </div>
          ) : null}

          {error && state.status !== "unsupported" ? (
            <div className="banner error update-error" role="alert">
              <AlertTriangle size={14} />
              <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>
                {errorPrefix(state.status)}
                {error}
              </div>
            </div>
          ) : null}

          {state.supported ? (
            <div className="update-actions">
              {state.status === "available" ? (
                <>
                  <button
                    type="button"
                    className="btn primary sm"
                    onClick={() => void run("download", () => api.downloadUpdate())}
                    disabled={working}
                  >
                    {pendingAction === "download" ? <Spinner size={13} /> : <Download size={13} />}
                    {state.error ? "重试下载" : "下载更新"}
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => void run("check", () => api.checkForUpdates())}
                    disabled={working}
                  >
                    <RefreshCw size={13} />
                    重新检查
                  </button>
                </>
              ) : null}
              {state.status === "downloaded" ? (
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => void run("install", () => api.installUpdate())}
                  disabled={working}
                >
                  {pendingAction === "install" ? <Spinner size={13} /> : <RotateCcw size={13} />}
                  立即重启并安装
                </button>
              ) : null}
              {state.status === "checking" || state.status === "downloading" || state.status === "installing" ? (
                <button type="button" className="btn sm" disabled>
                  <Spinner size={13} />
                  {state.status === "checking"
                    ? "正在检查…"
                    : state.status === "downloading"
                      ? "下载中…"
                      : "正在重启…"}
                </button>
              ) : null}
              {state.status === "idle" || state.status === "not-available" || state.status === "error" ? (
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => void run("check", () => api.checkForUpdates())}
                  disabled={working}
                >
                  {pendingAction === "check" ? <Spinner size={13} /> : <RefreshCw size={13} />}
                  {state.status === "error" ? "重试检查" : "检查更新"}
                </button>
              ) : null}
            </div>
          ) : null}

          {state.lastCheckedAt ? (
            <div className="update-meta">上次检查：{formatCheckedAt(state.lastCheckedAt)}</div>
          ) : null}
        </div>
      </div>

      <div className="field">
        <div className="field-hint">无法在应用内更新时，可以前往 GitHub Releases 手动下载安装包。</div>
        <div>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => void api.openExternal(RELEASES_URL)}
          >
            <ExternalLink size={13} />
            打开发布页面
          </button>
        </div>
      </div>
    </>
  );
}
