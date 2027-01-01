import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { classifyError, type ErrorInfo } from "../../electron/lib/error-info.mjs";
import { t, useLocale } from "../lib/i18n";

export function isHarnessCredentialError(
  error?: string | null,
  info?: ErrorInfo | null,
): boolean {
  if (info?.kind === "auth") return true;
  if (!error) return false;
  return (
    /plugin harness is missing secrets/i.test(error) ||
    /authentication (?:is )?(?:required|needed|not configured|not set up)/i.test(error) ||
    /\b(?:not authenticated|unauthenticated)\b/i.test(error) ||
    /\b(?:login|sign[- ]?in) required\b/i.test(error) ||
    /(?:[A-Z][A-Z0-9_]+_API_KEY|api key|credentials?).*(?:not configured|missing|required)/i.test(error) ||
    /access token could not be refreshed|refresh token (?:was|has been|is) (?:revoked|expired|already used)|(?:log|sign) out and (?:sign|log) in again|you have been logged out|invalidated oauth token|token_revoked|刷新令牌.*(?:撤销|过期)|访问令牌.*无法刷新/i.test(error) ||
    /(?:需要认证|尚未认证|未认证|请先登录|缺少(?:认证|凭据|密钥))/i.test(error)
  );
}

/**
 * Structured error card: tells the user which layer failed (Harness config,
 * ACP process, model provider, connection, ...), what it means, and keeps the
 * raw technical detail available on demand.
 */
export function ErrorBanner({
  error,
  errorCode,
  info,
  compact,
  onConfigureCredentials,
  onOpenHarnessSettings,
  onRetry,
  announce = true,
}: {
  error?: string | null;
  errorCode?: string | null;
  info?: ErrorInfo | null;
  compact?: boolean;
  onConfigureCredentials?: () => void;
  onOpenHarnessSettings?: () => void;
  onRetry?: () => void;
  /** Set false when an ancestor already announces this error (role="alert"). */
  announce?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const locale = useLocale();
  const resolved = useMemo(() => {
    const detail = info?.detail || error;
    if (!detail) return info || null;
    return classifyError(detail, info?.code || errorCode || null, locale);
  }, [error, errorCode, info, locale]);
  if (!resolved) return null;
  const showOpenHarnessSettings =
    resolved.kind === "harness-runtime" && Boolean(onOpenHarnessSettings);
  const showActions = Boolean(
    onConfigureCredentials || showOpenHarnessSettings || onRetry,
  );
  const hasRecoveryAction = Boolean(onConfigureCredentials || showOpenHarnessSettings);
  const showDetail = Boolean(
    (resolved.detail && resolved.detail !== resolved.title) || resolved.code,
  );
  const detailText = resolved.code
    ? `[${resolved.code}]\n${resolved.detail || ""}`.trim()
    : resolved.detail;
  return (
    <div
      className={`error-card ${compact ? "compact" : ""}`}
      role={announce ? "alert" : undefined}
    >
      <div className="error-card-head">
        <AlertTriangle size={13} aria-hidden="true" />
        <span className="error-card-title">{resolved.title}</span>
      </div>
      {resolved.facts.length > 0 ? (
        <ul className="error-card-facts">
          {resolved.facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      ) : null}
      {showDetail || showActions ? (
        <div className="error-card-footer">
          {showDetail ? (
            <button
              type="button"
              className="error-detail-toggle"
              aria-expanded={open}
              aria-controls={detailId}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? (
                <ChevronDown size={12} aria-hidden="true" />
              ) : (
                <ChevronRight size={12} aria-hidden="true" />
              )}
              {t("Original error")}
            </button>
          ) : null}
          {showActions ? (
            <div className="error-card-actions">
              {onConfigureCredentials ? (
                <button type="button" className="btn sm primary" onClick={onConfigureCredentials}>
                  {t("Configure Harness credentials")}
                </button>
              ) : null}
              {showOpenHarnessSettings ? (
                <button
                  type="button"
                  className={`btn sm${onConfigureCredentials ? "" : " primary"}`}
                  onClick={onOpenHarnessSettings}
                >
                  {t("Open Harness settings")}
                </button>
              ) : null}
              {onRetry ? (
                <button
                  type="button"
                  className={`btn sm${hasRecoveryAction ? "" : " primary"}`}
                  onClick={onRetry}
                >
                  {t("Retry")}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {showDetail && open ? (
        <pre id={detailId} className="error-detail-pre">{detailText}</pre>
      ) : null}
    </div>
  );
}
