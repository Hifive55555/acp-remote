import {GatewaySettings} from "./GatewaySettings";
import {
  AlertTriangle,
  Check,
  Laptop,
  Link2,
  ScanSearch,
  Wifi,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import type { ActionResult, AppSnapshot, PeerSettings } from "../lib/types";
import { Spinner } from "./ui";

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
      return platform || t("Unknown platform");
  }
}

function digitsOnly(value: string, max = 6): string {
  return value.replace(/[^0-9]/g, "").slice(0, max);
}

export function PeerSettingsPage({
  snapshot,
  api,
  onDone,
}: {
  onDone: () => void;
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
}) {
  const android = api.platform === "android";
  const { peers, discoveredPeers, pendingPeerPairings, peerSettings } = snapshot;

  // 本机共享设置
  const [enabled, setEnabled] = useState(peerSettings.enabled);
  const [discoverable, setDiscoverable] = useState(peerSettings.discoverable);
  const [shareMode, setShareMode] = useState<"off" | "read" | "continue">(peerSettings.shareMode);
  const [name, setName] = useState(peerSettings.name);
  // 手动连接
  const [manualAddress, setManualAddress] = useState("");
  const [manualPort, setManualPort] = useState(String(peerSettings.port || 45872));
  // 配对码输入（key = pairingId）
  const [codeDrafts, setCodeDrafts] = useState<Record<string, string>>({});
  // beginPeerPair 刚成功、pendingPeerPairings 尚未推送时的本地占位项
  const [outgoing, setOutgoing] = useState<{
    pairingId: string;
    peerId?: string;
    deviceId?: string;
    peerName: string;
    address: string;
    port: number;
  } | null>(
    null,
  );

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(peerSettings.enabled);
    setDiscoverable(peerSettings.discoverable);
    setShareMode(peerSettings.shareMode === "off" && peerSettings.enabled ? "continue" : peerSettings.shareMode);
  }, [peerSettings.enabled, peerSettings.discoverable, peerSettings.shareMode]);

  useEffect(() => {
    setName(peerSettings.name);
  }, [peerSettings.name]);

  const run = async <T extends ActionResult>(key: string, fn: () => Promise<T>): Promise<T | null> => {
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      const result = await fn();
      if (!result.ok) setError(result.error || t("Operation failed"));
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusyKey(null);
    }
  };

  const saveSettings = async () => {
    if (!name.trim()) {
      setError(t("Display name cannot be empty"));
      return;
    }
    const res = await run("settings", () =>
      api.setPeerSettings({
        enabled,
        discoverable,
        shareMode,
        name: name.trim(),
      }),
    );
    if (res?.ok) setNotice(t("Sharing settings saved"));
  };

  const patchSettings = async (patch: Partial<PeerSettings>) => {
    const res = await run("settings", () => api.setPeerSettings(patch));
    if (res?.ok) setNotice(t("Sharing settings saved"));
    return res;
  };

  const toggleDiscoverable = async () => {
    if (discoverable) {
      await patchSettings({ discoverable: false });
      return;
    }
    await patchSettings({
      discoverable: true,
      enabled: true,
      ...(shareMode === "off" ? { shareMode: "continue" as const } : {}),
    });
  };

  const toggleEnabled = async () => {
    if (enabled) {
      await patchSettings({ enabled: false, discoverable: false });
      return;
    }
    await patchSettings({
      enabled: true,
      ...(shareMode === "off" ? { shareMode: "continue" as const } : {}),
    });
  };

  const chooseShareMode = async (mode: "read" | "continue") => {
    if (mode === shareMode) return;
    await patchSettings({ shareMode: mode });
  };

  const scan = async () => {
    const res = await run("scan", () => api.scanPeers());
    if (res?.ok) setNotice(t("Scanned for nearby computers on the local network"));
  };

  const beginPair = async (address: string, port: number, fallbackName?: string) => {
    const trimmed = address.trim();
    if (!trimmed) {
      setError(t("Enter the peer computer's address"));
      return;
    }
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      setError(t("Invalid port"));
      return;
    }
    const res = await run(`pair:${trimmed}:${port}`, () => api.beginPeerPair({ address: trimmed, port }));
    if (res?.ok && res.pairingId) {
      const pairingId = res.pairingId;
      const peerName = res.peerName || fallbackName || trimmed;
      setOutgoing({
        pairingId,
        peerId: res.peerId,
        deviceId: res.deviceId || res.peerId,
        peerName,
        address: trimmed,
        port,
      });
      setCodeDrafts((prev) => ({ ...prev, [pairingId]: prev[pairingId] || "" }));
      setManualAddress("");

    }
  };

  const confirmPair = async (pairingId: string, peerName?: string) => {
    const code = (codeDrafts[pairingId] || "").trim();
    if (!/^\d{6}$/.test(code)) {
      setError(t("Enter the 6-digit pairing code displayed on the other computer's screen"));
      return;
    }
    const res = await run(`confirm:${pairingId}`, () => api.confirmPeerPair({ pairingId, code }));
    if (res?.ok) {
      setCodeDrafts((prev) => {
        const next = { ...prev };
        delete next[pairingId];
        return next;
      });
      setOutgoing((prev) => (prev && prev.pairingId === pairingId ? null : prev));
      const name = peerName || res.peerName || t("Peer computer");
      if (res.connected) {
        setNotice(
          t("Paired with {name} and connected automatically. Shared workspaces are synced.", { name }),
        );
      } else {
        setNotice(
          t(
            "Paired with {name}, but automatic connection failed: {error}. Click the computer icon on the left to reconnect.",
            { name, error: res.connectError || t("Unknown error") },
          ),
        );
      }
    }
  };

  const cancelOutgoing = async (pairingId: string) => {
    const res = await run(`reject:${pairingId}`, () => api.rejectPeerPairing(pairingId));
    if (res?.ok || res === null) {
      setOutgoing((prev) => (prev && prev.pairingId === pairingId ? null : prev));
      setCodeDrafts((prev) => {
        const next = { ...prev };
        delete next[pairingId];
        return next;
      });
    }
  };

  const approvePairing = async (pairingId: string, peerName: string) => {
    const res = await run(`approve:${pairingId}`, () => api.approvePeerPairing(pairingId));
    if (res?.ok) {
      setNotice(
        t("Approved {name}'s pairing request. Ask the peer to enter the pairing code above to finish pairing.", {
          name: peerName,
        }),
      );
    }
  };

  const rejectPairing = async (pairingId: string) => {
    const res = await run(`reject:${pairingId}`, () => api.rejectPeerPairing(pairingId));
    if (res?.ok) setNotice(t("Pairing request rejected"));
  };

  const connectPeer = async (peerId: string) => {
    const peer = peers.find((item) => item.id === peerId);
    const res = await run(`connect:${peerId}`, () => api.connectPeer(peerId));
    if (res?.ok) setNotice(t("Connected to {name}", { name: peer?.name || t("Peer computer") }));
  };

  const pendingIncoming = pendingPeerPairings.filter((pairing) => pairing.direction === "incoming");
  const pendingOutgoing = pendingPeerPairings.filter((pairing) => pairing.direction === "outgoing");
  useEffect(() => {
    // Once the controller has published this request, let it handle expiry and rejection.
    if (outgoing && pendingPeerPairings.some(p => p.pairingId === outgoing.pairingId)) setOutgoing(null);
  }, [outgoing, pendingPeerPairings]);
  const localOutgoing =
    outgoing && !pendingOutgoing.some((pairing) => pairing.pairingId === outgoing.pairingId) ? outgoing : null;
  const pairingBusy = busyKey === "scan";
  useEffect(() => {
    if (android && (error || notice)) document.querySelector(".settings-pane-body")?.scrollTo(0, 0);
  }, [android, error, notice]);
  const savingSettings = busyKey === "settings";
  const activePairingId = pendingIncoming[0]?.pairingId ?? pendingOutgoing[0]?.pairingId ?? localOutgoing?.pairingId;
  useEffect(() => {
    if (!activePairingId) return;
    const frame = requestAnimationFrame(() => document.querySelector(".peer-pairing-card")?.scrollIntoView({ block: "center" }));
    return () => cancelAnimationFrame(frame);
  }, [activePairingId]);

  const sharing = (
      <section className="settings-section">
        <h3 className="settings-section-title">{t("Sharing settings (this computer)")}</h3>
        <div className="peer-settings-box">
          <div className="toggle-row">
            <div className="toggle-info">
              <div className="toggle-title">{t("Allow discovery")}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={discoverable}
              aria-label={t("Allow discovery")}
              className={`switch ${discoverable ? "on" : ""}`}
              disabled={savingSettings}
              onClick={() => void toggleDiscoverable()}
            >
              <span />
            </button>
          </div>
          <div className="toggle-row">
            <div className="toggle-info">
              <div className="toggle-title">{t("Allow pairing and connections")}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label={t("Allow pairing and connections")}
              className={`switch ${enabled ? "on" : ""}`}
              disabled={savingSettings}
              onClick={() => void toggleEnabled()}
            >
              <span />
            </button>
          </div>
          {enabled ? (
            <div className="setting-row">
              <div className="setting-row-copy">
                <div className="setting-row-label">{t("Share mode")}</div>
              </div>
              <div className="setting-row-control">
                <div className="segmented">
                  <button
                    type="button"
                    className={shareMode === "read" ? "active" : ""}
                    disabled={savingSettings}
                    onClick={() => void chooseShareMode("read")}
                  >
                    {t("Read-only")}
                  </button>
                  <button
                    type="button"
                    className={shareMode === "continue" ? "active" : ""}
                    disabled={savingSettings}
                    onClick={() => void chooseShareMode("continue")}
                  >
                    {t("Continue")}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: 10 }}>
            <div className="field">
              <label className="field-label" htmlFor="peer-name">
                {t("This computer's display name")}
              </label>
              <input
                id="peer-name"
                className="input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("e.g. My computer")}
                maxLength={64}
                disabled={savingSettings}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="peer-port">
                {t("Listening port")}
              </label>
              <input
                id="peer-port"
                className="input mono"
                value={peerSettings.port}
                readOnly
                disabled
                data-tooltip={t("The listening port is determined by the controller (default 45872)")}
              />
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "flex-end" }}>
            <button
              className="btn primary sm"
              onClick={() => void saveSettings()}
              disabled={savingSettings || name.trim() === (peerSettings.name || "")}
            >
              {savingSettings ? <Spinner size={12} /> : null}
              {t("Save display name")}
            </button>
          </div>
        </div>
      </section>
  );

  return (
    <>
      {error ? (
        <div className="banner error" role="alert">
          <AlertTriangle size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{error}</div>
        </div>
      ) : null}
      {notice ? (
        <div className="banner info" role="status">
          <Check size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{notice}</div>
        </div>
      ) : null}

      {android && peers.some(p => p.outgoing.online) && (
        <button className="btn primary" onClick={onDone}>{t("Back to conversations")}</button>
      )}
      {android && peers.some(p => !p.outgoing.online) && (
        <div className="field paired-phones">
          <div className="field-label">{t("Paired computers")}</div>
          {peers.filter(p => !p.outgoing.online).map(p => (
            <div key={p.id} className="toggle-row">
              <div className="toggle-info">{p.name}
                <div className="toggle-sub mono">{t("Device ID: {id}", { id: p.deviceId || p.id })}</div>
                {p.outgoing.address.endsWith(".acp.invalid") && <div className="toggle-sub">{t("Connect the gateway first")}</div>}
              </div>
              <button className="btn" disabled={busyKey !== null || p.outgoing.syncing} onClick={() => void connectPeer(p.id)}>
                {busyKey === "connect:" + p.id ? <Spinner /> : null}{t("Connect")}
              </button>
            </div>
          ))}
        </div>
      )}
      <GatewaySettings api={api} snapshot={snapshot} pair={beginPair} connect={connectPeer} pending={busyKey !== null} />
      {!android && sharing}
      {/* 扫描附近电脑 ------------------------------------------------------- */}
      <section className="settings-section">
        <div className="settings-section-head">
          <h3 className="settings-section-title">{t("Scan for nearby computers")}</h3>
          <button className="btn sm" onClick={() => void scan()} disabled={pairingBusy}>
            {pairingBusy ? <Spinner size={12} /> : <ScanSearch size={12} />}
            {pairingBusy ? t("Scanning…") : t("Scan")}
          </button>
        </div>
        {discoveredPeers.length === 0 ? (
          <div className="plugin-empty">{t("No nearby computers found yet.")}</div>
        ) : (
          <div className="profile-list">
            {discoveredPeers.map((item) => {
              const bkey = `pair:${item.address}:${item.port}`;
              const pairedPeer = item.paired ? peers.find((peer) => peer.id === item.peerId) : null;
              const ckey = pairedPeer ? `connect:${pairedPeer.id}` : "";
              const alreadyConnected = Boolean(pairedPeer?.outgoing.online);
              const busy = busyKey === bkey || (ckey !== "" && busyKey === ckey);
              return (
                <div key={`${item.peerId}:${item.address}:${item.port}`} className="profile-item">
                  <span className="workspace-icon">
                    <Laptop size={14} />
                  </span>
                  <div className="profile-item-info">
                    <div className="profile-item-name">{item.name}</div>
                    <div className="profile-item-sub">
                      {item.paired ? t("Paired") : t("Unpaired")} · {platformLabel(item.platform)}
                      {item.hostname ? ` · ${item.hostname}` : ""} · {item.address}:{item.port}
                    </div>
                    <div className="profile-item-sub mono">
                      {t("Device ID: {id}", { id: item.deviceId || item.peerId })}
                    </div>
                  </div>
                  <button
                    className="btn sm"
                    disabled={busyKey !== null || (item.paired && (!pairedPeer || alreadyConnected))}
                    data-tooltip={
                      item.paired
                        ? alreadyConnected
                          ? t("Connected (this computer can access the peer)")
                          : t("Paired, but this computer is not currently connected to the peer. Click to reconnect.")
                        : undefined
                    }
                    onClick={() => {
                      if (item.paired) {
                        if (pairedPeer && !pairedPeer.outgoing.online) void connectPeer(pairedPeer.id);
                      } else {
                        void beginPair(item.address, item.port, item.name);
                      }
                    }}
                  >
                    {busy ? (
                      <Spinner size={12} />
                    ) : item.paired ? (
                      alreadyConnected ? (
                        <Check size={12} />
                      ) : (
                        <Wifi size={12} />
                      )
                    ) : (
                      <Link2 size={12} />
                    )}
                    {item.paired ? (alreadyConnected ? t("Connected") : t("Connect")) : t("Pair")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 手动连接 ----------------------------------------------------------- */}
      <section className="settings-section">
        <h3 className="settings-section-title">{t("Manual pairing")}</h3>
        <div className="manual-pair" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 90px auto", gap: 8 }}>
          <input
            className="input mono"
            autoCapitalize="none"
            spellCheck={false}
            value={manualAddress}
            onChange={(event) => setManualAddress(event.target.value)}
            placeholder={t("Peer computer address, e.g. 192.168.1.23")}
            disabled={busyKey !== null}
            aria-label={t("Peer computer address")}
            onKeyDown={(event) => {
              if (event.key === "Enter") void beginPair(manualAddress, Number(manualPort) || 45872);
            }}
          />
          <input
            className="input mono"
            inputMode="numeric"
            value={manualPort}
            onChange={(event) => setManualPort(digitsOnly(event.target.value, 5))}
            placeholder="45872"
            disabled={busyKey !== null}
            aria-label={t("Peer computer port")}
          />
          <button
            className="btn"
            disabled={busyKey !== null}
            onClick={() => void beginPair(manualAddress, Number(manualPort) || 45872)}
          >
            {busyKey?.startsWith("pair:") ? <Spinner size={12} /> : <Link2 size={12} />}
            {t("Pair")}
          </button>
        </div>
      </section>

      {android && <details className="phone-sharing"><summary>{t("Phone name and incoming connections")}</summary>{sharing}</details>}
      {/* 配对请求 ----------------------------------------------------------- */}
      {(!android || activePairingId) && <section className="settings-section pairing-requests">
        <h3 className="settings-section-title">{t("Pairing requests")}</h3>
        {pendingIncoming.length === 0 && pendingOutgoing.length === 0 && !localOutgoing ? (
          <div className="plugin-empty">{t("No pending pairing requests.")}</div>
        ) : (
          <div className="profile-list">
            {pendingIncoming.map((pairing) => (
              <div key={pairing.pairingId} className="profile-item peer-pairing-card">
                <span className="workspace-icon">
                  <Laptop size={14} />
                </span>
                <div className="profile-item-info">
                  <div className="profile-item-name">
                    {pairing.peerName || t("Unknown computer")}
                  </div>
                  <div className="profile-item-sub">
                    {t("Pairing request · {address}", {
                      address: `${pairing.address}${pairing.port ? `:${pairing.port}` : ""}`,
                    })}
                    {` · ${pairing.approved ? t("Approved") : t("Waiting for your approval")}`}
                  </div>
                  {(pairing.deviceId || pairing.peerId) && (
                    <div className="profile-item-sub mono">
                      {t("Device ID: {id}", { id: pairing.deviceId || pairing.peerId })}
                    </div>
                  )}
                  <div className="pairing-code-row">
                    <span className="pairing-code-label">{t("Pairing code")}</span>
                    <span className="pairing-code">{pairing.approved ? pairing.code : "------"}</span>
                  </div>
                </div>
                <div className="peer-row-actions vertical">
                  <button
                    className="btn sm primary"
                    disabled={pairing.approved || busyKey !== null}
                    onClick={() =>
                      void approvePairing(pairing.pairingId, pairing.peerName || t("Peer computer"))
                    }
                  >
                    {busyKey === `approve:${pairing.pairingId}` ? <Spinner size={12} /> : <Check size={12} />}
                    {pairing.approved ? t("Approved") : t("Allow")}
                  </button>
                  <button
                    className="btn sm"
                    disabled={busyKey !== null}
                    onClick={() => void rejectPairing(pairing.pairingId)}
                  >
                    {busyKey === `reject:${pairing.pairingId}` ? <Spinner size={12} /> : <X size={12} />}
                    {t("Reject")}
                  </button>
                </div>
              </div>
            ))}
            {[...pendingOutgoing, ...(localOutgoing ? [localOutgoing] : [])].map((pairing) => {
              const isLocal = localOutgoing?.pairingId === pairing.pairingId;
              const peerName = pairing.peerName || pairing.address;
              const draft = codeDrafts[pairing.pairingId] || "";
              const confirmKey = `confirm:${pairing.pairingId}`;
              return (
                <div key={pairing.pairingId} className="profile-item peer-pairing-card">
                  <span className="workspace-icon">
                    <Laptop size={14} />
                  </span>
                  <div className="profile-item-info">
                    <div className="profile-item-name">
                      {peerName}
                    </div>
                    <div className="profile-item-sub">
                      {t("Pairing started · {address}", {
                        address: `${pairing.address}${pairing.port ? `:${pairing.port}` : ""}`,
                      })}
                      {` · ${t("Waiting for the peer's pairing code")}`}
                      {isLocal ? ` · ${t("Waiting for the peer to confirm")}` : ""}
                    </div>
                    {(pairing.deviceId || pairing.peerId) && (
                      <div className="profile-item-sub mono">
                        {t("Device ID: {id}", { id: pairing.deviceId || pairing.peerId })}
                      </div>
                    )}
                    <div className="pairing-code-row">
                      <input
                        className="input mono pairing-code-input"
                        value={draft}
                        onChange={(event) =>
                          setCodeDrafts((prev) => ({ ...prev, [pairing.pairingId]: digitsOnly(event.target.value) }))
                        }
                        placeholder={t("Enter 6-digit pairing code")}
                        autoComplete="one-time-code"
                        inputMode="numeric"
                        aria-label={t("Pairing code")}
                        disabled={busyKey !== null}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") void confirmPair(pairing.pairingId, peerName);
                        }}
                      />
                      <button
                        className="btn sm primary"
                        disabled={busyKey !== null || draft.length !== 6}
                        onClick={() => void confirmPair(pairing.pairingId, peerName)}
                      >
                        {busyKey === confirmKey ? <Spinner size={12} /> : <Check size={12} />}
                        {t("Confirm pairing")}
                      </button>
                    </div>
                  </div>
                  <div className="peer-row-actions vertical">
                    <button
                      className="btn sm"
                      disabled={busyKey !== null}
                      data-tooltip={t("Cancel this pairing")}
                      onClick={() => void cancelOutgoing(pairing.pairingId)}
                    >
                      {busyKey === `reject:${pairing.pairingId}` ? <Spinner size={12} /> : <X size={12} />}
                      {t("Cancel")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>}
    </>
  );
}
