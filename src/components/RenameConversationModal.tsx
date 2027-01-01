import { useEffect, useState } from "react";
import { t } from "../lib/i18n";
import { Modal, Spinner } from "./ui";

export type RenameTarget = { id: string; title: string };

export function RenameConversationModal({
  target,
  onClose,
  onSubmit,
  returnFocusTo,
}: {
  target: RenameTarget | null;
  onClose: () => void;
  onSubmit: (id: string, title: string) => Promise<boolean>;
  returnFocusTo?: HTMLElement | null;
}) {
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!target) return;
    setTitle(target.title);
    setSubmitting(false);
  }, [target]);

  if (!target) return null;

  const submit = async () => {
    const next = title.trim();
    if (!next || submitting) return;
    setSubmitting(true);
    const ok = await onSubmit(target.id, next);
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <Modal
      title={t("Rename conversation")}
      onClose={submitting ? () => {} : onClose}
      returnFocusTo={returnFocusTo}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={submitting}>
            {t("Cancel")}
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={submitting || !title.trim()}>
            {submitting ? <Spinner size={13} /> : null}
            {t("Save")}
          </button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor="rename-conversation-title">
          {t("Conversation title")}
        </label>
        <input
          id="rename-conversation-title"
          className="input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={120}
          autoFocus
          disabled={submitting}
          placeholder={t("Enter a conversation title")}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
        />
      </div>
    </Modal>
  );
}
