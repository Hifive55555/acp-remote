import { FolderOpen, Server, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { ActionResult, Connection, CreateConversationOptions, HarnessInstance } from "../lib/types";
import { baseName, harnessTone } from "../lib/format";
import { Modal, Spinner } from "./ui";
import { ErrorBanner } from "./ErrorBanner";
import { Dropdown } from "./Dropdown";

const MOUNT_UNSUPPORTED_REASON =
  "当前环境不支持把电脑 A 的工作区共享给服务器（Windows 客户端或服务器缺少挂载能力）";
const MOUNT_UNSUPPORTED_HINT =
  "当前环境不支持把电脑 A 的工作区共享给服务器（Windows 客户端或服务器缺少挂载能力）。请选择“仅 A 环境”，或把工作区放到服务器 B。";

function mountUnsupportedFor(connection: Connection | null, local: boolean): boolean {
  if (!connection) return false;
  const capabilitiesAbsent =
    connection.info?.capabilities == null && connection.clientCapabilities == null;
  const supported =
    local ||
    capabilitiesAbsent ||
    (connection.clientCapabilities?.mount !== false && connection.info?.capabilities?.mount !== false);
  return !supported;
}

function initialModel(connection: Connection | null, harnessId: string): { filesSide: "A" | "B"; envAllow: "A" | "B" | "AB" } {
  const local = Boolean(connection?.local);
  const mountUnsupported = mountUnsupportedFor(connection, local);
  const supportsOnlyA = Boolean(
    (connection?.info?.harnesses || []).find((h) => h.id === harnessId)?.supportsOnlyA,
  );
  if (connection && !local && mountUnsupported) {
    if (supportsOnlyA) return { filesSide: "A", envAllow: "A" };
    return { filesSide: "B", envAllow: "B" };
  }
  return { filesSide: "A", envAllow: "AB" };
}

function firstHarnessId(connection: Connection | null, preferred?: string | null): string {
  const harnesses = connection?.info?.harnesses || [];
  if (preferred && harnesses.some((h) => h.id === preferred && h.available)) return preferred;
  return harnesses.find((h) => h.available)?.id || "";
}

export function NewConversationModal({
  open,
  connections,
  activeProfileId,
  preselectProfileId,
  preselectHarnessId,
  preselectWorkspace,
  onClose,
  onCreate,
  onPickDirectory,
  onCreated,
}: {
  open: boolean;
  connections: Connection[];
  activeProfileId?: string | null;
  preselectProfileId?: string | null;
  preselectHarnessId?: string | null;
  preselectWorkspace?: { path: string; filesSide?: "A" | "B" } | null;
  onClose: () => void;
  onCreate: (opts: CreateConversationOptions) => Promise<ActionResult>;
  onPickDirectory: () => Promise<string | null>;
  onCreated: (id: string) => void;
}) {
  const onlineConnections = connections.filter((item) => item.status === "online" && item.profileId);
  const [profileId, setProfileId] = useState<string>("");
  const [harnessId, setHarnessId] = useState<string>("");
  const [workspace, setWorkspace] = useState("");
  const [remoteWorkspace, setRemoteWorkspace] = useState("");
  const [filesSide, setFilesSide] = useState<"A" | "B">("A");
  const [envAllow, setEnvAllow] = useState<"A" | "B" | "AB">("AB");
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connection =
    onlineConnections.find((item) => item.profileId === profileId) ||
    onlineConnections.find((item) => item.profileId === activeProfileId) ||
    onlineConnections[0] ||
    null;
  const harnesses = connection?.info?.harnesses || [];
  const local = Boolean(connection?.local);
  const selectedHarness = harnesses.find((h) => h.id === harnessId);
  const supportsOnlyA = Boolean(selectedHarness?.supportsOnlyA);
  const mountUnsupported = mountUnsupportedFor(connection, local);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCreating(false);
    setTitle("");
    setRemoteWorkspace("");
    const preferredProfileId =
      preselectProfileId && onlineConnections.some((item) => item.profileId === preselectProfileId)
        ? preselectProfileId
        : activeProfileId && onlineConnections.some((item) => item.profileId === activeProfileId)
          ? activeProfileId
          : onlineConnections[0]?.profileId || "";
    setProfileId(preferredProfileId);
    const target = onlineConnections.find((item) => item.profileId === preferredProfileId) || null;
    const nextHarnessId = firstHarnessId(target, preselectHarnessId);
    setHarnessId(nextHarnessId);
    const model = initialModel(target, nextHarnessId);
    const presetPath = preselectWorkspace?.path.trim() || "";
    const presetRemote = Boolean(
      presetPath &&
        preselectWorkspace?.filesSide === "B" &&
        target &&
        !target.local,
    );
    setFilesSide(presetRemote ? "B" : model.filesSide);
    setEnvAllow(presetRemote ? "B" : model.envAllow);
    const saved = localStorage.getItem("acp-remote-last-workspace") || "";
    setWorkspace(presetPath && !presetRemote ? presetPath : saved);
    setRemoteWorkspace(presetRemote ? presetPath : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselectProfileId, preselectHarnessId, preselectWorkspace]);

  if (!open) return null;

  if (!connection) {
    return (
      <Modal
        title="新对话"
        subtitle="没有已连接的 Host"
        onClose={onClose}
        footer={
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        }
      >
        <div className="hint-box">
          当前没有已连接的 Host。请先点击左侧连接栏的服务器图标，或在「设置 → 服务器」中连接一个服务器后再新建对话。
        </div>
      </Modal>
    );
  }

  const selectHost = (nextProfileId: string) => {
    setProfileId(nextProfileId);
    setError(null);
    setRemoteWorkspace("");
    const target = onlineConnections.find((item) => item.profileId === nextProfileId) || null;
    const nextHarnessId =
      target?.info?.harnesses.some((h) => h.id === harnessId && h.available)
        ? harnessId
        : firstHarnessId(target);
    setHarnessId(nextHarnessId);
    const model = initialModel(target, nextHarnessId);
    setFilesSide(model.filesSide);
    setEnvAllow(model.envAllow);
  };

  const selectHarness = (harness: HarnessInstance) => {
    setHarnessId(harness.id);
    if (local) return;
    if (mountUnsupported) {
      if (filesSide === "A") {
        if (harness.supportsOnlyA) {
          setEnvAllow("A");
        } else {
          setFilesSide("B");
          setEnvAllow("B");
        }
      }
      return;
    }
    if (!harness.supportsOnlyA && envAllow === "A") setEnvAllow("AB");
  };

  const pick = async () => {
    const dir = await onPickDirectory();
    if (dir) {
      setWorkspace(dir);
      localStorage.setItem("acp-remote-last-workspace", dir);
    }
  };

  const canCreate = Boolean(connection && harnessId) && (local || filesSide === "B" || Boolean(workspace.trim())) && !creating;

  const submit = async () => {
    if (!canCreate) return;
    setCreating(true);
    setError(null);
    try {
      const result = await onCreate(
        local
          ? {
              harnessId,
              profileId: connection.profileId || undefined,
              localWorkspace: workspace.trim(),
              filesSide: "A",
              envAllow: "A",
              title: title.trim() || undefined,
            }
          : {
              harnessId,
              profileId: connection.profileId || undefined,
              localWorkspace: filesSide === "A" ? workspace.trim() : undefined,
              remoteWorkspace: filesSide === "B" ? remoteWorkspace.trim() || undefined : undefined,
              filesSide,
              envAllow,
              title: title.trim() || undefined,
            },
      );
      if (result.id && (local || filesSide === "A")) {
        onCreated(result.id);
        localStorage.setItem("acp-remote-last-workspace", workspace.trim());
      } else if (result.id) {
        onCreated(result.id);
      }
      if (result.ok) {
        onClose();
      } else if (result.id) {
        onClose();
      } else {
        setError(result.error || "创建对话失败");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const hostLabel = (item: Connection) => {
    const base = item.local ? "本机 (localhost)" : item.label || item.profileId || "服务器";
    const host = item.info?.hostname && !item.local && !base.includes(item.info.hostname) ? ` · ${item.info.hostname}` : "";
    return `${base}${host}`;
  };

  return (
    <Modal
      title="新对话"
      subtitle={
        local
          ? "本机（localhost）：Harness 和你的工作区在同一台电脑上运行，文件与环境统一"
          : `Harness 在 ${connection.info?.hostname || connection.label || "服务器"} 上运行；先选好工作区文件放在哪台机器、Harness 的命令允许在哪台机器上执行`
      }
      onClose={creating ? () => {} : onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={creating}>
            取消
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={!canCreate}>
            {creating ? <Spinner size={13} /> : <Sparkles size={13} />}
            {creating ? "正在创建…" : "开始对话"}
          </button>
        </>
      }
    >
      <div className="field">
        <div className="field-label">Host（运行 Harness 的服务器）</div>
        <Dropdown
          className="select"
          value={connection.profileId || ""}
          onChange={selectHost}
          disabled={creating}
          ariaLabel="Host（运行 Harness 的服务器）"
          options={onlineConnections.map((item) => ({
            value: item.profileId!,
            label: hostLabel(item),
          }))}
        />
        <div className="field-hint">
          只列出当前已连接的 Host。对话会固定在这个 Host 上；要使用其他服务器，请先点击左侧连接栏的服务器图标，或在「设置 → 服务器」里连接它。
        </div>
      </div>

      <div className="field">
        <div className="field-label">Harness 实例</div>
        <div className="harness-pick">
          {harnesses.map((harness) => (
            <button
              key={harness.id}
              type="button"
              className={`harness-option ${harnessId === harness.id ? "selected" : ""}`}
              disabled={!harness.available || creating}
              onClick={() => selectHarness(harness)}
            >
              <span className={`harness-bar ${harnessTone(harness.kind)}`} />
              <span className="harness-info">
                <span className="harness-name">{harness.name}</span>
                <span className="harness-desc">
                  {harness.available ? harness.version || "已安装" : harness.error || "未安装"}
                </span>
              </span>
              <span className="harness-side">
                <span className="radio-dot" />
              </span>
            </button>
          ))}
          {harnesses.length === 0 ? (
            <div className="hint-box">
              <Server size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              {local ? "本机" : "服务器"}上没有发现可用的 Harness 实例。
            </div>
          ) : null}
        </div>
      </div>

      {local ? (
        <div className="field">
          <div className="hint-box">
            本机服务：工作区文件、Harness 进程和 Harness 的命令都在这一台电脑上，不需要 SSH、SSHFS 或桥接。
          </div>
        </div>
      ) : (
        <>
          <div className="field">
            <div className="field-label">工作区文件放在哪里</div>
            <div className="segmented">
              <button
                type="button"
                className={filesSide === "A" ? "active" : ""}
                disabled={creating || (mountUnsupported && !supportsOnlyA)}
                title={
                  mountUnsupported && !supportsOnlyA
                    ? `${MOUNT_UNSUPPORTED_REASON}，请把工作区放到服务器 B。`
                    : undefined
                }
                onClick={() => {
                  setFilesSide("A");
                  if (mountUnsupported) setEnvAllow("A");
                }}
              >
                我的电脑 A
              </button>
              <button
                type="button"
                className={filesSide === "B" ? "active" : ""}
                disabled={creating}
                onClick={() => {
                  setFilesSide("B");
                  setEnvAllow("B");
                }}
              >
                服务器 B
              </button>
            </div>
          </div>

          <div className="field">
            <div className="field-label">Harness 允许在哪台机器上执行命令</div>
            <div className="segmented three">
              <button
                type="button"
                className={envAllow === "A" ? "active" : ""}
                disabled={creating || filesSide === "B" || !supportsOnlyA}
                title={!supportsOnlyA ? "该 Harness 无法隐藏服务器 B 的原生工具" : undefined}
                onClick={() => {
                  setFilesSide("A");
                  setEnvAllow("A");
                }}
              >
                仅 A
              </button>
              <button
                type="button"
                className={envAllow === "B" ? "active" : ""}
                disabled={creating || (mountUnsupported && filesSide === "A")}
                title={
                  mountUnsupported && filesSide === "A" ? MOUNT_UNSUPPORTED_REASON : undefined
                }
                onClick={() => setEnvAllow("B")}
              >
                仅 B
              </button>
              <button
                type="button"
                className={envAllow === "AB" ? "active" : ""}
                disabled={creating || filesSide === "B" || mountUnsupported}
                title={mountUnsupported ? MOUNT_UNSUPPORTED_REASON : undefined}
                onClick={() => setEnvAllow("AB")}
              >
                A 和 B
              </button>
            </div>
            <div className="field-hint">
              {mountUnsupported ? (
                <div style={{ color: "var(--warn)", marginBottom: 4 }}>
                  {MOUNT_UNSUPPORTED_HINT}
                </div>
              ) : null}
              {filesSide === "A" && envAllow === "A"
                ? "只有电脑 A 上的工具可用（服务器 B 的原生工具已隐藏）。文件与命令都在 A。"
                : filesSide === "A" && envAllow === "B"
                  ? "命令只在服务器 B 上执行。服务器 B 会用 SSHFS 挂载电脑 A 的工作区（经现有 SSH 连接的反向隧道），两侧看到同一份文件，无需同步。需要电脑 A 运行 sshd、服务器 B 安装 sshfs。"
                  : filesSide === "A"
                    ? "共享环境：Harness 既能用 B 的原生工具，也有 acp_remote_a 工具可以在 A 上执行命令和读写文件。B 通过 SSHFS 挂载 A 的工作区，两侧看到同一份文件，无需同步。"
                    : "工作区文件直接放在服务器 B 上，命令也在 B 上执行；不再同步回本地，也没有电脑 A 的工具。"}
              {envAllow === "A" && !supportsOnlyA ? "（当前 Harness 不支持仅 A 环境）" : ""}
            </div>
          </div>
        </>
      )}

      <div className="field">
        <div className="field-label">
          {local ? "工作区目录" : filesSide === "A" ? "本地工作区" : "服务器 B 上的工作区路径"}
        </div>
        {local || filesSide === "A" ? (
          <>
            {workspace ? (
              <div className="workspace-box filled">
                <span className="workspace-icon">
                  <FolderOpen size={15} />
                </span>
                <div className="workspace-info">
                  <div className="workspace-title">{baseName(workspace)}</div>
                  <div className="workspace-path" title={workspace}>
                    {workspace}
                  </div>
                </div>
                <button className="btn sm" onClick={() => void pick()} disabled={creating}>
                  更换
                </button>
              </div>
            ) : (
              <div className="workspace-box">
                <span className="workspace-icon">
                  <FolderOpen size={15} />
                </span>
                <div className="workspace-info">
                  <div className="workspace-title" style={{ color: "var(--muted-foreground)", fontWeight: 500 }}>
                    还没有选择工作区目录
                  </div>
                </div>
                <button className="btn sm" onClick={() => void pick()} disabled={creating}>
                  选择目录
                </button>
              </div>
            )}
            <div className="field-hint">
              {local
                ? "Harness 直接在这个目录里运行，文件只有一份，不复制、不挂载、不同步。"
                : envAllow === "A"
                  ? "文件直接留在电脑 A 上，不需要同步。"
                  : `服务器 B 会把这个目录挂载到 ${connection.info?.home || "~"}/.acp-remote/workspaces/<会话 id>（SSHFS 经反向隧道），文件只保存在你的电脑上。首次使用会在 ~/.ssh/authorized_keys 追加一把只允许 SFTP 的公钥。`}
            </div>
          </>
        ) : (
          <>
            <input
              className="input mono"
              aria-label="服务器 B 上的工作区路径"
              value={remoteWorkspace}
              onChange={(event) => setRemoteWorkspace(event.target.value)}
              placeholder={`留空则自动创建 ${connection.info?.home || "~"}/.acp-remote/workspaces/…`}
              disabled={creating}
            />
            <div className="field-hint">
              文件只保存在服务器 B 上（默认在 {connection.info?.home || "~"}/.acp-remote/workspaces/&lt;会话 id&gt;，也可以是已存在的绝对路径）；本地不会保留副本。
            </div>
          </>
        )}
      </div>

      <div className="field">
        <label className="field-label" htmlFor="new-chat-title">
          会话标题 <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>（可选）</span>
        </label>
        <input
          id="new-chat-title"
          className="input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={(local || filesSide === "A") && workspace ? baseName(workspace) : "默认使用工作区目录名"}
          disabled={creating}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
        />
      </div>

      {error ? (
        <ErrorBanner error={error} />
      ) : null}
    </Modal>
  );
}
