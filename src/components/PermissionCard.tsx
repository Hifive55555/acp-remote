import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import type { PendingPermission } from "../lib/types";
import { permissionKindLabel, permissionTone } from "../lib/format";

export function PermissionCard({
  permission,
  onReply,
}: {
  permission: PendingPermission;
  onReply: (optionId: string | null) => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState<string | null>(null);
  const tool = permission.toolCall || {};
  const handle = async (optionId: string | null) => {
    if (submitting) return;
    setSubmitting(optionId ?? "__cancel__");
    try {
      await onReply(optionId);
    } finally {
      setSubmitting(null);
    }
  };
  return (
    <div className="perm-card">
      <div className="perm-head">
        <ShieldAlert size={15} style={{ color: "var(--warn)" }} />
        需要你的批准
        <span className="perm-kind">{tool.kind || "tool"}</span>
      </div>
      <div className="perm-title">{tool.title || "Harness 请求执行操作"}</div>
      {tool.rawInput ? <div className="perm-input">{tool.rawInput}</div> : null}
      <div className="perm-options">
        {permission.options.map((option) => {
          const tone = permissionTone(option.kind);
          return (
            <button
              key={option.optionId}
              className={`perm-option ${tone}`}
              disabled={Boolean(submitting)}
              onClick={() => handle(option.optionId)}
            >
              {permissionKindLabel(option.kind) === option.kind ? option.name : permissionKindLabel(option.kind)}
            </button>
          );
        })}
        {permission.options.length === 0 ? (
          <button className="perm-option reject" disabled={Boolean(submitting)} onClick={() => handle(null)}>
            取消
          </button>
        ) : null}
      </div>
    </div>
  );
}
