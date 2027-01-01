import { Check, MessageCircleQuestion, ShieldAlert } from "lucide-react";
import { useId, useMemo, useState, type KeyboardEvent } from "react";
import type { PendingQuestion, QuestionReplyAction } from "../lib/types";
import { t } from "../lib/i18n";
import {
  buildQuestionContent,
  initialQuestionDraft,
  normalizeQuestion,
  type QuestionDraft,
  type QuestionDraftValue,
  type QuestionField,
} from "../lib/questions";

export function QuestionCard({
  question,
  onReply,
  disabled = false,
  note,
}: {
  question: PendingQuestion;
  onReply: (action: QuestionReplyAction, content?: Record<string, unknown>) => Promise<void>;
  /** Disable every control (e.g. read-only shared workspace or peer-owned interaction). */
  disabled?: boolean;
  /** Extra explanation shown under the card head when disabled or waiting on the peer. */
  note?: string | null;
}) {
  const form = useMemo(() => normalizeQuestion(question), [question]);
  const [draft, setDraft] = useState<QuestionDraft>(() => initialQuestionDraft(form.fields));
  const [submitting, setSubmitting] = useState<QuestionReplyAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const idPrefix = useId();

  const update = (name: string, value: QuestionDraftValue) => {
    setDraft((current) => ({ ...current, [name]: value }));
    setError(null);
  };

  const respond = async (action: QuestionReplyAction, content?: Record<string, unknown>) => {
    if (submitting || disabled) return;
    setSubmitting(action);
    setError(null);
    try {
      await onReply(action, content);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Operation failed"));
    } finally {
      setSubmitting(null);
    }
  };

  const submit = async () => {
    if (submitting || disabled) return;
    const built = buildQuestionContent(form.fields, draft);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    await respond("accept", built.content);
  };

  const handleRadioKey = (event: KeyboardEvent<HTMLButtonElement>, field: QuestionField) => {
    if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(event.key)) {
      return;
    }
    const group = event.currentTarget.parentElement;
    if (!group) return;
    const buttons = Array.from(
      group.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not(:disabled)'),
    );
    if (buttons.length === 0) return;
    event.preventDefault();
    const current = buttons.indexOf(event.currentTarget);
    let nextIndex: number;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = buttons.length - 1;
    else {
      const delta = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
      nextIndex = (Math.max(0, current) + delta + buttons.length) % buttons.length;
    }
    const next = buttons[nextIndex];
    const value = next?.dataset.value;
    if (next && value !== undefined) {
      next.focus();
      update(field.name, value);
    }
  };

  const renderOptions = (field: QuestionField, titleId: string) => {
    if (field.kind === "array") {
      const selected = Array.isArray(draft[field.name]) ? (draft[field.name] as string[]) : [];
      return (
        <div className="question-options" role="group" aria-labelledby={titleId}>
          {field.options.map((option) => {
            const active = selected.includes(option.value);
            return (
              <button
                type="button"
                key={option.value}
                className={`question-option ${active ? "selected" : ""}`}
                aria-pressed={active}
                disabled={Boolean(submitting) || disabled}
                onClick={() =>
                  update(
                    field.name,
                    active ? selected.filter((value) => value !== option.value) : [...selected, option.value],
                  )
                }
              >
                <span className="question-check">
                  {active ? <Check size={12} aria-hidden="true" /> : null}
                </span>
                <span className="question-option-copy">
                  <span className="question-option-label">{option.label}</span>
                  {option.description ? (
                    <span className="question-option-desc">{option.description}</span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      );
    }
    const selected = typeof draft[field.name] === "string" ? (draft[field.name] as string) : "";
    const hasActive = field.options.some((option) => option.value === selected);
    return (
      <div className="question-options" role="radiogroup" aria-labelledby={titleId}>
        {field.options.map((option, index) => {
          const active = selected === option.value;
          return (
            <button
              type="button"
              key={option.value}
              className={`question-option ${active ? "selected" : ""}`}
              role="radio"
              aria-checked={active}
              tabIndex={active || (!hasActive && index === 0) ? 0 : -1}
              data-value={option.value}
              disabled={Boolean(submitting) || disabled}
              onKeyDown={(event) => handleRadioKey(event, field)}
              onClick={() => update(field.name, active ? "" : option.value)}
            >
              <span className="question-radio">
                {active ? <Check size={11} aria-hidden="true" /> : null}
              </span>
              <span className="question-option-copy">
                <span className="question-option-label">{option.label}</span>
                {option.description ? (
                  <span className="question-option-desc">{option.description}</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  const renderControl = (
    field: QuestionField,
    controlId: string,
    titleId: string,
    descId: string | undefined,
  ) => {
    if ((field.kind === "string" || field.kind === "array") && field.options.length > 0) {
      return renderOptions(field, titleId);
    }
    if (field.kind === "boolean") {
      return (
        <label className="question-checkbox">
          <input
            id={controlId}
            type="checkbox"
            checked={Boolean(draft[field.name])}
            disabled={Boolean(submitting) || disabled}
            aria-describedby={descId}
            onChange={(event) => update(field.name, event.target.checked)}
          />
          <span>{draft[field.name] ? t("Yes") : t("No")}</span>
        </label>
      );
    }
    const value = typeof draft[field.name] === "string" ? (draft[field.name] as string) : "";
    const onInput = (next: string) => update(field.name, next);
    if (field.kind === "number" || field.kind === "integer") {
      return (
        <input
          id={controlId}
          className="question-input"
          type="number"
          value={value}
          min={field.min ?? undefined}
          max={field.max ?? undefined}
          step={field.kind === "integer" ? 1 : "any"}
          placeholder={field.kind === "integer" ? t("Enter an integer") : t("Enter a number")}
          disabled={Boolean(submitting) || disabled}
          aria-describedby={descId}
          onChange={(event) => onInput(event.target.value)}
        />
      );
    }
    const placeholder =
      field.kind === "array"
        ? t("One item per line")
        : field.kind === "json"
          ? "JSON"
          : t("Enter your answer");
    return (
      <textarea
        id={controlId}
        className="question-input"
        rows={field.kind === "string" ? 2 : 3}
        value={value}
        placeholder={placeholder}
        disabled={Boolean(submitting) || disabled}
        aria-describedby={descId}
        onChange={(event) => onInput(event.target.value)}
      />
    );
  };

  return (
    <div className="question-card">
      <div className="question-head">
        <MessageCircleQuestion
          size={15}
          style={{ color: "var(--primary)" }}
          aria-hidden="true"
        />
        {disabled ? t("Waiting for an answer") : t("Agent has a question for you")}
      </div>
      {question.message ? <div className="question-message">{question.message}</div> : null}
      {note ? (
        <div className="question-note">
          <ShieldAlert size={12} aria-hidden="true" />
          <span>{note}</span>
        </div>
      ) : null}
      {form.fields.length > 0 ? (
        <div className="question-fields">
          {form.fields.map((field, index) => {
            const titleId = `${idPrefix}-field-${index}-title`;
            const controlId = `${idPrefix}-field-${index}-control`;
            const descId = field.description ? `${idPrefix}-field-${index}-desc` : undefined;
            const hasOptions =
              (field.kind === "string" || field.kind === "array") && field.options.length > 0;
            return (
              <div className="question-field" key={field.name}>
                <div className="question-field-head">
                  {hasOptions ? (
                    <span id={titleId} className="question-field-title">{field.title}</span>
                  ) : (
                    <label htmlFor={controlId} className="question-field-title">
                      {field.title}
                    </label>
                  )}
                  {field.required ? <span className="question-required">{t("Required")}</span> : null}
                </div>
                {field.description ? (
                  <div id={descId} className="question-field-desc">{field.description}</div>
                ) : null}
                {renderControl(field, controlId, titleId, descId)}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="question-message">{t("This question card has no fields to fill in.")}</div>
      )}
      {error ? <div className="question-error" role="alert">{error}</div> : null}
      <div className="question-actions">
        <button
          type="button"
          className="question-submit"
          disabled={Boolean(submitting) || disabled}
          aria-busy={submitting === "accept" || undefined}
          onClick={() => void submit()}
        >
          {submitting === "accept" ? t("Submitting…") : t("Submit answer")}
        </button>
        <button
          type="button"
          className="question-skip"
          data-tooltip={t("Skip without an answer and let the Agent continue")}
          disabled={Boolean(submitting) || disabled}
          aria-busy={submitting === "decline" || undefined}
          onClick={() => void respond("decline")}
        >
          {submitting === "decline" ? t("Working…") : t("Skip")}
        </button>
        <button
          type="button"
          className="question-cancel"
          data-tooltip={t("Cancel this question")}
          disabled={Boolean(submitting) || disabled}
          aria-busy={submitting === "cancel" || undefined}
          onClick={() => void respond("cancel")}
        >
          {submitting === "cancel" ? t("Working…") : t("Cancel")}
        </button>
      </div>
    </div>
  );
}
