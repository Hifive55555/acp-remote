import { AlertTriangle, ArrowLeft, Check, RefreshCw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import {
  initialPluginPanelValues,
  normalizePluginPanelFields,
  pluginPanelListActionValues,
  validatePluginPanelFields,
  visiblePluginPanelFields,
} from "../lib/plugin-panel";
import type { PluginPanelSection, PluginPanelView as PluginPanelViewModel } from "../lib/types";
import { PluginFormFieldControl } from "./PluginFormFields";
import { PluginDonutChart, PluginGaugeCard, formatRatioPercent } from "./PluginVisuals";
import { Spinner } from "./ui";

type FormSection = Extract<PluginPanelSection, { type: "form" }>;
type ListItemAction = NonNullable<
  Extract<PluginPanelSection, { type: "list" }>["items"][number]["action"]
>;

function inputKey(value: Record<string, unknown>): string {
  try {
    return JSON.stringify(value ?? {});
  } catch {
    return "";
  }
}

function announcePluginAction(
  pluginId: string,
  panelId: string,
  actionId: string,
  result: { ok?: boolean; error?: string | null },
) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("acp-remote:plugin-action-complete", {
    detail: {
      pluginId,
      panelId,
      actionId,
      ok: result.ok === true,
      error: result.error || null,
    },
  }));
}

