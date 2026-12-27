import { AlertTriangle, FolderOpen } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { baseName } from "../lib/format";
import { t } from "../lib/i18n";
import type {
  PluginConversationFormField,
  PluginConversationFormNotice,
  PluginConversationFormOption,
  PluginConversationFormView,
} from "../lib/types";
import { Dropdown } from "./Dropdown";
import { Spinner } from "./ui";

const FORM_FIELD_TYPES = new Set(["text", "password", "select", "radio", "directory"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeOption(raw: unknown): PluginConversationFormOption | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.value !== "string" || typeof raw.label !== "string") return null;
  return {
    value: raw.value,
    label: raw.label,
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    ...(typeof raw.meta === "string" ? { meta: raw.meta } : {}),
    ...(typeof raw.hint === "string" ? { hint: raw.hint } : {}),
    ...(raw.disabled === true ? { disabled: true } : {}),
  };
}

function normalizeField(raw: unknown): PluginConversationFormField | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name !== "string" || !raw.name) return null;
  if (typeof raw.type !== "string" || !FORM_FIELD_TYPES.has(raw.type)) return null;
  const type = raw.type as PluginConversationFormField["type"];
  if (typeof raw.label !== "string" || !raw.label) return null;
  const options = Array.isArray(raw.options)
    ? raw.options.map(normalizeOption).filter((item): item is PluginConversationFormOption => Boolean(item))
    : [];
  return {
    type,
    name: raw.name,
    label: raw.label,
    ...(typeof raw.value === "string" ? { value: raw.value } : {}),
    ...(typeof raw.placeholder === "string" ? { placeholder: raw.placeholder } : {}),
    ...(raw.required === true ? { required: true } : {}),
    ...(typeof raw.hint === "string" ? { hint: raw.hint } : {}),
    ...(raw.reloadOnChange === true ? { reloadOnChange: true } : {}),
    ...(options.length ? { options } : {}),
  };
}

