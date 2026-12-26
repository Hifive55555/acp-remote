import {
  AlertTriangle,
  Check,
  Laptop,
  Link2,
  ScanSearch,
  ShieldCheck,
  Wifi,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createDemoBridge, type AcpRemoteBridge } from "../lib/bridge";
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
      return platform || "未知平台";
  }
}

function digitsOnly(value: string, max = 6): string {
  return value.replace(/[^0-9]/g, "").slice(0, max);
}

export function PeerSettingsPage({
  snapshot,
  api: apiProp,
}: {
  snapshot: AppSnapshot;
  api?: AcpRemoteBridge;
}) {
  const api = useMemo<AcpRemoteBridge>(
    () => apiProp ?? window.acpRemote ?? createDemoBridge(),
    [apiProp],
  );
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
  const [outgoing, setOutgoing] = useState<{ pairingId: string; peerName: string; address: string; port: number } | null>(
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
      if (!result.ok) setError(result.error || "操作失败");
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
      setError("本机显示名不能为空");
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
    if (res?.ok) setNotice("共享设置已保存");
  };

  const patchSettings = async (patch: Partial<PeerSettings>) => {
    const res = await run("settings", () => api.setPeerSettings(patch));
    if (res?.ok) setNotice("共享设置已保存");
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
    if (res?.ok) setNotice("已扫描局域网上的附近电脑");
  };

  const beginPair = async (address: string, port: number, fallbackName?: string) => {
    const trimmed = address.trim();
    if (!trimmed) {
      setError("请输入对方电脑的地址");
      return;
    }
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      setError("端口无效");
      return;
    }
    const res = await run(`pair:${trimmed}:${port}`, () => api.beginPeerPair({ address: trimmed, port }));
    if (res?.ok && res.pairingId) {
      const pairingId = res.pairingId;
      const peerName = res.peerName || fallbackName || trimmed;
      setOutgoing({ pairingId, peerName, address: trimmed, port });
      setCodeDrafts((prev) => ({ ...prev, [pairingId]: prev[pairingId] || "" }));
      setManualAddress("");
      setNotice(`正在与 ${peerName} 配对，请输入对方屏幕上显示的 6 位配对码`);
    }
  };

  const confirmPair = async (pairingId: string, peerName?: string) => {
    const code = (codeDrafts[pairingId] || "").trim();
    if (!/^\d{6}$/.test(code)) {
      setError("请输入对方屏幕上显示的 6 位配对码");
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
      const name = peerName || res.peerName || "对方电脑";
      if (res.connected) {
        setNotice(`已与 ${name} 完成配对并自动连接，共享工作区已同步`);
      } else {
        setNotice(
          `已与 ${name} 完成配对，但自动连接失败：${res.connectError || "未知错误"}；可点击左侧电脑图标重新连接`,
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
    if (res?.ok) setNotice(`已允许 ${peerName} 的配对请求，请让对方输入上方配对码完成配对`);
  };

  const rejectPairing = async (pairingId: string) => {
    const res = await run(`reject:${pairingId}`, () => api.rejectPeerPairing(pairingId));
    if (res?.ok) setNotice("已拒绝配对请求");
  };

  const connectPeer = async (peerId: string) => {
    const peer = peers.find((item) => item.id === peerId);
    const res = await run(`connect:${peerId}`, () => api.connectPeer(peerId));
    if (res?.ok) setNotice(`已连接到 ${peer?.name || "对方电脑"}`);
  };

  const pendingIncoming = pendingPeerPairings.filter((pairing) => pairing.direction === "incoming");
  const pendingOutgoing = pendingPeerPairings.filter((pairing) => pairing.direction === "outgoing");
  const localOutgoing =
    outgoing && !pendingOutgoing.some((pairing) => pairing.pairingId === outgoing.pairingId) ? outgoing : null;
  const pairingBusy = busyKey === "scan";
  const savingSettings = busyKey === "settings";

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

      {/* 共享设置 ----------------------------------------------------------- */}
      <div className="field">
        <div className="field-label">共享设置（本机）</div>
        <div className="peer-settings-box">
          <div className="toggle-row">
            <div className="toggle-info">
              <div className="toggle-title">允许被发现</div>
              <div className="toggle-sub">局域网内的其他电脑扫描时可以看到这台电脑</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={discoverable}
              aria-label="允许被发现"
              className={`switch ${discoverable ? "on" : ""}`}
              disabled={savingSettings}
              onClick={() => void toggleDiscoverable()}
            >
              <span />
            </button>
          </div>
          <div className="toggle-row">
            <div className="toggle-info">
              <div className="toggle-title">允许配对与连接（启动监听）</div>
              <div className="toggle-sub">
                允许其他电脑配对并连入本机，访问并自动同步这里共享的工作区与会话；关闭只影响别人访问本机，不影响本机访问其他电脑。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="允许配对与连接"
              className={`switch ${enabled ? "on" : ""}`}
              disabled={savingSettings}
              onClick={() => void toggleEnabled()}
            >
              <span />
            </button>
          </div>
          {enabled ? (
            <div className="field" style={{ marginTop: 2 }}>
              <div className="field-label">共享模式</div>
              <div className="segmented">
                <button
                  type="button"
                  className={shareMode === "read" ? "active" : ""}
                  disabled={savingSettings}
                  onClick={() => void chooseShareMode("read")}
                >
                  只读
                </button>
                <button
                  type="button"
                  className={shareMode === "continue" ? "active" : ""}
                  disabled={savingSettings}
                  onClick={() => void chooseShareMode("continue")}
                >
                  可继续
                </button>
              </div>
              <div className="field-hint">
                {shareMode === "read"
                  ? "对方只能查看工作区与会话记录，不能发送消息继续对话。"
                  : "对方可以附着共享工作区并发送消息继续对话；工具审批默认仍由本机确认。"}
              </div>
              <div className="field-hint">
                双方都开启「允许配对与连接」时，两个方向（我访问对方、对方访问我）会自动连接并自动同步对方共享的工作区与会话。
              </div>
            </div>
          ) : (
            <div className="field-hint">
              打开「允许配对与连接」后，其他电脑才能配对并连入本机，连接后自动同步这里的工作区与会话；这不影响本机扫描并访问其他已开启共享的电脑。只读 / 可继续可随时切换。
            </div>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: 10 }}>
            <div className="field">
              <label className="field-label" htmlFor="peer-name">
                本机显示名
              </label>
              <input
                id="peer-name"
                className="input"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如 我的电脑"
                maxLength={64}
                disabled={savingSettings}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="peer-port">
                监听端口
              </label>
              <input
                id="peer-port"
                className="input mono"
                value={peerSettings.port}
                readOnly
                disabled
                title="监听端口由控制器决定（默认 45872）"
              />
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "flex-end" }}>
            {name.trim() !== (peerSettings.name || "") ? (
              <span className="field-hint">显示名有未保存的修改</span>
            ) : null}
            <button
              className="btn primary sm"
              onClick={() => void saveSettings()}
              disabled={savingSettings || name.trim() === (peerSettings.name || "")}
            >
              {savingSettings ? <Spinner size={12} /> : null}
              保存显示名
            </button>
          </div>
        </div>
      </div>

      {/* 扫描附近电脑 ------------------------------------------------------- */}
      <div className="field">
        <div className="field-label" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span>扫描附近电脑</span>
          <button className="btn sm" onClick={() => void scan()} disabled={pairingBusy}>
            {pairingBusy ? <Spinner size={12} /> : <ScanSearch size={12} />}
            {pairingBusy ? "扫描中…" : "扫描"}
          </button>
        </div>
        {discoveredPeers.length === 0 ? (
          <div className="hint-box">
            还没有发现附近电脑。请确保对方已开启「允许被发现」，然后点击「扫描」；也可以直接在下方手动输入地址配对。
          </div>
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
                    <div className="profile-item-name">
                      {item.name}
                      <span className={`ws-badge ${item.paired ? "paired" : "unpaired"}`} style={{ marginLeft: 6 }}>
                        {item.paired ? "已配对" : "未配对"}
                      </span>
                    </div>
                    <div className="profile-item-sub">
                      {platformLabel(item.platform)}
                      {item.hostname ? ` · ${item.hostname}` : ""} · {item.address}:{item.port}
                    </div>
                  </div>
                  <button
                    className="btn sm"
                    disabled={busyKey !== null || (item.paired && (!pairedPeer || alreadyConnected))}
                    title={
                      item.paired
                        ? alreadyConnected
                          ? "已连接（本机可访问对方）"
                          : "已配对但当前本机未连接对方，点击重新连接"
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
                    {item.paired ? (alreadyConnected ? "已连接" : "连接") : "配对"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 手动连接 ----------------------------------------------------------- */}
      <div className="field">
        <div className="field-label">手动配对</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 110px auto", gap: 8 }}>
          <input
            className="input mono"
            value={manualAddress}
            onChange={(event) => setManualAddress(event.target.value)}
            placeholder="对方电脑的地址，例如 192.168.1.23"
            disabled={busyKey !== null}
            aria-label="对方电脑地址"
            onKeyDown={(event) => {
              if (event.key === "Enter") void beginPair(manualAddress, Number(manualPort) || 45872);
            }}
          />
          <input
            className="input mono"
            value={manualPort}
            onChange={(event) => setManualPort(digitsOnly(event.target.value, 5))}
            placeholder="45872"
            disabled={busyKey !== null}
            aria-label="对方电脑端口"
          />
          <button
            className="btn"
            disabled={busyKey !== null}
            onClick={() => void beginPair(manualAddress, Number(manualPort) || 45872)}
          >
            {busyKey?.startsWith("pair:") ? <Spinner size={12} /> : <Link2 size={12} />}
            配对
          </button>
        </div>
        <div className="field-hint">配对码会显示在对方电脑屏幕上，点击「配对」后在此输入 6 位配对码即可完成配对。</div>
      </div>

      {/* 配对请求 ----------------------------------------------------------- */}
      <div className="field">
        <div className="field-label">配对请求</div>
        {pendingIncoming.length === 0 && pendingOutgoing.length === 0 && !localOutgoing ? (
          <div className="hint-box">没有待处理的配对请求。</div>
        ) : (
          <div className="profile-list">
            {pendingIncoming.map((pairing) => (
              <div key={pairing.pairingId} className="profile-item peer-pairing-card">
                <span className="workspace-icon">
                  <Laptop size={14} />
                </span>
                <div className="profile-item-info">
                  <div className="profile-item-name">
                    {pairing.peerName || "未知电脑"}
                    <span className={`ws-badge ${pairing.approved ? "paired" : "pending"}`} style={{ marginLeft: 6 }}>
                      {pairing.approved ? "已允许" : "等待你确认"}
                    </span>
                  </div>
                  <div className="profile-item-sub">
                    请求配对 · {pairing.address}
                    {pairing.port ? `:${pairing.port}` : ""}
                  </div>
                  <div className="pairing-code-row">
                    <span className="pairing-code-label">配对码</span>
                    <span className="pairing-code">{pairing.code || "------"}</span>
                    <span className="field-hint">请把这 6 位配对码告诉对方，由对方输入</span>
                  </div>
                </div>
                <div className="peer-row-actions vertical">
                  <button
                    className="btn sm primary"
                    disabled={pairing.approved || busyKey !== null}
                    onClick={() => void approvePairing(pairing.pairingId, pairing.peerName || "对方电脑")}
                  >
                    {busyKey === `approve:${pairing.pairingId}` ? <Spinner size={12} /> : <Check size={12} />}
                    {pairing.approved ? "已允许" : "允许"}
                  </button>
                  <button
                    className="btn sm"
                    disabled={busyKey !== null}
                    onClick={() => void rejectPairing(pairing.pairingId)}
                  >
                    {busyKey === `reject:${pairing.pairingId}` ? <Spinner size={12} /> : <X size={12} />}
                    拒绝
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
                      <span className="ws-badge pending" style={{ marginLeft: 6 }}>
                        等待输入对方配对码
                      </span>
                    </div>
                    <div className="profile-item-sub">
                      已发起配对 · {pairing.address}
                      {pairing.port ? `:${pairing.port}` : ""}
                      {isLocal ? " · 等待对方确认" : ""}
                    </div>
                    <div className="pairing-code-row">
                      <input
                        className="input mono pairing-code-input"
                        value={draft}
                        onChange={(event) =>
                          setCodeDrafts((prev) => ({ ...prev, [pairing.pairingId]: digitsOnly(event.target.value) }))
                        }
                        placeholder="输入 6 位配对码"
                        inputMode="numeric"
                        maxLength={6}
                        aria-label="配对码"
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
                        确认配对
                      </button>
                    </div>
                  </div>
                  <div className="peer-row-actions vertical">
                    <button
                      className="btn sm"
                      disabled={busyKey !== null}
                      title="取消这次配对"
                      onClick={() => void cancelOutgoing(pairing.pairingId)}
                    >
                      {busyKey === `reject:${pairing.pairingId}` ? <Spinner size={12} /> : <X size={12} />}
                      取消
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="field-hint">对方发起配对后，配对码会显示在这里；本机点「允许」后，对方输入这 6 位配对码即可完成配对。</div>
      </div>

      <div className="field-hint">
        <ShieldCheck size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
        每台已配对电脑的连接方向、工具审批与取消配对，请点击左侧连接栏中该电脑的图标在悬浮窗口中设置；共享工作区与会话也会列在那里。
      </div>
      {!peerSettings.enabled ? (
        <div className="hint-box">
          当前本机未开启「允许配对与连接」，其他电脑无法连入本机；你仍然可以扫描并访问其他已开启共享的电脑。
        </div>
      ) : null}
    </>
  );
}
