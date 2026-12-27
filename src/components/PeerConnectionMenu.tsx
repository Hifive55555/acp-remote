import {
  AlertTriangle,
  FolderOpen,
  Laptop,
  Plus,
  Settings,
  ShieldCheck,
  Unlink,
  Wifi,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { groupSharedConversations } from "../lib/format";
import { sessionInfo } from "../lib/session-info";
import type { ActionResult, PeerInfo, PeerSettings, SharedConversation } from "../lib/types";
import { Dropdown } from "./Dropdown";
import { FloatingConnectionMenu } from "./FloatingConnectionMenu";
import { Spinner } from "./ui";

function peerStatusText(peer: PeerInfo): string {
  const out = peer.outgoing.online;
  const inc = peer.incoming.online;
  if (out && inc) return "双向已连接";
  if (out) return "我访问对方 · 已连接";
  if (inc) return "对方访问我 · 已连接";
  if (peer.outgoing.syncing) return "同步中…";
  if (peer.outgoing.paused) return "已断开 · 自动重连已暂停";
  return "未连接";
}

export function PeerConnectionMenu({
  anchor,
  peer,
  peerSettings,
  sharedConversations,
  api,
  onClose,
  onSelect,
  onToast,
  onOpenSharingSettings,
}: {
  /** The peer icon this menu is anchored to. */
  anchor: HTMLElement;
  peer: PeerInfo;
  peerSettings: PeerSettings;
  sharedConversations: SharedConversation[];
  api: AcpRemoteBridge;
  onClose: () => void;
  onSelect: (id: string) => void;
  onToast: (text: string, error?: boolean) => void;
  onOpenSharingSettings: () => void;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createWorkspace, setCreateWorkspace] = useState("");
  const [createHarness, setCreateHarness] = useState("");
  const [createTitle, setCreateTitle] = useState("");

  const out = peer.outgoing;
  const inc = peer.incoming;
  const availableHarnesses = out.harnesses.filter((h) => h.available);
  const groups = useMemo(
    () =>
      groupSharedConversations(
        sharedConversations.filter((conv) => conv.shared.peerId === peer.id),
      ),
    [sharedConversations, peer.id],
  );

  const run = async <T extends ActionResult>(key: string, fn: () => Promise<T>): Promise<T | null> => {
    setBusyKey(key);
    try {
      const result = await fn();
      if (!result.ok) onToast(result.error || "操作失败", true);
      return result;
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
      return null;
    } finally {
      setBusyKey(null);
    }
  };

  const connect = async () => {
    const res = await run(`connect:${peer.id}`, () => api.connectPeer(peer.id));
    if (res?.ok) onToast(`已连接到 ${peer.name}`);
  };

  const disconnect = async () => {
    const res = await run(`disconnect:${peer.id}`, () => api.disconnectPeer(peer.id));
    if (res?.ok) onToast(`已断开对 ${peer.name} 的访问`);
  };

  const disconnectIncoming = async () => {
    const res = await run(`disconnect-in:${peer.id}`, () => api.disconnectIncomingPeer(peer.id));
    if (res?.ok) onToast(`已断开 ${peer.name} 对本机的访问`);
  };

  const reconnectIncoming = async () => {
    const res = await run(`reconnect-in:${peer.id}`, () => api.reconnectIncomingPeer(peer.id));
    if (res?.ok) {
      if (res.connected === false) {
        onToast(`已请求 ${peer.name} 重新连入本机，但对方尚未连回`, true);
      } else {
        onToast(`已重新连接 ${peer.name} 访问本机`);
      }
    }
  };

  const toggleApprove = async () => {
    const next = inc.approve === "peer" ? "owner" : "peer";
    const res = await run(`approve:${peer.id}`, () => api.setPeerApprove(peer.id, next));
    if (res?.ok) {
      onToast(
        next === "peer"
          ? `已允许 ${peer.name} 访问本机时确认工具审批`
          : `已改回由本机确认 ${peer.name} 访问本机时的工具审批`,
      );
    }
  };

  const unpair = async () => {
    if (!window.confirm(`取消与「${peer.name}」的配对？已打开的共享会话将无法继续使用。`)) return;
    const res = await run(`unpair:${peer.id}`, () => api.unpairPeer(peer.id));
    if (res?.ok) {
      onToast(`已取消与 ${peer.name} 的配对`);
      onClose();
    }
  };

  const toggleCreate = () => {
    if (createOpen) {
      setCreateOpen(false);
      return;
    }
    if (!out.online) {
      onToast("当前未连接对方，重新连接后才能新建共享会话", true);
      return;
    }
    setCreateOpen(true);
    setCreateWorkspace(out.workspaces[0]?.id || "");
    setCreateHarness(availableHarnesses[0]?.id || "");
    setCreateTitle("");
  };

  const createShared = async () => {
    if (!createWorkspace) {
      onToast("请选择要附着的共享工作区", true);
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
      onToast(`已在 ${peer.name} 上创建共享会话`);
      setCreateOpen(false);
      onSelect(res.conversationId);
      onClose();
    }
  };

  const localShareLabel =
    peerSettings.shareMode === "read"
      ? "只读"
      : peerSettings.shareMode === "continue"
        ? "可继续"
        : "未共享";

  return (
    <FloatingConnectionMenu
      anchor={anchor}
      className="conn-menu peer-menu"
      label={`${peer.name} 共享设置`}
    >
      <div className="conn-menu-head">
        <div className="conn-menu-name" title={peer.name}>
          {peer.name}
        </div>
        <div className="conn-menu-meta" title={peerStatusText(peer)}>
          {peerStatusText(peer)}
        </div>
      </div>

      {/* 共享工作区与会话 ------------------------------------------------- */}
      <div className="peer-menu-section">
        <div className="peer-menu-section-title">共享工作区</div>
        {groups.length === 0 && out.workspaces.length === 0 ? (
          <div className="peer-menu-note">
            {out.online
              ? out.shareMode === "off"
                ? "对方未共享工作区。"
                : "对方还没有共享任何工作区。"
              : "连接对方后加载共享工作区。"}
          </div>
        ) : groups.length === 0 ? (
          out.workspaces.map((workspace) => (
            <div key={workspace.id} className="peer-menu-ws">
              <span className="peer-menu-ws-name" title={workspace.path}>
                {workspace.name}
              </span>
              <span className={`ws-badge ${out.shareMode === "read" ? "readonly" : "continue"}`}>
                {out.shareMode === "read" ? "只读" : "可继续"}
              </span>
            </div>
          ))
        ) : (
          groups.map((group) => (
            <div key={group.key} className="peer-menu-group">
              <div className="peer-menu-ws" title={group.workspacePath}>
                <span className="peer-menu-ws-name">{group.workspaceName}</span>
                <span className={`ws-badge ${group.mode === "read" ? "readonly" : "continue"}`}>
                  {group.mode === "read" ? "只读" : "可继续"}
                </span>
                {!group.online ? <span className="ws-badge offline">离线</span> : null}
              </div>
              {group.conversations.map((conv) => {
                const info = sessionInfo(conv);
                return (
                  <button
                    key={conv.id}
                    type="button"
                    role="menuitem"
                    className="conn-menu-item peer-menu-conv"
                    title={conv.title}
                    onClick={() => {
                      onSelect(conv.id);
                      onClose();
                    }}
                  >
                    <FolderOpen size={12} />
                    <span className="peer-menu-conv-text">
                      <span className="peer-menu-conv-title">{conv.title}</span>
                      {info.summary ? (
                        <span className="peer-menu-conv-meta" title={info.detail || undefined}>
                          {info.summary}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        )}
        {out.online ? (
          <button
            type="button"
            role="menuitem"
            className="conn-menu-item"
            disabled={busyKey !== null}
            onClick={toggleCreate}
          >
            <Plus size={12} />
            新建共享会话
          </button>
        ) : null}
        {createOpen ? (
          <div className="peer-menu-create">
            {out.workspaces.length === 0 ? (
              <div className="peer-menu-note">对方没有共享工作区，无法新建共享会话。</div>
            ) : (
              <>
                <div className="field">
                  <div className="field-label">共享工作区</div>
                  <Dropdown
                    className="select"
                    value={createWorkspace}
                    onChange={setCreateWorkspace}
                    disabled={busyKey !== null}
                    ariaLabel="共享工作区"
                    options={out.workspaces.map((workspace) => ({
                      value: workspace.id,
                      label: workspace.name,
                    }))}
                  />
                </div>
                {availableHarnesses.length > 0 ? (
                  <div className="field">
                    <div className="field-label">Harness</div>
                    <Dropdown
                      className="select"
                      value={createHarness}
                      onChange={setCreateHarness}
                      disabled={busyKey !== null}
                      ariaLabel="Harness"
                      options={availableHarnesses.map((harness) => ({
                        value: harness.id,
                        label: harness.name,
                      }))}
                    />
                  </div>
                ) : null}
                <div className="field">
                  <div className="field-label">会话标题（可选）</div>
                  <input
                    className="input"
                    value={createTitle}
                    onChange={(event) => setCreateTitle(event.target.value)}
                    placeholder="默认使用工作区名称"
                    disabled={busyKey !== null}
                  />
                </div>
                <div className="peer-menu-create-actions">
                  <button className="btn sm" disabled={busyKey !== null} onClick={() => setCreateOpen(false)}>
                    取消
                  </button>
                  <button
                    className="btn sm primary"
                    disabled={busyKey !== null || !createWorkspace}
                    onClick={() => void createShared()}
                  >
                    {busyKey === `create:${peer.id}` ? <Spinner size={12} /> : <Plus size={12} />}
                    创建并打开
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>

      {/* 连接方向 ----------------------------------------------------------- */}
      <div className="peer-menu-section">
        <div className="peer-menu-section-title">连接方向</div>
        <div className={`peer-dir-row ${out.online ? "online" : ""}`}>
          <div className="peer-dir-info">
            <div className="peer-dir-name">
              <Laptop size={12} />
              我访问对方
              <span className={`ws-badge ${out.online ? "paired" : out.paused ? "pending" : "offline"}`}>
                {out.syncing ? "同步中" : out.online ? "在线" : out.paused ? "已断开" : "离线"}
              </span>
            </div>
            <div className="peer-dir-sub">
              {out.online
                ? `${out.address}${out.port ? `:${out.port}` : ""} · 对方共享 ${
                    out.shareMode === "read" ? "只读" : out.shareMode === "continue" ? "可继续" : "未开启"
                  } · ${out.approve === "peer" ? "本机可代对方审批工具" : "审批由对方确认"}`
                : out.error || "本机当前未连接对方"}
            </div>
            {out.error ? (
              <div className="peer-hint error">
                <AlertTriangle size={11} />
                <span>{out.error}</span>
              </div>
            ) : null}
          </div>
          <div className="peer-dir-actions">
            {out.online ? (
              <button
                className="btn sm"
                disabled={busyKey !== null}
                onClick={() => void disconnect()}
              >
                {busyKey === `disconnect:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
                断开
              </button>
            ) : (
              <button
                className="btn sm primary"
                disabled={busyKey !== null}
                onClick={() => void connect()}
              >
                {busyKey === `connect:${peer.id}` ? <Spinner size={12} /> : <Wifi size={12} />}
                连接
              </button>
            )}
          </div>
        </div>
        <div className={`peer-dir-row ${inc.online ? "online" : ""}`}>
          <div className="peer-dir-info">
            <div className="peer-dir-name">
              <ShieldCheck size={12} />
              对方访问我
              <span className={`ws-badge ${inc.online ? "paired" : "offline"}`}>
                {inc.online ? "在线" : "离线"}
              </span>
            </div>
            <div className="peer-dir-sub">
              {inc.online
                ? `来源 ${inc.address || "局域网"} · 本机共享 ${localShareLabel}`
                : "对方尚未连入本机"}
            </div>
          </div>
          <div className="peer-dir-actions">
            <button
              className="btn sm"
              disabled={busyKey !== null}
              title="控制对方访问本机时是否允许对方代为确认工具审批"
              onClick={() => void toggleApprove()}
            >
              {busyKey === `approve:${peer.id}` ? <Spinner size={12} /> : <ShieldCheck size={12} />}
              {inc.approve === "peer" ? "对方可审批" : "由我审批"}
            </button>
            {inc.online ? (
              <button
                className="btn sm"
                disabled={busyKey !== null}
                onClick={() => void disconnectIncoming()}
              >
                {busyKey === `disconnect-in:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
                断开
              </button>
            ) : (
              <button
                className="btn sm"
                disabled={busyKey !== null}
                onClick={() => void reconnectIncoming()}
              >
                {busyKey === `reconnect-in:${peer.id}` ? <Spinner size={12} /> : <Wifi size={12} />}
                重连
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="peer-menu-footer">
        <button
          type="button"
          role="menuitem"
          className="conn-menu-item"
          onClick={() => {
            onClose();
            onOpenSharingSettings();
          }}
        >
          <Settings size={12} />
          本机共享设置…
        </button>
        <button
          type="button"
          role="menuitem"
          className="conn-menu-item danger"
          disabled={busyKey !== null}
          onClick={() => void unpair()}
        >
          {busyKey === `unpair:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
          取消配对
        </button>
      </div>
    </FloatingConnectionMenu>
  );
}
