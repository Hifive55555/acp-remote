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
import { intlLocaleFor, t } from "../lib/i18n";
import type { ActionResult, UpdateState } from "../lib/types";
import { BrandMark, Spinner } from "./ui";

const DOWNLOADS_URL = "https://api.hi55555.cn/dl/acp-remote/";

function platformLabel(platform: string): string {
  switch ((platform || "").toLowerCase()) {
    case "android":
      return "Android";
    case "win32":
    case "windows":
      return "Windows";
    case "darwin":
    case "macos":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return platform || t("Unknown platform");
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
  return date.toLocaleString(intlLocaleFor(), {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function statusTitle(state: UpdateState): string {
  const version = state.availableVersion ?? "";
  switch (state.status) {
    case "checking":
      return t("Checking for updates…");
    case "available":
      return version
        ? t("New version {version} available", { version })
        : t("New version available");
    case "downloading":
      return version
        ? t("Downloading update {version}", { version })
        : t("Downloading update");
    case "downloaded":
      return version ? t("Update {version} downloaded", { version }) : t("Update downloaded");
    case "installing":
      return t("Restarting and installing…");
    case "not-available":
      return t("You are up to date");
    case "error":
      return t("Update check failed");
    case "unsupported":
      return t("Cannot check for updates in the app");
    default:
      return t("Not checked yet");
  }
}

function statusDetail(state: UpdateState): string {
  switch (state.status) {
    case "checking":
      return t("Connecting to the update server to fetch the latest version.");
    case "available":
      return t("You are on version {current}; version {available} is available to download.", {
        current: state.currentVersion,
        available: state.availableVersion ?? "",
      });
    case "downloading":
      return t("Once the download finishes, you can restart and install right away.");
    case "downloaded":
      return t(
        "Restart the app to finish installing; if you don't restart now, it installs automatically when you quit.",
      );
    case "installing":
      return t("The app will quit and restart shortly. Please wait.");
    case "not-available":
      return t("Current version {version} is up to date.", { version: state.currentVersion });
    case "error":
      return t(
        "Check your network connection and try again, or download manually from the downloads page.",
      );
    case "unsupported":
      return state.reason || t("This version does not support automatic updates in the app.");
    default:
      return t("The app checks the update server on startup, or you can check manually now.");
  }
}

function progressText(state: UpdateState): string {
  if (state.status === "downloaded") {
    const size = state.total ?? state.transferred;
    return size != null
      ? t("Download complete · {size}", { size: formatBytes(size) })
      : t("Download complete");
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
  if (status === "available") return t("Download failed: ");
  if (status === "downloaded") return t("Install failed: ");
  return t("Update check failed: ");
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
      if (!result.ok) setActionError(result.error || t("Operation failed. Please try again later."));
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
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>
            {t("Failed to read version information: {error}", { error: loadError })}
          </div>
        </div>
      );
    }
    return (
      <div className="settings-loading">
        <Spinner size={16} />
        {t("Loading version information…")}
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
        <div className="field-label">{t("Current version")}</div>
        <div className="about-card">
          <span className="about-mark">
            <BrandMark size={20} />
          </span>
          <div className="about-info">
            <div className="about-name">ACP Remote</div>
            <div className="about-version">
              <span>{t("Version {version}", { version: state.currentVersion })}</span>
              {prerelease ? <span className="about-badge">{t("Pre-release")}</span> : null}
            </div>
          </div>
          <span className="about-platform">{platformLabel(state.platform)}</span>
        </div>
      </div>

      <div className="field">
        <div className="field-label">{t("Software updates")}</div>
        <div className={`update-card ${busy ? "busy" : ""}`} aria-busy={busy}>
          <div className="update-main">
            <span className={`update-icon ${statusTone(state)}`}>{statusIcon(state)}</span>
            <div className="update-info">
              <div className="update-title">{statusTitle(state)}</div>
              <div className="update-sub">{api.platform === "android" && state.status === "downloaded" ? t("Confirm installation in Android to finish updating.") : statusDetail(state)}</div>
            </div>
          </div>

          {showProgress ? (
            <div className={`update-progress ${state.status === "downloaded" ? "done" : ""}`}>
              <div
                className="update-progress-track"
                role="progressbar"
                aria-label={t("Update download progress")}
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
                {state.status !== "downloaded" && errorPrefix(state.status)}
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
                    {state.error ? t("Retry download") : t("Download update")}
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => void run("check", () => api.checkForUpdates())}
                    disabled={working}
                  >
                    <RefreshCw size={13} />
                    {t("Check for updates again")}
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
                  {api.platform === "android" ? t("Install update") : t("Restart and install now")}
                </button>
              ) : null}
              {state.status === "checking" || state.status === "downloading" || state.status === "installing" ? (
                <button type="button" className="btn sm" disabled>
                  <Spinner size={13} />
                  {state.status === "checking"
                    ? t("Checking…")
                    : state.status === "downloading"
                      ? t("Downloading…")
                      : t("Restarting…")}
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
                  {state.status === "error" ? t("Retry update check") : t("Check for updates")}
                </button>
              ) : null}
            </div>
          ) : null}

          {state.lastCheckedAt ? (
            <div className="update-meta">
              {t("Last checked: {time}", { time: formatCheckedAt(state.lastCheckedAt) })}
            </div>
          ) : null}
        </div>
      </div>

      <div className="field">
        <div className="field-hint">
          {t("If in-app updates are unavailable, you can download the installer manually from the downloads page.")}
        </div>
        <div>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => void api.openExternal(DOWNLOADS_URL)}
          >
            <ExternalLink size={13} />
            {t("Open downloads page")}
          </button>
        </div>
      </div>
    </>
  );
}
