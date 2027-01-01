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
      <div className="settings-rows">
        <div className="setting-row">
          <div className="setting-row-copy">
            <div className="setting-row-label">{t("Proxy mode")}</div>
          </div>
          <div className="setting-row-control">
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
          </div>
        </div>

        {mode === "manual" ? (
          <div className="setting-row">
            <div className="setting-row-copy">
              <div className="setting-row-label">{t("Proxy URL")}</div>
            </div>
            <div className="setting-row-control">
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
          </div>
        ) : null}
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

      <div className="settings-form-actions">
        <div className="settings-form-actions-control">
          <button
            type="button"
            className="btn primary sm"
            onClick={() => void save()}
            disabled={busy}
          >
            {busy ? <Spinner size={13} /> : <Check size={13} />}
            {busy ? t("Saving…") : t("Save proxy settings")}
          </button>
        </div>
      </div>
    </>
  );
}
