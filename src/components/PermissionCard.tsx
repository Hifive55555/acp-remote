import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import type { PendingPermission } from "../lib/types";
import { permissionKindLabel, permissionTone } from "../lib/format";
import { t } from "../lib/i18n";
import { Spinner } from "./ui";

export function PermissionCard({
  permission,
  onReply,
  disabled = false,
  note,
  embedded = false,
}: {
  permission: PendingPermission;
  onReply: (optionId: string | null) => Promise<void>;
  /** Disable all reply buttons (e.g. read-only shared workspace or peer-owned approval). */
  disabled?: boolean;
  /** Extra explanation shown under the card head when disabled or waiting on the peer. */
  note?: string | null;
  /** Omit the card head/title chrome when an ancestor card already provides it. */
  embedded?: boolean;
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
    <div className={`perm-card${embedded ? " embedded" : ""}`}>
      {!embedded ? (
        <div className="perm-head">
          <ShieldAlert size={15} style={{ color: "var(--warn)" }} aria-hidden="true" />
          {disabled ? t("Tool request pending confirmation") : t("Your approval is needed")}
          <span className="perm-kind">{tool.kind || "tool"}</span>
        </div>
      ) : null}
      <div className="perm-title">{tool.title || t("Harness requests to perform an action")}</div>
      {tool.rawInput ? <div className="perm-input">{tool.rawInput}</div> : null}
      {note ? (
        <div className="perm-note">
          <ShieldAlert size={12} aria-hidden="true" />
          <span>{note}</span>
        </div>
      ) : null}
      <div className="perm-options">
        {permission.options.map((option) => {
          const tone = permissionTone(option.kind);
          const label =
            permissionKindLabel(option.kind) === option.kind
              ? option.name
              : permissionKindLabel(option.kind);
          return (
            <button
              type="button"
              key={option.optionId}
              className={`perm-option ${tone}`}
              disabled={Boolean(submitting) || disabled}
              aria-busy={submitting === option.optionId || undefined}
              onClick={() => handle(option.optionId)}
            >
              {submitting === option.optionId ? <Spinner size={12} /> : null}
              {label}
            </button>
          );
        })}
        {permission.options.length === 0 ? (
          <button
            type="button"
            className="perm-option reject"
            disabled={Boolean(submitting) || disabled}
            aria-busy={submitting === "__cancel__" || undefined}
            onClick={() => handle(null)}
          >
            {submitting === "__cancel__" ? <Spinner size={12} /> : null}
            {t("Cancel")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
