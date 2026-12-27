import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import type { PendingPermission } from "../lib/types";
import { permissionKindLabel, permissionTone } from "../lib/format";
import { t } from "../lib/i18n";

export function PermissionCard({
  permission,
  onReply,
  disabled = false,
  note,
}: {
  permission: PendingPermission;
  onReply: (optionId: string | null) => Promise<void>;
  /** Disable all reply buttons (e.g. read-only shared workspace or peer-owned approval). */
  disabled?: boolean;
  /** Extra explanation shown under the card head when disabled or waiting on the peer. */
  note?: string | null;
}) {
  const [submitting, setSubmitting] = useState<string | null>(null);
  const tool = permission.toolCall || {};
  const handle = async (optionId: string | null) => {
    if (submitting || disabled) return;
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
        {disabled ? t("Tool request pending confirmation") : t("Your approval is needed")}
        <span className="perm-kind">{tool.kind || "tool"}</span>
      </div>
      <div className="perm-title">{tool.title || t("Harness requests to perform an action")}</div>
      {tool.rawInput ? <div className="perm-input">{tool.rawInput}</div> : null}
      {note ? (
        <div className="perm-note">
          <ShieldAlert size={12} />
          <span>{note}</span>
        </div>
      ) : null}
      <div className="perm-options">
        {permission.options.map((option) => {
          const tone = permissionTone(option.kind);
          return (
            <button
              key={option.optionId}
              className={`perm-option ${tone}`}
              disabled={Boolean(submitting) || disabled}
              onClick={() => handle(option.optionId)}
            >
              {permissionKindLabel(option.kind) === option.kind ? option.name : permissionKindLabel(option.kind)}
            </button>
          );
        })}
        {permission.options.length === 0 ? (
          <button
            className="perm-option reject"
            disabled={Boolean(submitting) || disabled}
            onClick={() => handle(null)}
          >
            {t("Cancel")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
