import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Laptop,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Unlink,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createDemoBridge, type AcpRemoteBridge } from "../lib/bridge";
import type { ActionResult, AppSnapshot, PeerInfo, PeerSettings } from "../lib/types";
import { Modal, Spinner } from "./ui";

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

export function PeersModal({
  open,
  snapshot,
  onClose,
  onCreated,
  api: apiProp,
}: {
  open: boolean;
  snapshot: AppSnapshot;
  onClose: () => void;
  onCreated?: (conversationId: string) => void;
  api?: AcpRemoteBridge;
}) {
  const api = useMemo<AcpRemoteBridge>(
    () => apiProp ?? window.acpRemote ?? createDemoBridge(),
    [apiProp],
  );
  const { peers, discoveredPeers, pendingPeerPairings, peerSettings } = snapshot;

  // 共享设置表单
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
  // 已配对 peer 的新建共享会话表单
  const [createFor, setCreateFor] = useState<string | null>(null);
  const [createWorkspace, setCreateWorkspace] = useState("");
  const [createHarness, setCreateHarness] = useState("");
  const [createTitle, setCreateTitle] = useState("");

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    setBusyKey(null);
    setOutgoing(null);
    setCodeDrafts({});
    setCreateFor(null);
    setManualAddress("");
    setManualPort(String(peerSettings.port || 45872));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setEnabled(peerSettings.enabled);
    setDiscoverable(peerSettings.discoverable);
    // Listening implies sharing (the store normalizes enabled+off to
    // "continue"); keep the form consistent if an older snapshot says "off".
    setShareMode(peerSettings.shareMode === "off" && peerSettings.enabled ? "continue" : peerSettings.shareMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, peerSettings.enabled, peerSettings.discoverable, peerSettings.shareMode]);

  useEffect(() => {
    if (!open) return;
    setName(peerSettings.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, peerSettings.name]);

  if (!open) return null;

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

  // Toggles and share mode save immediately, so turning on sharing is one
  // click rather than "toggle + pick mode + save".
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
    // Discovery is answered by the peer listener, and listening shares the
    // workspaces; turning discovery on enables both in one step.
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
          `已与 ${name} 完成配对，但自动连接失败：${res.connectError || "未知错误"}；可在下方点“重新连接”`,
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

  const connectPeer = async (peer: PeerInfo) => {
    const res = await run(`connect:${peer.id}`, () => api.connectPeer(peer.id));
    if (res?.ok) setNotice(`已连接到 ${peer.name}`);
  };

  const disconnectPeer = async (peer: PeerInfo) => {
    const res = await run(`disconnect:${peer.id}`, () => api.disconnectPeer(peer.id));
    if (res?.ok) {
      setNotice(`已断开对 ${peer.name} 的访问；该方向自动重连已暂停，点「重新连接」或重启应用后恢复`);
    }
  };

  const disconnectIncomingPeer = async (peer: PeerInfo) => {
    const res = await run(`disconnect-in:${peer.id}`, () => api.disconnectIncomingPeer(peer.id));
    if (res?.ok) {
      setNotice(`已断开 ${peer.name} 对本机的访问；对方自动回连已暂停，点「重新连接」或重启应用后恢复`);
    }
  };

  const reconnectIncomingPeer = async (peer: PeerInfo) => {
    const res = await run(`reconnect-in:${peer.id}`, () => api.reconnectIncomingPeer(peer.id));
    if (res?.ok) {
      if (res.connected === false) {
        setError(`已请求 ${peer.name} 重新连入本机，但对方尚未连回；请确认对方在线并已开启「允许配对与连接」`);
      } else {
        setNotice(`已重新连接 ${peer.name} 访问本机`);
      }
    }
  };

  const unpairPeer = async (peer: PeerInfo) => {
    if (!window.confirm(`取消与「${peer.name}」的配对？已打开的共享会话将无法继续使用。`)) return;
    const res = await run(`unpair:${peer.id}`, () => api.unpairPeer(peer.id));
    if (res?.ok) setNotice(`已取消与 ${peer.name} 的配对`);
  };

  const toggleApprove = async (peer: PeerInfo) => {
    const next = peer.incoming.approve === "peer" ? "owner" : "peer";
    const res = await run(`approve-${peer.id}`, () => api.setPeerApprove(peer.id, next));
    if (res?.ok) {
      setNotice(
        next === "peer"
          ? `已允许 ${peer.name} 访问本机时确认工具审批`
          : `已改回由本机确认 ${peer.name} 访问本机时的工具审批`,
      );
    }
  };

  const openCreateFor = (peer: PeerInfo) => {
    if (createFor === peer.id) {
      setCreateFor(null);
      return;
    }
    if (!peer.outgoing.online) {
      setError("当前未连接对方，重新连接后才能新建共享会话");
      return;
    }
    const workspaces = peer.outgoing.workspaces;
    const availableHarnesses = peer.outgoing.harnesses.filter((h) => h.available);
    setCreateFor(peer.id);
    setCreateWorkspace(workspaces[0]?.id || "");
    setCreateHarness(availableHarnesses[0]?.id || "");
    setCreateTitle("");
    setError(null);
  };

  const createShared = async (peer: PeerInfo) => {
    if (!createWorkspace) {
      setError("请选择要附着的共享工作区");
      return;
    }
    const res = await run(`create:${peer.id}`, () =>
      api.createSharedConversation({
        peerId: peer.id,
        workspaceId: createWorkspace,
        harnessId: createHarness || undefined,
        title: createTitle.trim() || undefined,
      }),
    );
    if (res?.ok && res.conversationId) {
      setCreateFor(null);
      setNotice(`已在 ${peer.name} 上创建共享会话`);
      onCreated?.(res.conversationId);
      onClose();
    }
  };

  const pendingIncoming = pendingPeerPairings.filter((pairing) => pairing.direction === "incoming");
  const pendingOutgoing = pendingPeerPairings.filter((pairing) => pairing.direction === "outgoing");
  const localOutgoing =
    outgoing && !pendingOutgoing.some((pairing) => pairing.pairingId === outgoing.pairingId) ? outgoing : null;
  const pairingBusy = busyKey === "scan";
  const savingSettings = busyKey === "settings";

  return (
    <Modal
      title="附近电脑与共享"
      subtitle="局域网双向对等协同：两台电脑可同时互相访问对方共享的工作区与会话，会话仍在对方电脑上执行，不复制文件"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button className="btn" onClick={() => void scan()} disabled={pairingBusy}>
            {pairingBusy ? <Spinner size={13} /> : <RefreshCw size={13} />}
            刷新
          </button>
        </>
      }
    >
      {error ? (
        <div className="banner error">
          <AlertTriangle size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{error}</div>
        </div>
      ) : null}
      {notice ? (
        <div className="banner info">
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
                双方都开启「允许配对与连接」时，两个方向（我访问对方、对方访问我）会自动连接并自动同步对方共享的工作区与会话，无需逐个选择或手动同步。
              </div>
              <div className="field-hint">
                手动「断开」只切断对应方向，并暂停该方向的自动重连；点「重新连接」或重启应用后恢复。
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
                        if (pairedPeer && !pairedPeer.outgoing.online) void connectPeer(pairedPeer);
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

      {/* 已配对的电脑 ------------------------------------------------------- */}
      <div className="field">
        <div className="field-label">已配对的电脑</div>
        {peers.length === 0 ? (
          <div className="hint-box">还没有配对的电脑。扫描附近电脑或手动输入地址开始配对。</div>
        ) : (
          <div className="profile-list">
            {peers.map((peer) => {
              const out = peer.outgoing;
              const inc = peer.incoming;
              const workspaces = out.workspaces;
              const availableHarnesses = out.harnesses.filter((h) => h.available);
              const creating = createFor === peer.id;
              const outgoingStatus = out.syncing ? "同步中…" : out.online ? "在线" : out.paused ? "已断开" : "离线";
              const outgoingBadge = out.syncing
                ? "pending"
                : out.online
                  ? "paired"
                  : out.paused
                    ? "pending"
                    : "offline";
              const incomingApproveTitle =
                inc.approve === "peer"
                  ? "控制对方访问本机时是否允许对方代为确认工具审批（默认由我确认）；当前对方可直接确认，点击改回由本机确认"
                  : "控制对方访问本机时是否允许对方代为确认工具审批（默认由我确认）；当前由本机确认，点击改为允许对方确认";
              return (
                <div key={peer.id} className={`profile-item peer-card ${peer.online ? "online" : ""}`}>
                  <div className="peer-card-main">
                    <span className="workspace-icon">
                      {peer.online ? <Wifi size={14} /> : <WifiOff size={14} />}
                    </span>
                    <div className="profile-item-info">
                      <div className="profile-item-name">
                        {peer.name}
                        <span className={`ws-badge ${peer.online ? "paired" : "offline"}`} style={{ marginLeft: 6 }}>
                          {peer.online ? "已连接" : "未连接"}
                        </span>
                      </div>
                      <div className="profile-item-sub">{platformLabel(peer.platform)}</div>
                    </div>
                  </div>

                  {/* 我访问对方（本机 PeerClient → 对方 PeerServer） */}
                  <div className={`peer-direction ${out.online ? "online" : ""}`}>
                    <div className="peer-direction-head">
                      <span className="peer-direction-title">
                        <Laptop size={12} />
                        我访问对方
                      </span>
                      <span className={`ws-badge ${outgoingBadge}`}>{outgoingStatus}</span>
                      {out.online ? (
                        <>
                          <span
                            className={`ws-badge ${out.shareMode === "read" ? "readonly" : out.shareMode === "continue" ? "continue" : "offline"}`}
                            title="对方设置的共享权限：只读 / 可继续"
                          >
                            {out.shareMode === "read" ? "只读" : out.shareMode === "continue" ? "可继续" : "未共享"}
                          </span>
                          <span
                            className={`ws-badge ${out.approve === "peer" ? "approve" : ""}`}
                            title="由对方电脑的「对方访问我」审批设置决定：本机可代对方审批工具，或由对方确认"
                          >
                            {out.approve === "peer" ? "本机可审批工具" : "审批由对方确认"}
                          </span>
                        </>
                      ) : null}
                      <span className="peer-direction-actions">
                        {out.online ? (
                          <>
                            <button
                              className="btn sm"
                              disabled={busyKey !== null}
                              title="只断开「我访问对方」这个方向；自动重连会暂停，点「重新连接」或重启应用后恢复"
                              onClick={() => void disconnectPeer(peer)}
                            >
                              {busyKey === `disconnect:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
                              断开
                            </button>
                            <button
                              className="btn sm"
                              disabled={busyKey !== null}
                              title="可选：在对方的共享工作区里新建一个对话（已有工作区与会话会自动同步，无需手动选择）"
                              onClick={() => openCreateFor(peer)}
                            >
                              {creating ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                              <Plus size={12} />
                              新建共享会话
                            </button>
                          </>
                        ) : (
                          <button
                            className="btn sm primary"
                            disabled={busyKey !== null}
                            title="配对后会自动连接；对方稍后上线或断线后可点此重连"
                            onClick={() => void connectPeer(peer)}
                          >
                            {busyKey === `connect:${peer.id}` ? <Spinner size={12} /> : <Wifi size={12} />}
                            重新连接
                          </button>
                        )}
                      </span>
                    </div>
                    <div className="peer-direction-sub">
                      <span className="mono">
                        {out.address}
                        {out.port ? `:${out.port}` : ""}
                      </span>
                      {out.online && out.hostName ? ` · Host ${out.hostName}` : ""}
                      {out.online ? ` · ${availableHarnesses.length}/${out.harnesses.length} 个 Harness 可用` : ""}
                      {out.online && out.shareMode === "off" ? " · 对方未共享工作区" : ""}
                    </div>
                    {out.error ? (
                      <div className="peer-hint error">
                        <AlertTriangle size={11} />
                        <span>{out.error}</span>
                      </div>
                    ) : null}
                    {!out.online && out.paused ? (
                      <div className="peer-hint warn">
                        <Unlink size={11} />
                        <span>
                          自动重连已暂停：手动断开或对方要求断开后不会自动回连，点「重新连接」或重启应用后恢复。
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* 对方访问我（对方 PeerClient → 本机 PeerServer） */}
                  <div className={`peer-direction ${inc.online ? "online" : ""}`}>
                    <div className="peer-direction-head">
                      <span className="peer-direction-title">
                        <ShieldCheck size={12} />
                        对方访问我
                      </span>
                      <span className={`ws-badge ${inc.online ? "paired" : "offline"}`}>
                        {inc.online ? "在线" : "离线"}
                      </span>
                      <span className="peer-direction-actions">
                        <button
                          className="btn sm"
                          disabled={busyKey !== null}
                          title={incomingApproveTitle}
                          onClick={() => void toggleApprove(peer)}
                        >
                          {busyKey === `approve-${peer.id}` ? <Spinner size={12} /> : <ShieldCheck size={12} />}
                          {inc.approve === "peer" ? "对方可审批工具" : "由我确认工具"}
                        </button>
                        {inc.online ? (
                          <button
                            className="btn sm"
                            disabled={busyKey !== null}
                            title="只断开「对方访问我」这个方向；对方自动回连会暂停，点「重新连接」或重启应用后恢复"
                            onClick={() => void disconnectIncomingPeer(peer)}
                          >
                            {busyKey === `disconnect-in:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
                            断开
                          </button>
                        ) : (
                          <button
                            className="btn sm primary"
                            disabled={busyKey !== null}
                            title="重新建立对方到本机的连接：需对方在线并已开启「允许配对与连接」"
                            onClick={() => void reconnectIncomingPeer(peer)}
                          >
                            {busyKey === `reconnect-in:${peer.id}` ? <Spinner size={12} /> : <Wifi size={12} />}
                            重新连接
                          </button>
                        )}
                      </span>
                    </div>
                    <div className="peer-direction-sub">
                      {inc.online ? (
                        <>
                          来源 <span className="mono">{inc.address || "局域网"}</span>
                          {" · 本机共享："}
                          {peerSettings.shareMode === "read"
                            ? "只读"
                            : peerSettings.shareMode === "continue"
                              ? "可继续"
                              : "未共享"}
                        </>
                      ) : (
                        "对方尚未连入本机；双方都开启「允许配对与连接」后会自动连入并同步本机共享的工作区。"
                      )}
                    </div>
                  </div>

                  <div className="peer-card-actions">
                    <button
                      className="btn sm danger"
                      disabled={busyKey !== null}
                      onClick={() => void unpairPeer(peer)}
                    >
                      {busyKey === `unpair:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
                      取消配对
                    </button>
                  </div>
                  {creating ? (
                    <div className="peer-create-box">
                      {!out.online ? (
                        <div className="hint-box" style={{ marginBottom: 8 }}>
                          {peer.name} 当前未连接（「我访问对方」离线），重新连接后才能查看共享工作区并创建共享会话。
                        </div>
                      ) : null}
                      <div className="field">
                        <label className="field-label" htmlFor={`ws-${peer.id}`}>
                          共享工作区
                        </label>
                        {workspaces.length === 0 ? (
                          <div className="hint-box">
                            {out.online
                              ? "对方还没有共享任何工作区（或正在加载）。请对方在「共享设置」中打开「允许配对与连接」并选择只读/可继续。"
                              : "重新连接后加载工作区"}
                          </div>
                        ) : (
                          <select
                            id={`ws-${peer.id}`}
                            className="select"
                            value={createWorkspace}
                            onChange={(event) => setCreateWorkspace(event.target.value)}
                            disabled={busyKey !== null}
                          >
                            {workspaces.map((workspace) => (
                              <option key={workspace.id} value={workspace.id}>
                                {workspace.name} · {workspace.path}
                                {workspace.conversationCount ? `（${workspace.conversationCount} 个会话）` : ""}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                        <div className="field">
                          <label className="field-label" htmlFor={`harness-${peer.id}`}>
                            对方电脑上的 Harness
                          </label>
                          {availableHarnesses.length === 0 ? (
                            <div className="hint-box">
                              {out.online
                                ? "对方电脑上没有可用的 Harness，将尝试使用对方默认配置。"
                                : "重新连接后加载 Harness"}
                            </div>
                          ) : (
                            <select
                              id={`harness-${peer.id}`}
                              className="select"
                              value={createHarness}
                              onChange={(event) => setCreateHarness(event.target.value)}
                              disabled={busyKey !== null}
                            >
                              {availableHarnesses.map((harness) => (
                                <option key={harness.id} value={harness.id}>
                                  {harness.name}（{harness.kind}）
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                        <div className="field">
                          <label className="field-label" htmlFor={`title-${peer.id}`}>
                            会话标题 <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>（可选）</span>
                          </label>
                          <input
                            id={`title-${peer.id}`}
                            className="input"
                            value={createTitle}
                            onChange={(event) => setCreateTitle(event.target.value)}
                            placeholder="默认使用工作区名称"
                            disabled={busyKey !== null}
                          />
                        </div>
                      </div>
                      <div className="peer-create-foot">
                        <span className="field-hint">
                          <FolderOpen size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                          会话在对方电脑上执行，文件与记录都留在对方电脑，本机只附着查看与继续。
                        </span>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button className="btn sm" onClick={() => setCreateFor(null)} disabled={busyKey !== null}>
                            取消
                          </button>
                          <button
                            className="btn sm primary"
                            disabled={busyKey !== null || !out.online || !createWorkspace || workspaces.length === 0}
                            onClick={() => void createShared(peer)}
                          >
                            {busyKey === `create:${peer.id}` ? <Spinner size={12} /> : <Plus size={12} />}
                            创建并打开
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        <div className="field-hint">
          <Wifi size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
          配对完成即自动连接；双方都开启「允许配对与连接」时两个方向都会自动连接，并自动同步对方共享的工作区与会话到左侧「共享工作区」，无需逐个手动同步。断线或对方稍后上线时可点「重新连接」。
        </div>
        <div className="field-hint">
          <ShieldCheck size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
          「我访问对方」的审批方式由对方电脑的审批设置决定（本机只读）：本机可代对方审批工具，或审批由对方确认。「对方访问我」默认由本机确认工具审批；切换为「对方可审批工具」后，对方访问本机时可直接批准/拒绝本机上的工具请求。
        </div>
        <div className="field-hint">
          <Unlink size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
          手动「断开」只切断对应方向，并暂停该方向的自动重连；点「重新连接」或重启应用后恢复。
        </div>
      </div>

      {busyKey === "scan" ? (
        <div className="peer-scanning">
          <Loader2 size={13} className="spin" />
          正在扫描局域网上的附近电脑…
        </div>
      ) : null}
      {!peerSettings.enabled ? (
        <div className="hint-box">
          当前本机未开启「允许配对与连接」，其他电脑无法连入本机；你仍然可以扫描并访问其他已开启共享的电脑。
        </div>
      ) : null}
    </Modal>
  );
}
