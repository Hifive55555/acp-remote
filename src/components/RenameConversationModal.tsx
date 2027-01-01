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
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setTitle(target.title);
    setError(null);
    setSubmitting(false);
  }, [target]);

  if (!target) return null;

  const submit = async () => {
    const next = title.trim();
    if (!next || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const ok = await onSubmit(target.id, next);
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Rename failed"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t("Rename conversation")}
      onClose={onClose}
      closeDisabled={submitting}
      returnFocusTo={returnFocusTo}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={submitting}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void submit()}
            disabled={submitting || !title.trim()}
            aria-busy={submitting || undefined}
          >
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
          onChange={(event) => {
            setTitle(event.target.value);
            setError(null);
          }}
          maxLength={120}
          autoFocus
          disabled={submitting}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "rename-conversation-error" : undefined}
          placeholder={t("Enter a conversation title")}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        {error ? (
          <div id="rename-conversation-error" className="banner error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