function normalizeFormView(raw: unknown): PluginConversationFormView | null {
  if (!isRecord(raw)) return null;
  const fields = Array.isArray(raw.fields)
    ? raw.fields
        .map(normalizeField)
        .filter((item): item is PluginConversationFormField => Boolean(item))
    : [];
  const notices: PluginConversationFormNotice[] = Array.isArray(raw.notices)
    ? raw.notices.flatMap((item) => {
        if (!isRecord(item) || typeof item.text !== "string" || !item.text) return [];
        const tone =
          item.tone === "warn" || item.tone === "error" || item.tone === "info" ? item.tone : "info";
        return [{ tone, text: item.text }];
      })
    : [];
  const submit =
    isRecord(raw.submit) && typeof raw.submit.id === "string" && raw.submit.id
      ? {
          id: raw.submit.id,
          ...(typeof raw.submit.label === "string" ? { label: raw.submit.label } : {}),
          ...(typeof raw.submit.reason === "string" ? { reason: raw.submit.reason } : {}),
          ...(raw.submit.disabled === true ? { disabled: true } : {}),
        }
      : undefined;
  return {
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    ...(notices.length ? { notices } : {}),
    fields,
    ...(submit ? { submit } : {}),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type PluginConversationFormState = {
  view: PluginConversationFormView | null;
  values: Record<string, string>;
  loading: boolean;
  submitting: boolean;
  loadError: string | null;
  submitError: string | null;
  canSubmit: boolean;
  submitLabel: string;
  submitDisabledReason: string;
  changeValue: (name: string, value: string) => void;
  reload: () => void;
  submit: () => Promise<void>;
};

/**
 * Drives a form-mode New Conversation source. The client owns the values; the
 * plugin only renders fields and handles the submit action, so its form logic
 * stays stateless and testable outside the modal.
 */
export function usePluginConversationForm({
  active,
  pluginId,
  sourceId,
  api,
  onCreated,
  onClose,
}: {
  active: boolean;
  pluginId: string;
  sourceId: string;
  api: AcpRemoteBridge;
  onCreated: (conversationId: string) => void;
  onClose: () => void;
}): PluginConversationFormState {
  const rootActive = Boolean(active && pluginId && sourceId);
  const [view, setViewState] = useState<PluginConversationFormView | null>(null);
  const [values, setValuesState] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const viewRef = useRef<PluginConversationFormView | null>(null);
  const valuesRef = useRef<Record<string, string>>({});
  const seqRef = useRef(0);
  const submittingRef = useRef(false);
  const onCreatedRef = useRef(onCreated);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCreatedRef.current = onCreated;
    onCloseRef.current = onClose;
  }, [onCreated, onClose]);

  const load = useCallback(
    async (nextValues: Record<string, string>) => {
      if (!rootActive) return;
      const seq = ++seqRef.current;
      setLoading(true);
      setLoadError(null);
      setSubmitError(null);
      try {
        const result = await api.renderPluginConversationForm(pluginId, sourceId, {
          values: nextValues,
        });
        if (seq !== seqRef.current) return;
        if (!result.ok || !result.view) {
          setLoadError(result.error || t("Failed to load the plugin page"));
          return;
        }
        const normalized = normalizeFormView(result.view);
        if (!normalized) {
          setLoadError(t("The form returned by the plugin is invalid"));
          return;
        }
        const next: Record<string, string> = {};
        for (const field of normalized.fields || []) {
          if (typeof field.value === "string") next[field.name] = field.value;
          else if (Object.prototype.hasOwnProperty.call(nextValues, field.name)) {
            next[field.name] = nextValues[field.name];
          } else {
            next[field.name] = "";
          }
        }
        viewRef.current = normalized;
        valuesRef.current = next;
        setViewState(normalized);
        setValuesState(next);
      } catch (error) {
        if (seq === seqRef.current) setLoadError(errorMessage(error));
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [api, pluginId, rootActive, sourceId],
  );

  useEffect(() => {
    // Any in-flight request belongs to the previous source (or closed modal).
    seqRef.current += 1;
    viewRef.current = null;
    valuesRef.current = {};
    submittingRef.current = false;
    setViewState(null);
    setValuesState({});
    setLoadError(null);
    setSubmitError(null);
    setSubmitting(false);
    setLoading(false);
    if (!rootActive) return;
    void load({});
  }, [load, pluginId, rootActive, sourceId]);

  const changeValue = useCallback(
    (name: string, value: string) => {
      const current = viewRef.current;
      const field = current?.fields?.find((item) => item.name === name);
      const next = { ...valuesRef.current, [name]: value };
      valuesRef.current = next;
      setValuesState(next);
      setSubmitError(null);
      if (field?.reloadOnChange) void load(next);
    },
    [load],
  );

  const reload = useCallback(() => {
    if (rootActive) void load(valuesRef.current);
  }, [load, rootActive]);

  const requiredMissing = useMemo(
    () =>
      Boolean(
        (view?.fields || []).some(
          (field) => field.required && !String(values[field.name] ?? "").trim(),
        ),
      ),
    [values, view],
  );

  const submitAction = view?.submit;
  const canSubmit =
    rootActive &&
    Boolean(submitAction) &&
    !loading &&
    !submitting &&
    !loadError &&
    !requiredMissing &&
    submitAction?.disabled !== true;
  const submitLabel = submitAction?.label || t("Start Conversation");
  const submitDisabledReason = submitAction?.disabled
    ? submitAction.reason || t("This source cannot create a conversation right now.")
    : requiredMissing
      ? t("Fill in the required fields")
      : "";

  const submit = useCallback(async () => {
    const currentView = viewRef.current;
    const action = currentView?.submit;
    if (
      !rootActive ||
      !action ||
      action.disabled ||
      loading ||
      submittingRef.current ||
      loadError
    ) {
      return;
    }
    const currentValues = valuesRef.current;
    if (
      (currentView?.fields || []).some(
        (field) => field.required && !String(currentValues[field.name] ?? "").trim(),
      )
    ) {
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await api.pluginConversationFormAction(
        pluginId,
        sourceId,
        { type: "submit", id: action.id, values: currentValues },
        { values: currentValues },
      );
      if (!result.ok) {
        setSubmitError(result.error || t("Plugin action failed"));
        return;
      }
      if (result.conversationId) onCreatedRef.current(result.conversationId);
      onCloseRef.current();
    } catch (error) {
      setSubmitError(errorMessage(error));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [api, loadError, loading, pluginId, rootActive, sourceId]);

  return {
    view,
    values,
    loading,
    submitting,
    loadError,
    submitError,
    canSubmit,
    submitLabel,
    submitDisabledReason,
    changeValue,
    reload,
    submit,
  };
}

function DirectoryField({
  value,
  disabled,
  onPickDirectory,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onPickDirectory: () => Promise<string | null>;
  onChange: (value: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = async () => {
    setPicking(true);
    setError(null);
    try {
      const directory = await onPickDirectory();
      if (directory) onChange(directory);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPicking(false);
    }
  };
  const title = value ? baseName(value.replace(/\\/g, "/")) : t("No local folder selected");
  return (
    <>
      <div className={`workspace-box ${value ? "filled" : ""}`}>
        <span className="workspace-icon">
          <FolderOpen size={15} />
        </span>
        <div className="workspace-info">
          <div
            className="workspace-title"
            style={value ? undefined : { color: "var(--muted-foreground)", fontWeight: 500 }}
          >
            {title}
          </div>
          {value ? (
            <div className="workspace-path" data-tooltip={value}>
              {value}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className="btn sm"
          onClick={() => void pick()}
          disabled={disabled || picking}
        >
          {picking ? <Spinner size={12} /> : null}
          {value ? t("Change") : t("Choose Directory")}
        </button>
        {value ? (
          <button
            type="button"
            className="btn sm"
            onClick={() => onChange("")}
            disabled={disabled || picking}
          >
            {t("Clear")}
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="field-hint" role="alert" style={{ color: "var(--destructive)" }}>
          {error}
        </div>
      ) : null}
    </>
  );
}

export function PluginConversationFormBody({
  state,
  onChange,
  onReload,
  onPickDirectory,
}: {
  state: PluginConversationFormState;
  onChange: (name: string, value: string) => void;
  onReload: () => void;
  onPickDirectory: () => Promise<string | null>;
}) {
  const formId = useId().replace(/:/g, "");
  const { view, values, loading, submitting, loadError, submitError } = state;
  const disabled = loading || submitting || Boolean(loadError);

  const renderField = (field: PluginConversationFormField, index: number) => {
    const inputId = `${formId}-${index}`;
    const labelId = `${inputId}-label`;
    const value = values[field.name] ?? field.value ?? "";
    return (
      <div className="field" key={`${field.name}-${index}`}>
        {field.type === "text" || field.type === "password" ? (
          <label className="field-label" htmlFor={inputId}>
            {field.label}
          </label>
        ) : (
          <div className="field-label" id={labelId}>
            {field.label}
          </div>
        )}
        {field.type === "select" ? (
          <Dropdown
            id={inputId}
            className="select"
            value={value}
            options={(field.options || []).map((option) => ({
              value: option.value,
              label: option.label,
              disabled: option.disabled,
            }))}
            ariaLabel={field.label}
            placeholder={field.placeholder}
            disabled={disabled}
            onChange={(next) => onChange(field.name, next)}
          />
        ) : field.type === "radio" ? (
          <div className="harness-pick" role="group" aria-labelledby={labelId}>
            {(field.options || []).map((option) => {
              const selected = value === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  className={`harness-option plugin-choice-option ${selected ? "selected" : ""}`}
                  aria-pressed={selected}
                  disabled={disabled || option.disabled}
                  onClick={() => onChange(field.name, option.value)}
                >
                  <span className="harness-info plugin-choice-info">
                    <span className="harness-name">{option.label}</span>
                    {option.description ? (
                      <span className="plugin-choice-description">{option.description}</span>
                    ) : null}
                    {option.meta ? <span className="plugin-choice-meta">{option.meta}</span> : null}
                    {option.hint ? <span className="plugin-choice-hint">{option.hint}</span> : null}
                  </span>
                  <span className="harness-side">
                    <span className="radio-dot" />
                  </span>
                </button>
              );
            })}
          </div>
        ) : field.type === "directory" ? (
          <DirectoryField
            value={value}
            disabled={disabled}
            onPickDirectory={onPickDirectory}
            onChange={(next) => onChange(field.name, next)}
          />
        ) : (
          <input
            id={inputId}
            className="input"
            type={field.type === "password" ? "password" : "text"}
            value={value}
            placeholder={field.placeholder}
            required={field.required}
            disabled={disabled}
            autoComplete={field.type === "password" ? "off" : "on"}
            onChange={(event) => onChange(field.name, event.target.value)}
          />
        )}
        {field.hint ? <div className="field-hint">{field.hint}</div> : null}
      </div>
    );
  };

  return (
    <div className="plugin-conversation-form">
      {loadError ? (
        <>
          <div className="plugin-notice error" role="alert">
            <AlertTriangle size={13} />
            <span>{loadError}</span>
          </div>
          <div>
            <button type="button" className="btn sm" onClick={onReload} disabled={loading}>
              {loading ? <Spinner size={12} /> : null}
              {t("Retry")}
            </button>
          </div>
        </>
      ) : null}
      {loading ? (
        <div className="settings-loading">
          <Spinner size={12} />
          {view ? t("Updating the form…") : t("Loading the form…")}
        </div>
      ) : null}
      {view?.notices?.map((notice, index) => (
        <div className={`plugin-notice ${notice.tone || "info"}`} key={index}>
          {notice.tone === "error" || notice.tone === "warn" ? <AlertTriangle size={13} /> : null}
          <span>{notice.text}</span>
        </div>
      ))}
      {view?.fields?.map(renderField)}
      {submitError ? (
        <div className="plugin-notice error" role="alert">
          <AlertTriangle size={13} />
          <span>{submitError}</span>
        </div>
      ) : null}
    </div>
  );
}
