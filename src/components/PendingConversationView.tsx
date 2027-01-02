import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { draftStorageKey, loadDraft, saveDraft } from "../lib/drafts";
import { t } from "../lib/i18n";
import { shortenPath } from "../lib/format";
import type { PendingConversation } from "../lib/new-conversation";
import type {
  ConfigOption,
  DraftOptionSelection,
  DraftOptionsResult,
  DraftWorkspaceScope,
  PromptAttachment,
  WorkspaceListResult,
} from "../lib/types";
import { Composer } from "./Composer";
import { ImageGalleryProvider } from "./ConversationImage";
import { ErrorBanner, isHarnessCredentialError } from "./ErrorBanner";
import type { ErrorInfo } from "../../electron/lib/error-info.mjs";

const noAction = () => {};
const cannotContinue = async () => false;

export function PendingConversationView({ api, pending, connected, sending, onSend, onOpenHarnessSettings }: {
  api: AcpRemoteBridge;
  pending: PendingConversation;
  connected: boolean;
  sending: boolean;
  onSend: (text: string, files?: PromptAttachment[], selections?: DraftOptionSelection[]) => Promise<boolean>;
  onOpenHarnessSettings?: (pluginId?: string) => void;
}) {
  const [draft, setDraft] = useState(() => loadDraft(pending.key, "workspace"));
  const [options, setOptions] = useState<ConfigOption[]>([]);
  const [sessionInfo, setSessionInfo] = useState<Pick<
    DraftOptionsResult,
    "availableCommands" | "promptCapabilities" | "agentInfo"
  > | null>(null);
  const [loading, setLoading] = useState(false);
  const [changing, setChanging] = useState(false);
  const [optionError, setOptionError] = useState("");
  const [optionErrorInfo, setOptionErrorInfo] = useState<ErrorInfo | null>(null);
  const [refresh, setRefresh] = useState(0);
  const selections = useRef<DraftOptionSelection[]>([]);
  const configure = pending.configure;
  useEffect(() => {
    selections.current = [];
    setOptions([]);
    setSessionInfo(null);
  }, [configure]);

  useEffect(() => {
    if (!pending.initialDraft) return;
    setDraft(pending.initialDraft);
    saveDraft(pending.key, pending.initialDraft, "workspace");
  }, [pending.initialDraft, pending.key]);

  const absorbResult = useCallback((result: DraftOptionsResult) => {
    setOptions(result.configOptions ?? []);
    setSessionInfo({
      availableCommands: result.availableCommands,
      promptCapabilities: result.promptCapabilities,
      agentInfo: result.agentInfo ?? null,
    });
  }, []);

  const request = useRef(0);
  useEffect(() => {
    setLoading(Boolean(configure && connected));
    setChanging(false);
    setOptionError("");
    setOptionErrorInfo(null);
    if (!configure || !connected) return;
    const revision = ++request.current;
    void Promise.resolve().then(() => {
      if (revision === request.current) return configure(selections.current);
    }).then((result) => {
      if (!result || revision !== request.current) return;
      if (!result.ok) {
        setOptionError(result.error || t("Could not load Harness options"));
        setOptionErrorInfo(result.errorInfo ?? null);
        return;
      }
      absorbResult(result);
    }).catch((error) => {
      if (revision === request.current) {
        setOptionError(error instanceof Error ? error.message : t("Could not load Harness options"));
        setOptionErrorInfo(null);
      }
    }).finally(() => {
      if (revision === request.current) setLoading(false);
    });
    return () => { request.current += 1; };
  }, [absorbResult, configure, connected, refresh]);

  const setOption = useCallback(async (id: string, currentValue: string) => {
    if (!configure || !connected || loading || changing || sending) return;
    const revision = ++request.current;
    setChanging(true);
    setOptionError("");
    setOptionErrorInfo(null);
    try {
      const result = await configure(selections.current, { id, currentValue });
      if (revision !== request.current) return;
      if (!result.ok) {
        setOptionError(result.error || t("Failed to update setting"));
        setOptionErrorInfo(result.errorInfo ?? null);
        return;
      }
      const updated = result.configOptions ?? [];
      const selectedIds = new Set([...selections.current.map((option) => option.id), id]);
      selections.current = updated.flatMap((option) =>
        selectedIds.has(option.id) && typeof option.currentValue === "string"
          ? [{ id: option.id, currentValue: option.currentValue }]
          : [],
      );
      absorbResult(result);
    } catch (error) {
      if (revision === request.current) {
        setOptionError(error instanceof Error ? error.message : t("Failed to update setting"));
        setOptionErrorInfo(null);
      }
    } finally {
      if (revision === request.current) setChanging(false);
    }
  }, [absorbResult, configure, connected, loading, changing, sending]);

  const send = useCallback((text: string, files?: PromptAttachment[]) =>
    onSend(text, files, selections.current), [onSend]);
  const changeDraft = useCallback((text: string) => {
    setDraft(text);
    saveDraft(pending.key, text, "workspace");
  }, [pending.key]);
  const workspaceScope = useMemo<DraftWorkspaceScope>(() =>
    pending.peerId && pending.workspaceId
      ? { peerId: pending.peerId, workspaceId: pending.workspaceId }
      : {
          profileId: pending.profileId,
          local: pending.local,
          filesSide: pending.filesSide,
          workspacePath: pending.workspacePath,
        },
  [pending.peerId, pending.workspaceId, pending.profileId, pending.local, pending.filesSide, pending.workspacePath]);
  const listWorkspaceFiles = useCallback(
    (directory: string): Promise<WorkspaceListResult> =>
      api.listDraftWorkspaceFiles(workspaceScope, directory),
    [api, workspaceScope],
  );
  return (
    <ImageGalleryProvider>
      <div className="transcript-wrap">
        <div className="transcript">
          <div className="transcript-inner">
            <div className="pending-conversation-intro">
              <h1>{pending.title}</h1>
              <p>{t("Start a conversation with {harness}", { harness: pending.harnessName })}</p>
              <p title={pending.workspacePath}>
                {t("Workspace for this conversation:")}{shortenPath(pending.workspacePath || pending.workspaceName, 64)}
              </p>
              <p>{t("The conversation is created when you send your first message.")}</p>
              {sending && <p role="status">{t("Creating…")}</p>}
            </div>
          </div>
        </div>
      </div>
      <div className="conversation-composer pending-conversation-composer">
        {loading || changing || optionError ? (
          <div className="pending-conversation-notice">
            <div className="composer-inner">
              {loading || changing ? (
                <p className="pending-conversation-notice-status" role="status">
                  {t(changing ? "Updating Harness options…" : "Loading Harness options…")}
                </p>
              ) : null}
              {optionError ? (
                <ErrorBanner
                  error={optionError}
                  errorCode={optionErrorInfo?.code ?? null}
                  info={optionErrorInfo}
                  onConfigureCredentials={
                    onOpenHarnessSettings && isHarnessCredentialError(optionError, optionErrorInfo)
                      ? () => onOpenHarnessSettings(pending.pluginId)
                      : undefined
                  }
                  onOpenHarnessSettings={
                    onOpenHarnessSettings
                      ? () => onOpenHarnessSettings(pending.pluginId)
                      : undefined
                  }
                  onRetry={() => setRefresh((value) => value + 1)}
                />
              ) : null}
            </div>
          </div>
        ) : null}
        <Composer
          api={api}
          pending
          conversation={{
            id: draftStorageKey(pending.key, "workspace"),
            status: sending || changing ? "starting" : "idle",
            harnessKind: pending.harnessKind,
            harnessLabel: pending.harnessName,
            hostName: pending.hostName,
            pluginId: pending.pluginId,
            configOptions: options,
            agentInfo: sessionInfo?.agentInfo ?? null,
            availableCommands: sessionInfo?.availableCommands,
            promptCapabilities: sessionInfo?.promptCapabilities,
            // A draft has no live session yet; the probe already supplied its
            // command catalog, so don't show the lazy "connect session" action.
            hostSessionActive: true,
          }}
          connected={connected}
          disabled={sending || !connected}
          draft={draft}
          onDraftChange={changeDraft}
          onSend={send}
          canContinue={false}
          onContinue={cannotContinue}
          onCancel={noAction}
          onSetOption={setOption}
          onOpenHarnessSettings={onOpenHarnessSettings}
          listWorkspaceFiles={listWorkspaceFiles}
          commandsLoading={loading}
        />
      </div>
    </ImageGalleryProvider>
  );
}