function PanelForm({
  section,
  onSubmit,
  onSubmittingChange,
  onPickDirectory,
  onPickFile,
  onInteraction,
  busy = false,
}: {
  section: FormSection;
  onSubmit: (values: Record<string, string>) => Promise<string | null>;
  onSubmittingChange?: (submitting: boolean) => void;
  onPickDirectory: () => Promise<string | null>;
  onPickFile: () => Promise<string | null>;
  /** Called when the user edits a field or triggers validation so stale success feedback clears. */
  onInteraction?: () => void;
  busy?: boolean;
}) {
  const fields = useMemo(() => normalizePluginPanelFields(section.fields), [section.fields]);
  const [values, setValues] = useState<Record<string, string>>(() =>
    initialPluginPanelValues(fields),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const disabled = submitting || busy;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    // The form is `noValidate` so Chromium's English native bubble never
    // appears in a localized UI. Validate visible fields here and render
    // localized, field-level errors that point at the invalid control.
    const visibleFields = visiblePluginPanelFields(fields, values);
    const validationErrors = validatePluginPanelFields(fields, values, t);
    if (Object.keys(validationErrors).length > 0) {
      setFieldErrors(validationErrors);
      setError(null);
      onInteraction?.();
      const firstInvalid = visibleFields.find((field) => validationErrors[field.name]);
      if (firstInvalid && typeof document !== "undefined") {
        const control = document.getElementById(`plugin-${section.id}-${firstInvalid.name}`);
        if (control instanceof HTMLElement) control.focus();
      }
      return;
    }
    setFieldErrors({});
    const submissionValues: Record<string, string> = {};
    for (const field of visibleFields) {
      submissionValues[field.name] = values[field.name] ?? "";
    }
    setSubmitting(true);
    onSubmittingChange?.(true);
    setError(null);
    try {
      const message = await onSubmit(submissionValues);
      if (message) setError(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
      onSubmittingChange?.(false);
    }
  };

  return (
    <form
      className="plugin-form"
      noValidate
      data-guide={section.id}
      aria-busy={submitting || undefined}
      onSubmit={(event) => void submit(event)}
    >
      {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
      {section.hint ? <div className="field-hint">{section.hint}</div> : null}
      {visiblePluginPanelFields(fields, values).map((field) => (
        <PluginFormFieldControl
          key={field.name}
          field={field}
          value={values[field.name] ?? ""}
          disabled={disabled}
          inputId={`plugin-${section.id}-${field.name}`}
          error={fieldErrors[field.name]}
          onChange={(next) => {
            onInteraction?.();
            setFieldErrors((current) => {
              if (!(field.name in current)) return current;
              const nextErrors = { ...current };
              delete nextErrors[field.name];
              return nextErrors;
            });
            setError(null);
            setValues((current) => ({ ...current, [field.name]: next }));
          }}
          onPickDirectory={onPickDirectory}
          onPickFile={onPickFile}
        />
      ))}
      {error ? (
        <div className="plugin-notice error" role="alert">
          <AlertTriangle size={13} />
          <span>{error}</span>
        </div>
      ) : null}
      <div className="plugin-form-actions">
        <button type="submit" className="btn primary sm" disabled={disabled}>
          {submitting ? <Spinner size={12} /> : null}
          {section.submitLabel || t("Submit")}
        </button>
      </div>
    </form>
  );
}

export function PluginPanelView({
  pluginId,
  panelId,
  title,
  api,
  onBack,
  backLabel = t("Back to plugins"),
  contextLabel,
  subnav,
  onActionComplete,
  onConversationOpen,
  onOpenPanel,
  onOpenSettings,
  kind = "panel",
  embedded = false,
  chrome,
}: {
  pluginId: string;
  panelId: string;
  title: string;
  api: AcpRemoteBridge;
  onBack?: () => void;
  backLabel?: string;
  /** Secondary identifier shown next to the title (for example the plugin name). */
  contextLabel?: string;
  /** Optional tab strip rendered below the title row (settings sub-pages). */
  subnav?: ReactNode;
  onActionComplete?: () => void;
  onConversationOpen?: (conversationId: string) => void;
  onOpenPanel?: (panelId: string) => void;
  onOpenSettings?: () => void;
  kind?: "panel" | "settings";
  /** Render only the contribution body, for embedding inside another dialog. */
  embedded?: boolean;
  /**
   * Header variant. `toolbar` keeps only the refresh action for dialogs that
   * already render their own title and close button.
   */
  chrome?: "full" | "toolbar" | "none";
}) {
  const [input, setInputState] = useState<Record<string, unknown>>({});
  // The latest target input, available to async actions after they finish.
  // State closures would otherwise keep a stale Host/Harness after a switch.
  const inputRef = useRef<Record<string, unknown>>({});
  const setInput = useCallback(
    (
      updater:
        | Record<string, unknown>
        | ((current: Record<string, unknown>) => Record<string, unknown>),
    ) => {
      setInputState((current) => {
        const next = typeof updater === "function" ? updater(current) : updater;
        inputRef.current = next;
        return next;
      });
    },
    [],
  );
  const [view, setView] = useState<PluginPanelViewModel | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [formResetKey, setFormResetKey] = useState(0);
  const [formSubmitting, setFormSubmitting] = useState(false);
  // Increment on every successful load so declarative forms remount with the
  // values returned by the core. Without this, switching Host/Harness keeps
  // the previous form state and could save it to the newly selected target.
  const [viewRevision, setViewRevision] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(
    async (nextInput: Record<string, unknown>) => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      setSuccessMessage(null);
      try {
        const result =
          kind === "settings"
            ? await api.renderPluginSettings(pluginId, panelId, nextInput)
            : await api.renderPluginPanel(pluginId, panelId, nextInput);
        if (seq !== loadSeqRef.current) return;
        if (result.ok && result.view) {
          setView(result.view);
          setViewRevision((revision) => revision + 1);
          const controls = result.view.controls || [];
          if (controls.length) {
            setInput((current) => {
              const next = { ...current };
              for (const control of controls) {
                if (next[control.id] === undefined) next[control.id] = control.value;
              }
              return next;
            });
          }
        } else {
          setError(result.error || t("Failed to load the plugin page"));
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    },
    [api, pluginId, panelId, kind],
  );

  useEffect(() => {
    // A different panel/plugin starts from a clean target; keep the ref and
    // state in sync so stale actions cannot reuse the previous target object.
    inputRef.current = {};
    setInputState({});
    void load({});
    // Only load once per opened panel; input changes trigger their own reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluginId, panelId, kind]);

  const refreshSilently = useCallback(async () => {
    if (loading || busyAction || formSubmitting) return;
    const nextInput = inputRef.current;
    const actionKey = inputKey(nextInput);
    const seq = loadSeqRef.current;
    try {
      const result =
        kind === "settings"
          ? await api.renderPluginSettings(pluginId, panelId, nextInput)
          : await api.renderPluginPanel(pluginId, panelId, nextInput);
      if (seq !== loadSeqRef.current) return;
      if (inputKey(inputRef.current) !== actionKey) return;
      if (result.ok && result.view) setView(result.view);
    } catch {
      /* keep the last view on transient polling failures */
    }
  }, [api, pluginId, panelId, kind, loading, busyAction, formSubmitting]);

  useEffect(() => {
    const interval = view?.autoRefreshMs;
    if (!interval || interval < 500) return;
    const timer = setInterval(
      () => void refreshSilently(),
      Math.min(Math.max(interval, 500), 10_000),
    );
    return () => clearInterval(timer);
  }, [view?.autoRefreshMs, refreshSilently]);

  const submitForm = useCallback(
    async (section: FormSection, values: Record<string, string>): Promise<string | null> => {
      const actionInput = inputRef.current;
      const actionKey = inputKey(actionInput);
      try {
        const action = { type: "submit", id: section.id, values };
        const result =
          kind === "settings"
            ? await api.pluginSettingsAction(pluginId, panelId, action, actionInput)
            : await api.pluginPanelAction(pluginId, panelId, action, actionInput);
        if (inputKey(inputRef.current) !== actionKey) {
          // The user switched Host/Harness while the request was in flight.
          // Never apply the old target's result to the new form.
          if (result.ok) onActionComplete?.();
          return null;
        }
        if (!result.ok) {
          setSuccessMessage(null);
          announcePluginAction(pluginId, panelId, section.id, result);
          // The action may have persisted settings or credentials before
          // failing (for example a failed sign-in after saving them). Refresh
          // sidebar/plugin views without clearing this form's error.
          onActionComplete?.();
          return result.error || t("Failed to save");
        }
        if (result.conversationId && onConversationOpen) {
          onConversationOpen(result.conversationId);
          return null;
        }
        setFormResetKey((key) => key + 1);
        await load(actionInput);
        setSuccessMessage(result.message || t("Saved"));
        announcePluginAction(pluginId, panelId, section.id, result);
        onActionComplete?.();
        return null;
      } catch (err) {
        if (inputKey(inputRef.current) !== actionKey) return null;
        return err instanceof Error ? err.message : String(err);
      }
    },
    [api, pluginId, panelId, load, onActionComplete, onConversationOpen, kind],
  );

  const runPanelAction = useCallback(
    async (
      actionId: string,
      values: Record<string, string> = {},
      openPanel?: string,
      openUrl?: string,
      copyText?: string,
      openSettings?: boolean,
    ) => {
      if (busyAction) return;
      if (openSettings) {
        onOpenSettings?.();
        return;
      }
      if (openPanel) {
        onOpenPanel?.(openPanel);
        return;
      }
      if (openUrl) {
        if (/^https?:\/\//i.test(openUrl)) {
          try {
            const result = await api.openExternal(openUrl);
            if (!result.ok) setError(result.error || t("Operation failed"));
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }
        return;
      }
      if (copyText !== undefined) {
        setError(null);
        setSuccessMessage(null);
        try {
          const result = await api.writeClipboard(copyText);
          if (result.ok) {
            setSuccessMessage(t("Copied"));
          } else {
            setError(result.error || t("Copy failed"));
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
        return;
      }
      const actionInput = inputRef.current;
      const actionKey = inputKey(actionInput);
      setBusyAction(actionId);
      setError(null);
      setSuccessMessage(null);
      try {
        const action = { type: "submit", id: actionId, values };
        const result =
          kind === "settings"
            ? await api.pluginSettingsAction(pluginId, panelId, action, actionInput)
            : await api.pluginPanelAction(pluginId, panelId, action, actionInput);
        if (inputKey(inputRef.current) !== actionKey) {
          // Target changed while the action ran: ignore stale success/error.
          if (result.ok) onActionComplete?.();
          return;
        }
        if (!result.ok) {
          announcePluginAction(pluginId, panelId, actionId, result);
          // Failed actions can still change stored config or credentials;
          // notify listeners so sidebar views refresh immediately while this
          // panel keeps showing the action's error.
          onActionComplete?.();
          // Health probes update client state (degraded/unavailable) even when
          // they fail. Reload the panel so the status rows reflect the new
          // snapshot immediately instead of staying on "not checked yet".
          if (actionId === "health") {
            await load(actionInput);
            if (inputKey(inputRef.current) !== actionKey) return;
          }
          setError(result.error || t("Plugin action failed"));
          return;
        }
        if (result.conversationId) {
          onConversationOpen?.(result.conversationId);
          return;
        }
        setFormResetKey((key) => key + 1);
        await load(actionInput);
        if (inputKey(inputRef.current) !== actionKey) return;
        if (result.message) setSuccessMessage(result.message);
        announcePluginAction(pluginId, panelId, actionId, result);
        onActionComplete?.();
      } catch (err) {
        if (inputKey(inputRef.current) !== actionKey) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [
      api,
      pluginId,
      panelId,
      load,
      onActionComplete,
      onConversationOpen,
      onOpenPanel,
      onOpenSettings,
      busyAction,
      kind,
    ],
  );

  const runListAction = useCallback(
    async (action: ListItemAction) => {
      if (!action) return;
      if (!action.pickDirectory) {
        await runPanelAction(action.id, action.values || {}, undefined, undefined, action.copyText);
        return;
      }
      if (busyAction) return;
      setBusyAction(action.id);
      setError(null);
      let directory: string | null = null;
      try {
        directory = await api.pickDirectory();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setBusyAction(null);
        return;
      }
      setBusyAction(null);
      const values = pluginPanelListActionValues(action, directory);
      if (!values) return;
      await runPanelAction(action.id, values);
    },
    [api, busyAction, runPanelAction],
  );

  const renderSection = (section: PluginPanelSection, index: number) => {
    switch (section.type) {
      case "metrics":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            <div className="plugin-metrics">
              {section.items.map((item, itemIndex) => (
                <div className="plugin-metric" key={`${item.label}-${itemIndex}`}>
                  <div className="plugin-metric-label">{item.label}</div>
                  <div className="plugin-metric-value">{item.value}</div>
                  {item.hint ? <div className="plugin-metric-hint">{item.hint}</div> : null}
                </div>
              ))}
            </div>
          </div>
        );
      case "rows":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            <div className="plugin-rows">
              {section.items.map((item, itemIndex) => (
                <div className="plugin-row" data-guide={item.guide} key={`${item.label}-${itemIndex}`}>
                  <div className="plugin-row-main">
                    <div className="plugin-row-label">{item.label}</div>
                    {item.hint ? <div className="plugin-row-hint">{item.hint}</div> : null}
                  </div>
                  <div className="plugin-row-value">{item.value}</div>
                </div>
              ))}
            </div>
          </div>
        );
      case "bars":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            <div className="plugin-bars">
              {section.items.map((item, itemIndex) => {
                const ratio =
                  typeof item.ratio === "number" && Number.isFinite(item.ratio)
                    ? Math.max(0, Math.min(1, item.ratio))
                    : null;
                return (
                  <div className="plugin-bar" key={`${item.label}-${itemIndex}`}>
                    <div className="plugin-bar-head">
                      <span className="plugin-bar-label">{item.label}</span>
                      <span className="plugin-bar-value">
                        {formatRatioPercent(ratio)}
                      </span>
                    </div>
                    <div className="plugin-bar-track" aria-hidden="true">
                      <div className="plugin-bar-fill" style={{ width: `${(ratio ?? 0) * 100}%` }} />
                    </div>
                    {item.caption ? <div className="plugin-bar-caption">{item.caption}</div> : null}
                  </div>
                );
              })}
            </div>
          </div>
        );
      case "gauges":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            {section.hint ? <div className="field-hint">{section.hint}</div> : null}
            <div className="plugin-gauges">
              {(section.items ?? []).map((item, itemIndex) => (
                <PluginGaugeCard key={`${item.label}-${itemIndex}`} item={item} />
              ))}
            </div>
          </div>
        );
      case "donut":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            {section.hint ? <div className="field-hint">{section.hint}</div> : null}
            <PluginDonutChart items={section.items ?? []} center={section.center} />
          </div>
        );
      case "table":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            <div className="plugin-table-wrap">
              <table className="plugin-table">
                <thead>
                  <tr>
                    {section.columns.map((column) => (
                      <th key={column.key}>{column.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {section.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {section.columns.map((column) => (
                        <td key={column.key}>{row[column.key] ?? "—"}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      case "notice":
        return (
          <div className={`plugin-notice ${section.tone || "info"}`} key={index}>
            {section.tone === "error" || section.tone === "warn" ? <AlertTriangle size={13} /> : null}
            <span>{section.text}</span>
          </div>
        );
      case "form":
        return (
          <PanelForm
            key={`${section.id}:${formResetKey}:${viewRevision}`}
            section={section}
            busy={loading || Boolean(busyAction)}
            onSubmit={(values) => submitForm(section, values)}
            onSubmittingChange={setFormSubmitting}
            onPickDirectory={() => api.pickDirectory()}
            onPickFile={() => api.pickFile()}
            onInteraction={() => setSuccessMessage(null)}
          />
        );
      case "list":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            {section.hint ? <div className="field-hint">{section.hint}</div> : null}
            <div className="plugin-list">
              {section.items.map((item, itemIndex) => {
                const content = (
                  <span className="plugin-list-main">
                    <span className="plugin-list-title">{item.title}</span>
                    {item.subtitle ? <span className="plugin-list-sub">{item.subtitle}</span> : null}
                  </span>
                );
                const meta = item.meta ? (
                  <span className="plugin-list-meta" title={item.meta}>
                    {item.meta}
                  </span>
                ) : null;
                const itemAction = item.action;
                if (!itemAction) {
                  return (
                    <div className="plugin-list-item" key={item.id ?? `${item.title}-${itemIndex}`}>
                      {content}
                      {meta}
                    </div>
                  );
                }
                const actionId = itemAction.id;
                if (itemAction.label || itemAction.pickDirectory) {
                  return (
                    <div className="plugin-list-item" key={item.id ?? `${item.title}-${itemIndex}`}>
                      {content}
                      {meta}
                      <button
                        type="button"
                        className="btn ghost sm"
                        data-guide={actionId.startsWith("install:") ? "install" : undefined}
                        disabled={Boolean(busyAction) || loading || formSubmitting}
                        onClick={() => void runListAction(itemAction)}
                      >
                        {busyAction === actionId ? <Spinner size={12} /> : null}
                        {itemAction.label || actionId}
                      </button>
                    </div>
                  );
                }
                return (
                  <button
                    type="button"
                    className="plugin-list-item clickable"
                    data-guide={actionId.startsWith("install:") ? "install" : undefined}
                    key={item.id ?? `${item.title}-${itemIndex}`}
                    disabled={Boolean(busyAction) || formSubmitting}
                    onClick={() =>
                      void runPanelAction(
                        actionId,
                        itemAction.values || {},
                        undefined,
                        undefined,
                        itemAction.copyText,
                      )
                    }
                  >
                    {content}
                    {meta}
                  </button>
                );
              })}
            </div>
          </div>
        );
      default:
        return null;
    }
  };

  const sections = view?.sections ?? [];
  const chromeMode = embedded ? "none" : (chrome ?? "full");
  const baseTitle = view?.title || title;
  const displayTitle =
    contextLabel && contextLabel.includes(baseTitle) ? contextLabel : baseTitle;
  const showContext =
    Boolean(contextLabel) &&
    !displayTitle.includes(contextLabel ?? "") &&
    !contextLabel!.includes(baseTitle);
  const refreshButton = (ghost: boolean) => (
    <button
      type="button"
      className={`btn sm${ghost ? " ghost" : ""}`}
      onClick={() => void load(input)}
      disabled={loading || Boolean(busyAction) || formSubmitting}
      aria-busy={loading || undefined}
    >
      {loading ? <Spinner size={12} /> : <RefreshCw size={12} aria-hidden="true" />}
      {t("Refresh")}
    </button>
  );

  return (
    <div
      className={`plugin-panel${embedded ? " embedded" : ""}`}
      style={view?.accent ? ({ "--plugin-accent": view.accent } as CSSProperties) : undefined}
      aria-busy={loading || undefined}
    >
      {chromeMode === "full" ? (
        <div className="plugin-panel-head">
          <button type="button" className="btn ghost sm" onClick={onBack}>
            <ArrowLeft size={13} aria-hidden="true" />
            {backLabel}
          </button>
          <div className="plugin-panel-title">
            {displayTitle}
            {showContext ? ` · ${contextLabel}` : ""}
          </div>
          {refreshButton(false)}
        </div>
      ) : chromeMode === "toolbar" ? (
        <div className="plugin-panel-head plugin-panel-head-toolbar">
          {refreshButton(true)}
        </div>
      ) : null}
      {subnav ? <div className="plugin-panel-subnav">{subnav}</div> : null}
      {view?.actions?.length ? (
        <div className="plugin-panel-actions">
          {view.actions.map((action, actionIndex) => (
            <button
              type="button"
              className={`btn sm ${action.primary ? "primary" : ""}`}
              data-guide={action.id === "health" ? "health" : undefined}
              data-guide-running={busyAction === action.id ? "true" : undefined}
              aria-busy={busyAction === action.id || undefined}
              key={`${action.id}:${actionIndex}`}
              disabled={Boolean(busyAction) || loading || formSubmitting || action.disabled === true}
              title={action.disabled ? action.disabledReason : undefined}
              data-tooltip={action.disabled ? action.disabledReason : undefined}
              onClick={() =>
                void runPanelAction(
                  action.id,
                  action.values || {},
                  action.openPanel,
                  action.openUrl,
                  action.copyText,
                  action.openSettings,
                )
              }
            >
              {busyAction === action.id ? <Spinner size={12} /> : null}
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
      {view?.controls?.length ? (
        <div className="plugin-panel-controls">
          {view.controls.map((control) => (
            <div
              className="segmented"
              key={control.id}
              style={{
                gridTemplateColumns: `repeat(${control.options.length || 1}, minmax(0, 1fr))`,
              }}
              role="group"
              aria-label={control.id}
            >
              {control.options.map((option) => (
                <button
                  type="button"
                  key={option.value}
                  className={
                    (input[control.id] ?? control.value) === option.value ? "active" : ""
                  }
                  disabled={loading || Boolean(busyAction) || formSubmitting}
                  onClick={() => {
                    const next = { ...input, [control.id]: option.value };
                    setInput(next);
                    // Clear the old target's view before loading the new one:
                    // if the request fails, the user must not be able to save
                    // stale values from the previous Host/Harness.
                    setView(null);
                    void load(next);
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : null}
      {successMessage ? (
        <div className="plugin-notice info" role="status">
          <Check size={13} />
          <span>{successMessage}</span>
        </div>
      ) : null}
      {error ? (
        <>
          <div className="plugin-notice error" role="alert">
            <AlertTriangle size={13} aria-hidden="true" />
            <span>{error}</span>
          </div>
          {chromeMode === "none" ? (
            <div className="plugin-local-actions">
              <button
                type="button"
                className="btn sm"
                onClick={() => void load(input)}
                disabled={loading}
                aria-busy={loading || undefined}
              >
                {loading ? <Spinner size={12} /> : <RefreshCw size={12} aria-hidden="true" />}
                {t("Retry")}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      {loading && !view ? (
        <div className="settings-loading">
          <Spinner size={16} />
          {t("Loading the plugin page…")}
        </div>
      ) : null}
      {sections.length > 0 ? (
        <div className="plugin-panel-body">{sections.map(renderSection)}</div>
      ) : null}
    </div>
  );
}
