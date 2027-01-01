import { AlertTriangle } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import {
  initialPluginFormFieldValue,
  isPluginFormFieldVisible,
  isPluginFormFieldMissing,
  normalizePluginFormField,
} from "../lib/plugin-panel";
import type {
  PluginConversationFormField,
  PluginConversationFormNotice,
  PluginConversationFormView,
} from "../lib/types";
import { PluginFormFieldControl } from "./PluginFormFields";
import { Spinner } from "./ui";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeField(raw: unknown): PluginConversationFormField | null {
  return normalizePluginFormField(raw, {
    fallbackType: null,
    requireLabel: true,
    preserveReloadOnChange: true,
  });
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
            next[field.name] = initialPluginFormFieldValue(field);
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

  const visibleFields = useMemo(
    () =>
      (view?.fields || []).filter((field) => isPluginFormFieldVisible(field, values)),
    [values, view],
  );
  const requiredMissing = useMemo(
    () =>
      visibleFields.some(
        (field) => field.required && isPluginFormFieldMissing(field, values[field.name]),
      ),
    [values, visibleFields],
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
    : loading
      ? view
        ? t("Updating the form…")
        : t("Loading the form…")
      : loadError
        ? ""
        : requiredMissing
          ? t("Fill in the required fields")
          : !submitAction && view
            ? t("This source cannot create a conversation right now.")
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
        (field) =>
          isPluginFormFieldVisible(field, currentValues) &&
          field.required &&
          isPluginFormFieldMissing(field, currentValues[field.name]),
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

export function PluginConversationFormBody({
  state,
  onChange,
  onReload,
  onPickDirectory,
  onPickFile,
}: {
  state: PluginConversationFormState;
  onChange: (name: string, value: string) => void;
  onReload: () => void;
  onPickDirectory: () => Promise<string | null>;
  onPickFile: () => Promise<string | null>;
}) {
  const formId = useId().replace(/:/g, "");
  const { view, values, loading, submitting, loadError, submitError } = state;
  const disabled = loading || submitting || Boolean(loadError);
  const fields = view
    ? (view.fields || []).filter((field) => isPluginFormFieldVisible(field, values))
    : [];

  const renderField = (field: PluginConversationFormField, index: number) => {
    return (
      <PluginFormFieldControl
        key={`${field.name}-${index}`}
        field={field}
        value={values[field.name] ?? field.value ?? ""}
        disabled={disabled}
        inputId={`${formId}-${index}`}
        onChange={(next) => onChange(field.name, next)}
        onPickDirectory={onPickDirectory}
        onPickFile={onPickFile}
      />
    );
  };

  return (
    <div
      className="plugin-conversation-form new-conversation-plugin-form"
      aria-busy={loading || undefined}
    >
      {loadError ? (
        <div className="plugin-form-error">
          <div className="plugin-notice error" role="alert">
            <AlertTriangle size={13} />
            <span>{loadError}</span>
          </div>
          <button type="button" className="btn sm" onClick={onReload} disabled={loading}>
            {loading ? <Spinner size={12} /> : null}
            {t("Retry")}
          </button>
        </div>
      ) : null}
      {loading ? (
        <div className="settings-loading" role="status" aria-live="polite">
          <Spinner size={12} />
          {view ? t("Updating the form…") : t("Loading the form…")}
        </div>
      ) : null}
      {view?.description ? (
        <div className="field-hint plugin-form-description">{view.description}</div>
      ) : null}
      {view?.notices?.map((notice, index) => (
        <div
          className={`plugin-notice ${notice.tone || "info"}`}
          role={
            notice.tone === "error" ? "alert" : notice.tone === "warn" ? "status" : undefined
          }
          key={index}
        >
          {notice.tone === "error" || notice.tone === "warn" ? <AlertTriangle size={13} /> : null}
          <span>{notice.text}</span>
        </div>
      ))}
      {fields.map(renderField)}
      {submitError ? (
        <div className="plugin-notice error" role="alert">
          <AlertTriangle size={13} />
          <span>{submitError}</span>
        </div>
      ) : null}
    </div>
  );
}
