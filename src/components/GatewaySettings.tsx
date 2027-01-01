import { readPreference, savePreference } from "../lib/preferences";
import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { AppSnapshot } from "../lib/types";
import { t } from "../lib/i18n";
import { Spinner } from "./ui";

type Status = Awaited<ReturnType<NonNullable<AcpRemoteBridge["peerGateway"]>>>;
const addressKey = "acp-remote-gateway";
const defaultAddress = "https://api.hi55555.cn/acp-peer";

export function GatewaySettings({ api, snapshot, pair, connect, pending }: {
  api: AcpRemoteBridge;
  snapshot: AppSnapshot;
  pair: (address: string, port: number, name: string) => Promise<void>;
  connect: (id: string) => Promise<void>;
  pending: boolean;
}) {
  const [address, setAddress] = useState(() => readPreference(addressKey) || defaultAddress);
  const [state, setState] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const gateway = api.peerGateway;
  useEffect(() => {
    if (!gateway || busy) return;
    let live = true;
    let timer: number;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const next = await gateway();
        if (!live) return;
        setState(next);
        if (next.active && next.address) setAddress(next.address);
      } catch (e) {
        if (live) setError(String(e));
      } finally {
        refreshing = false;
        if (live && !document.hidden) timer = window.setTimeout(refresh, 2000);
      }
    };
    const visibility = () => {
      clearTimeout(timer);
      if (!document.hidden) void refresh();
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [gateway, busy]);
  if (!gateway) return null;

  const toggle = async () => {
    setBusy(true);
    setError("");
    try {
      const next = await gateway(state?.active ? null : { address: address.trim() });
      if (next.error && !next.active) return setError(next.error);
      setState(next);
      if (next.active && next.address) savePreference(addressKey, next.address);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h3 className="settings-section-title">{t("Remote gateway")}</h3>
        <span className="settings-status" role="status">
          {state?.online ? t("Connected") : state?.active ? t("Connecting…") : t("Not connected")}
        </span>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="peer-gateway-address">
          {t("Gateway address")}
        </label>
        <input
          id="peer-gateway-address"
          className="input"
          aria-label={t("Gateway address")}
          inputMode="url"
          spellCheck={false}
          autoCapitalize="none"
          disabled={busy || state?.active}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setError("");
          }}
        />
      </div>
      <div className="settings-actions">
        <button
          className={state?.active ? "btn sm" : "btn primary sm"}
          disabled={busy || pending || !state || !address.trim()}
          onClick={() => void toggle()}
        >
          {busy && <Spinner />}
          {state?.active ? t("Disconnect gateway") : t("Connect gateway")}
        </button>
      </div>
      {error || state?.error ? (
        <div className="plugin-error" role="alert">
          {error || state?.error}
        </div>
      ) : null}
      {state?.online && !state.nodes.length ? (
        <div className="plugin-empty">{t("No other devices yet. Connect your computer to the same gateway.")}</div>
      ) : null}
      {state?.nodes?.map((n) => {
        const peer = snapshot.peers.find((p) => p.id === n.id);
        const pairing = snapshot.pendingPeerPairings.some(
          (p) => p.address === n.id + ".acp.invalid",
        );
        return (
          <div key={n.id} className="toggle-row">
            <div className="toggle-info">
              <div className="toggle-title">{n.name}</div>
              <div className="toggle-sub">
                {n.platform} · {n.id.slice(-6)}
              </div>
            </div>
            <button
              className="btn sm"
              disabled={!n.enabled || peer?.outgoing.online || pending || busy || pairing}
              onClick={() =>
                void (peer ? connect(n.id) : pair(n.id + ".acp.invalid", 45872, n.name))
              }
            >
              {peer?.outgoing.online
                ? t("Connected")
                : !n.enabled
                  ? t("Sharing off")
                  : pairing
                    ? t("Pairing…")
                    : peer
                      ? t("Connect")
                      : t("Pair")}
            </button>
          </div>
        );
      })}
    </section>
  );
}
