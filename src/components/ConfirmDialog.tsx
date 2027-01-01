import { useState } from "react";
import { t, useLocale } from "../lib/i18n";
import { Modal, Spinner } from "./ui";

/**
 * App-styled confirmation dialog that never blocks the renderer (unlike
 * window.confirm) and can be localized or driven by automation.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  danger = false,
  onClose,
  onConfirm,
  returnFocusTo,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onClose: () => void;
  /** Return false to keep the dialog open (for example after a failed action). */
  onConfirm: () => Promise<boolean | void> | boolean | void;
  returnFocusTo?: HTMLElement | null;
}) {
  useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    let result: boolean | void;
    try {
      result = await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Operation failed"));
      setBusy(false);
      return;
    }
    setBusy(false);
    if (result !== false) onClose();
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      closeDisabled={busy}
      returnFocusTo={returnFocusTo}
      footer={
        <>
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={busy}
            data-autofocus
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            className={`btn ${danger ? "danger" : "primary"}`}
            onClick={() => void submit()}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy ? <Spinner size={13} /> : null}
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="confirm-message" id="confirm-dialog-message">{message}</p>
      {error ? (
        <div className="banner error" role="alert">{error}</div>
      ) : null}
    </Modal>
  );
}
