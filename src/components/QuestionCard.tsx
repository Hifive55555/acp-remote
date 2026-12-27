import { Check, MessageCircleQuestion, ShieldAlert } from "lucide-react";
import { useMemo, useState } from "react";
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

  const renderOptions = (field: QuestionField) => {
    if (field.kind === "array") {
      const selected = Array.isArray(draft[field.name]) ? (draft[field.name] as string[]) : [];
      return (
        <div className="question-options" role="group" aria-label={field.title}>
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
                <span className="question-check">{active ? <Check size={12} /> : null}</span>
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
    return (
      <div className="question-options" role="radiogroup" aria-label={field.title}>
        {field.options.map((option) => {
          const active = selected === option.value;
          return (
            <button
              type="button"
              key={option.value}
              className={`question-option ${active ? "selected" : ""}`}
              role="radio"
              aria-checked={active}
              disabled={Boolean(submitting) || disabled}
              onClick={() => update(field.name, active ? "" : option.value)}
            >
              <span className="question-radio">{active ? <Check size={11} /> : null}</span>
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

  const renderControl = (field: QuestionField) => {
    if ((field.kind === "string" || field.kind === "array") && field.options.length > 0) {
      return renderOptions(field);
    }
    if (field.kind === "boolean") {
      return (
        <label className="question-checkbox">
          <input
            type="checkbox"
            checked={Boolean(draft[field.name])}
            disabled={Boolean(submitting) || disabled}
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
          className="question-input"
          type="number"
          value={value}
          min={field.min ?? undefined}
          max={field.max ?? undefined}
          step={field.kind === "integer" ? 1 : "any"}
          placeholder={field.kind === "integer" ? t("Enter an integer") : t("Enter a number")}
          disabled={Boolean(submitting) || disabled}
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
        className="question-input"
        rows={field.kind === "string" ? 2 : 3}
        value={value}
        placeholder={placeholder}
        disabled={Boolean(submitting) || disabled}
        onChange={(event) => onInput(event.target.value)}
      />
    );
  };

  return (
    <div className="question-card">
      <div className="question-head">
        <MessageCircleQuestion size={15} style={{ color: "var(--primary)" }} />
        {disabled ? t("Waiting for an answer") : t("Agent has a question for you")}
        {question.toolCallId ? <span className="question-kind">{t("Question")}</span> : null}
      </div>
      {question.message ? <div className="question-message">{question.message}</div> : null}
      {note ? (
        <div className="question-note">
          <ShieldAlert size={12} />
          <span>{note}</span>
        </div>
      ) : null}
      {form.fields.length > 0 ? (
        <div className="question-fields">
          {form.fields.map((field) => (
            <div className="question-field" key={field.name}>
              <div className="question-field-head">
                <span className="question-field-title">{field.title}</span>
                {field.required ? <span className="question-required">{t("Required")}</span> : null}
              </div>
              {field.description ? <div className="question-field-desc">{field.description}</div> : null}
              {renderControl(field)}
            </div>
          ))}
        </div>
      ) : (
        <div className="question-message">{t("This question card has no fields to fill in.")}</div>
      )}
      {error ? <div className="question-error">{error}</div> : null}
      <div className="question-actions">
        <button
          type="button"
          className="question-submit"
          disabled={Boolean(submitting) || disabled}
          onClick={() => void submit()}
        >
          {submitting === "accept" ? t("Submitting…") : t("Submit answer")}
        </button>
        <button
          type="button"
          className="question-skip"
          data-tooltip={t("Skip without an answer and let the Agent continue")}
          disabled={Boolean(submitting) || disabled}
          onClick={() => void respond("decline")}
        >
          {submitting === "decline" ? t("Working…") : t("Skip")}
        </button>
        <button
          type="button"
          className="question-cancel"
          data-tooltip={t("Cancel this question")}
          disabled={Boolean(submitting) || disabled}
          onClick={() => void respond("cancel")}
        >
          {submitting === "cancel" ? t("Working…") : t("Cancel")}
        </button>
      </div>
    </div>
  );
}
