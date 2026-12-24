import { AlertTriangle, FolderOpen, Server, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { ActionResult, Connection } from "../lib/types";
import { baseName, harnessInitial, harnessTone } from "../lib/format";
import { Modal, Spinner } from "./ui";

export function NewConversationModal({
  open,
  connection,
  preselectHarnessId,
  onClose,
  onCreate,
  onPickDirectory,
  onCreated,
}: {
  open: boolean;
  connection: Connection;
  preselectHarnessId?: string | null;
  onClose: () => void;
  onCreate: (opts: { harnessId: string; localWorkspace: string; title?: string }) => Promise<ActionResult>;
  onPickDirectory: () => Promise<string | null>;
  onCreated: (id: string) => void;
}) {
  const harnesses = connection.info?.harnesses || [];
  const available = harnesses.filter((h) => h.available);
  const [harnessId, setHarnessId] = useState<string>("");
  const [workspace, setWorkspace] = useState("");
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setError(null);
    setCreating(false);
    setTitle("");
    if (preselectHarnessId && harnesses.some((h) => h.id === preselectHarnessId && h.available)) {
      setHarnessId(preselectHarnessId);
    } else {
      setHarnessId(available[0]?.id || "");
    }
    const saved = localStorage.getItem("acp-remote-last-workspace") || "";
    setWorkspace(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselectHarnessId]);

  if (!open) return null;

  const pick = async () => {
    const dir = await onPickDirectory();
    if (dir) {
      setWorkspace(dir);
      localStorage.setItem("acp-remote-last-workspace", dir);
    }
  };

  const canCreate = Boolean(harnessId) && Boolean(workspace.trim()) && !creating;

  const submit = async () => {
    if (!canCreate) return;
    setCreating(true);
    setError(null);
    try {
      const result = await onCreate({
        harnessId,
        localWorkspace: workspace.trim(),
        title: title.trim() || undefined,
      });
      if (result.id) {
        onCreated(result.id);
        localStorage.setItem("acp-remote-last-workspace", workspace.trim());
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

  return (
    <Modal
      title="新对话"
      subtitle={`Harness 在 ${connection.info?.hostname || "服务器"} 上运行，工作区留在你的电脑；它也能通过 acp_remote_a 工具在你的电脑上执行命令和读写文件`}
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
        <div className="field-label">本地工作区</div>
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
          会在服务器上创建一个独立副本（{connection.info?.home || "~"}/.acp-remote/workspaces/…），回合结束后把改动写回这个本地目录。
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
              onClick={() => setHarnessId(harness.id)}
            >
              <span className={`harness-icon ${harnessTone(harness.kind)}`} style={{ width: 30, height: 30 }}>
                {harnessInitial(harness.kind)}
              </span>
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
              服务器上没有发现可用的 Harness 实例。
            </div>
          ) : null}
        </div>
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
          placeholder={workspace ? baseName(workspace) : "默认使用工作区目录名"}
          disabled={creating}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
        />
      </div>

      {error ? (
        <div className="banner error">
          <AlertTriangle size={14} />
          <div style={{ wordBreak: "break-word" }}>{error}</div>
        </div>
      ) : null}
    </Modal>
  );
}
