import { useCallback, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { draftStorageKey, loadDraft, saveDraft } from "../lib/drafts";
import { t } from "../lib/i18n";
import { shortenPath } from "../lib/format";
import type { PendingConversation } from "../lib/new-conversation";
import type { PromptAttachment } from "../lib/types";
import { Composer } from "./Composer";

const noAction = () => {};
const cannotContinue = async () => false;

export function PendingConversationView({ api, pending, connected, sending, onSend }: {
  api: AcpRemoteBridge;
  pending: PendingConversation;
  connected: boolean;
  sending: boolean;
  onSend: (text: string, files?: PromptAttachment[]) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(() => loadDraft(pending.key, "workspace"));
  const changeDraft = useCallback((text: string) => {
    setDraft(text);
    saveDraft(pending.key, text, "workspace");
  }, [pending.key]);
  return (
    <>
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
      <div className="conversation-composer">
        <Composer
          api={api}
          pending
          conversation={{
            id: draftStorageKey(pending.key, "workspace"),
            status: sending ? "starting" : "idle",
            harnessKind: pending.harnessKind,
            harnessLabel: pending.harnessName,
            hostName: pending.hostName,
            configOptions: [],
            agentInfo: null,
          }}
          connected={connected}
          disabled={sending || !connected}
          draft={draft}
          onDraftChange={changeDraft}
          onSend={onSend}
          canContinue={false}
          onContinue={cannotContinue}
          onCancel={noAction}
          onSetOption={noAction}
        />
      </div>
    </>
  );
}
