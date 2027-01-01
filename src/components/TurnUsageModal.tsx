import { t } from "../lib/i18n";
import { formatTurnUsage, type TranscriptTurn } from "../lib/turn";
import { Modal, Spinner } from "./ui";

export function TurnUsageModal({
  turn,
  running,
  onClose,
}: {
  turn: TranscriptTurn;
  running: boolean;
  onClose: () => void;
}) {
  const { rows } = formatTurnUsage(turn.usage);
  return (
    <Modal
      title={t("Turn usage")}
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          {t("Close")}
        </button>
      }
    >
      {rows.length > 0 ? (
        <div className="turn-usage-list">
          {rows.map((row) => (
            <div className="turn-usage-row" key={row.key} data-kind={row.key}>
              <span className="turn-usage-label">{row.label}</span>
              <span className="turn-usage-value">
                {row.value}
                {row.note ? <span className="turn-usage-note">{row.note}</span> : null}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="turn-usage-empty" role="status">
          {running ? <Spinner size={14} /> : null}
          <span>
            {running
              ? t("This turn is still running; usage will appear when it finishes.")
              : t("No usage was reported for this turn.")}
          </span>
        </div>
      )}
    </Modal>
  );
}
