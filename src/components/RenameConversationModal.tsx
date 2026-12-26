import { useEffect, useState } from "react";
import { Modal, Spinner } from "./ui";

export type RenameTarget = { id: string; title: string };

export function RenameConversationModal({
  target,
  onClose,
  onSubmit,
}: {
  target: RenameTarget | null;
  onClose: () => void;
  onSubmit: (id: string, title: string) => Promise<boolean>;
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
      title="重命名会话"
      onClose={submitting ? () => {} : onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={submitting || !title.trim()}>
            {submitting ? <Spinner size={13} /> : null}
            保存
          </button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor="rename-conversation-title">
          会话标题
        </label>
        <input
          id="rename-conversation-title"
          className="input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={120}
          autoFocus
          disabled={submitting}
          placeholder="输入会话标题"
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
        />
      </div>
    </Modal>
  );
}
