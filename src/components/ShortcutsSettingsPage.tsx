import { RotateCcw, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  SHORTCUT_GROUPS,
  comboFromEvent,
  formatCombo,
  isModifierOnlyKey,
  validateRecordedBinding,
  type ResolvedShortcuts,
} from "../lib/shortcuts";
import { t, useLocale } from "../lib/i18n";

type ShortcutError = {
  actionId: string;
  reason: "invalid" | "modifier-required" | "reserved" | "conflict";
  conflictActionId?: string;
};

function errorMessage(error: ShortcutError, shortcuts: ResolvedShortcuts): string {
  if (error.reason === "conflict") {
    const conflict = error.conflictActionId
      ? shortcuts.byId[error.conflictActionId]
      : null;
    return conflict
      ? t("Already used by {action}", { action: t(conflict.action.label) })
      : t("This shortcut is already in use.");
  }
  if (error.reason === "reserved") {
    return t("This shortcut is reserved by the app or system.");
  }
  if (error.reason === "modifier-required") {
    return t("Shortcuts must include Ctrl or Alt.");
  }
  return t("This shortcut can't be used.");
}

export function ShortcutsSettingsPage({
  platform,
  shortcuts,
  onSetShortcut,
  onResetShortcut,
  onResetAllShortcuts,
}: {
  platform: string;
  shortcuts: ResolvedShortcuts;
  onSetShortcut: (actionId: string, binding: string | null) => void;
  onResetShortcut: (actionId: string) => void;
  onResetAllShortcuts: () => void;
}) {
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [error, setError] = useState<ShortcutError | null>(null);
  const [status, setStatus] = useState("");

  const filtered = useMemo(() => {
    void locale;
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return shortcuts.list;
    return shortcuts.list.filter((item) => {
      const haystack = [
        t(item.action.label),
        t(item.action.description),
        item.display,
        item.defaultBinding ? formatCombo(item.defaultBinding, platform) : "",
        item.binding ?? "",
      ]
        .join("\n")
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [locale, platform, query, shortcuts]);

  const hasCustomizations = shortcuts.list.some((item) => item.customized);

  useEffect(() => {
    if (!recordingId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // The recorder owns every key while active. This must stop before the
      // settings modal's document-level Escape handler and the app's global
      // shortcut listener see the event.
      event.preventDefault();
      event.stopImmediatePropagation();
      const actionId = recordingId;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        setRecordingId(null);
        setError(null);
        setStatus(t("Recording cancelled"));
        return;
      }
      if (
        (event.key === "Backspace" || event.key === "Delete") &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        onSetShortcut(actionId, null);
        setRecordingId(null);
        setError(null);
        setStatus(t("Shortcut cleared"));
        return;
      }
      if (isModifierOnlyKey(event)) return;
      const binding = comboFromEvent(event, platform);
      if (!binding) {
        setError({ actionId, reason: "modifier-required" });
        setStatus("");
        return;
      }
      const result = validateRecordedBinding(binding, actionId, shortcuts);
      if (!result.ok) {
        setError({
          actionId,
          reason: result.reason,
          conflictActionId: result.conflictActionId,
        });
        setStatus("");
        return;
      }
      onSetShortcut(actionId, binding);
      setRecordingId(null);
      setError(null);
      setStatus(
        t("Shortcut set to {shortcut}", {
          shortcut: formatCombo(binding, platform),
        }),
      );
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onSetShortcut, platform, recordingId, shortcuts]);

  const beginRecording = (actionId: string) => {
    if (recordingId === actionId) {
      setRecordingId(null);
      setError(null);
      setStatus(t("Recording cancelled"));
      return;
    }
    setRecordingId(actionId);
    setError(null);
    setStatus("");
  };

  const resetOne = (actionId: string) => {
    setRecordingId(null);
    setError(null);
    onResetShortcut(actionId);
    setStatus(t("Shortcut reset to default"));
  };

  const resetAll = () => {
    setRecordingId(null);
    setError(null);
    onResetAllShortcuts();
    setStatus(t("All shortcuts reset to defaults"));
  };

  const visibleGroups = SHORTCUT_GROUPS.map((group) => ({
    group,
    items: filtered.filter((item) => item.action.group === group.id),
  })).filter((entry) => entry.items.length > 0);

  return (
    <>
      <div className="field">
        <div className="field-hint">
          {t("Shortcuts work while the ACP Remote window is focused. Changes are saved immediately.")}
        </div>
        <div className="shortcut-toolbar">
          <div className="shortcut-search">
            <Search size={13} aria-hidden="true" />
            <input
              className="input"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Search shortcuts…")}
              aria-label={t("Search shortcuts")}
              disabled={recordingId !== null}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <button
            type="button"
            className="btn sm"
            onClick={resetAll}
            disabled={!hasCustomizations || recordingId !== null}
          >
            {t("Reset all")}
          </button>
        </div>
        {status ? (
          <div className="shortcut-status" role="status" aria-live="polite">
            {status}
          </div>
        ) : null}
      </div>

      {visibleGroups.length === 0 ? (
        <div className="hint-box">{t("No matching shortcuts")}</div>
      ) : (
        visibleGroups.map(({ group, items }) => (
          <section
            className="shortcut-group"
            key={group.id}
            aria-labelledby={`shortcut-group-${group.id}`}
          >
            <h3 className="shortcut-group-title" id={`shortcut-group-${group.id}`}>
              {t(group.label)}
            </h3>
            <div className="shortcut-list">
              {items.map((item) => {
                const recording = recordingId === item.action.id;
                const rowError = error?.actionId === item.action.id ? error : null;
                const label = t(item.action.label);
                return (
                  <div
                    className={`settings-row shortcut-row${recording ? " recording" : ""}${rowError ? " error" : ""}`}
                    key={item.action.id}
                  >
                    <div className="settings-row-info shortcut-row-info">
                      <div className="shortcut-label">{label}</div>
                      <div className="shortcut-description">
                        {t(item.action.description)}
                      </div>
                      {rowError ? (
                        <div className="shortcut-error" role="alert">
                          {errorMessage(rowError, shortcuts)}
                        </div>
                      ) : null}
                    </div>
                    <div className="shortcut-controls">
                      <button
                        type="button"
                        className={`shortcut-record-btn${recording ? " recording" : ""}${!item.binding && !recording ? " unset" : ""}`}
                        onClick={() => beginRecording(item.action.id)}
                        aria-label={
                          recording
                            ? t("Press a key combination for {action}", { action: label })
                            : t("Change shortcut for {action}", { action: label })
                        }
                        aria-pressed={recording}
                        data-tooltip={
                          recording
                            ? t("Press a key combination, Esc to cancel, Backspace to clear")
                            : t("Click to record a new shortcut")
                        }
                      >
                        {recording ? (
                          <span className="shortcut-recording">{t("Press keys…")}</span>
                        ) : item.binding ? (
                          <kbd>{item.display}</kbd>
                        ) : (
                          <span className="shortcut-unset">{t("Not set")}</span>
                        )}
                      </button>
                      {item.customized ? (
                        <button
                          type="button"
                          className="icon-btn shortcut-reset-btn"
                          onClick={() => resetOne(item.action.id)}
                          aria-label={t("Reset {action} to its default", { action: label })}
                          data-tooltip={t("Reset to default")}
                        >
                          <RotateCcw size={13} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))
      )}

      <div className="field shortcut-fixed-section">
        <div className="field-label">{t("Fixed shortcuts")}</div>
        <div className="shortcut-fixed-list">
          {[
            { label: t("Zoom in"), binding: "Mod+=" },
            { label: t("Zoom out"), binding: "Mod+-" },
            { label: t("Reset zoom"), binding: "Mod+0" },
          ].map((entry) => (
            <div className="shortcut-fixed-row" key={entry.label}>
              <span>{entry.label}</span>
              <kbd>{formatCombo(entry.binding, platform)}</kbd>
            </div>
          ))}
        </div>
        <div className="field-hint">
          {t("Enter, Esc, Tab, arrow keys, text editing keys, and input methods are handled by the focused control and can't be remapped here.")}
        </div>
      </div>
    </>
  );
}
