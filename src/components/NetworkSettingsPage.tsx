import { AlertTriangle, Check } from "lucide-react";
import { useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import type {
  AppSnapshot,
  NetworkProxyMode,
  NetworkProxySettings,
} from "../lib/types";
import { DEFAULT_NETWORK_PROXY } from "../lib/types";
import { Dropdown } from "./Dropdown";
import { Spinner } from "./ui";

function isHttpProxyUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

export function NetworkSettingsPage({
  snapshot,
  api,
}: {
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
}) {
  const initial: NetworkProxySettings = snapshot.networkProxy || DEFAULT_NETWORK_PROXY;
  const [mode, setMode] = useState<NetworkProxyMode>(initial.mode);
  const [url, setUrl] = useState(initial.url);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    if (busy) return;
    setError(null);
    setSaved(false);
    const trimmed = url.trim();
    if (mode === "manual") {
      if (!trimmed) {
        setError(t("Enter a proxy URL"));
        return;
      }
      if (!isHttpProxyUrl(trimmed)) {
        setError(t("Only http:// and https:// proxy URLs are supported"));
        return;
      }
    }
    setBusy(true);
    try {
      const result = await api.setNetworkProxy({ mode, url: trimmed });
      if (!result.ok) {
        setError(result.error || t("Failed to save proxy settings"));
        return;
      }
      if (result.networkProxy) {
        setMode(result.networkProxy.mode);
        setUrl(result.networkProxy.url);
      }
      setSaved(true);
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : t("Failed to save proxy settings"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="field">
        <div className="field-label">{t("Proxy mode")}</div>
        <Dropdown
          className="select"
          value={mode}
          onChange={(value) => {
            if (value === "system" || value === "manual" || value === "direct") {
              setMode(value);
              setSaved(false);
              setError(null);
            }
          }}
          ariaLabel={t("Proxy mode")}
          options={[
            { value: "system", label: t("Follow system") },
            { value: "manual", label: t("Manual proxy") },
            { value: "direct", label: t("Direct (no proxy)") },
          ]}
        />
        <div className="field-hint">
          {mode === "system"
            ? t(
                "Follow the HTTP(S) proxy from ACP Remote's launch environment; connect directly when none is set.",
              )
            : mode === "manual"
              ? t("Enter an http:// or https:// proxy URL. The host's NO_PROXY list is preserved.")
              : t("Connect directly without a proxy.")}
        </div>
      </div>

      {mode === "manual" ? (
        <div className="field">
          <div className="field-label">{t("Proxy URL")}</div>
          <input
            className="input mono"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              setSaved(false);
              setError(null);
            }}
            placeholder="http://127.0.0.1:7891"
            aria-label={t("Proxy URL")}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
          />
        </div>
      ) : null}

      <div className="field">
        <div className="field-hint">
          {t(
            "These settings apply to the plugin host and the local Host on this computer. Remote Hosts use their own network and proxy settings.",
          )}
        </div>
      </div>

      {error ? (
        <div className="banner error" role="alert">
          <AlertTriangle size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{error}</div>
        </div>
      ) : null}

      {saved ? (
        <div className="banner info" role="status">
          <Check size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>
            {t("Proxy settings saved. Restart ACP Remote to apply them.")}
          </div>
        </div>
      ) : null}

      <div className="field">
        <button
          type="button"
          className="btn primary sm"
          onClick={() => void save()}
          disabled={busy}
        >
          {busy ? <Spinner size={13} /> : <Check size={13} />}
          {busy ? t("Saving…") : t("Save proxy settings")}
        </button>
        <div className="field-hint">
          {t("Changes take effect after ACP Remote restarts.")}
        </div>
      </div>
    </>
  );
}
