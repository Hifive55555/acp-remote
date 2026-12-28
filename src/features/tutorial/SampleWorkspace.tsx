import { useEffect, useRef, type Dispatch, type ReactNode } from "react";
import {
  ArrowRight,
  Check,
  FileText,
  FolderOpen,
  Info,
  Laptop,
  PanelRight,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { BrandMark } from "../../components/ui";
import type { TutorialCopy } from "./copy";
import {
  README_ADDED_ITEMS,
  README_BASE_ITEMS,
  README_HEADER,
  SAMPLE_HARNESS,
  SAMPLE_PROJECT,
} from "./scenario";
import type { TutorialAction, TutorialState } from "./state";

type SampleWorkspaceProps = {
  state: TutorialState;
  dispatch: Dispatch<TutorialAction>;
  copy: TutorialCopy;
};

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

function Target({
  active,
  className,
  children,
}: {
  active: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cx(className, "tut-target", active && "tut-focus")}>{children}</div>
  );
}

function HostCard({ copy, active }: { copy: TutorialCopy; active: boolean }) {
  return (
    <Target active={active} className="tut-host-card">
      <span className="tut-host-icon">
        <Server size={15} />
      </span>
      <span className="tut-host-copy">
        <span className="tut-host-name">{copy["mock.host.name"]}</span>
        <span className="tut-host-state">
          <span className="tut-online-dot" aria-hidden="true" />
          {copy["mock.host.status"]}
        </span>
      </span>
    </Target>
  );
}

function Sidebar({
  step,
  copy,
}: {
  step: TutorialState["step"];
  copy: TutorialCopy;
}) {
  return (
    <aside className="tut-mock-sidebar" aria-label={copy["mock.workspace"]}>
      <div className="tut-side-brand">
        <span className="tut-side-mark">
          <BrandMark size={14} />
        </span>
        <span>ACP Remote</span>
      </div>

      <div className="tut-side-section">
        <div className="tut-side-label">{copy["mock.side.workspace"]}</div>
        <div className="tut-workspace-row">
          <FolderOpen size={14} />
          <span>{SAMPLE_PROJECT}</span>
        </div>
      </div>

      <div className="tut-side-section">
        <div className="tut-side-label">{copy["mock.side.conversations"]}</div>
        {step >= 3 ? (
          <div className="tut-side-conversation">
            <span className="tut-side-conversation-icon">
              <Sparkles size={12} />
            </span>
            <span>{copy["mock.conv.title"]}</span>
          </div>
        ) : (
          <div className="tut-side-empty">{copy["mock.side.none"]}</div>
        )}
      </div>

      <div className="tut-side-spacer" />
      <HostCard copy={copy} active={step === 1} />
    </aside>
  );
}

function MobileHost({ copy, active }: { copy: TutorialCopy; active: boolean }) {
  return (
    <Target active={active} className="tut-mobile-host">
      <span className="tut-host-icon">
        <Server size={14} />
      </span>
      <span className="tut-host-copy">
        <span className="tut-host-name">{copy["mock.host.name"]}</span>
        <span className="tut-host-state">
          <span className="tut-online-dot" aria-hidden="true" />
          {copy["mock.host.status"]}
        </span>
      </span>
    </Target>
  );
}

function Header({
  state,
  copy,
  dispatch,
}: {
  state: TutorialState;
  copy: TutorialCopy;
  dispatch: Dispatch<TutorialAction>;
}) {
  const previewAvailable = state.screen === "tour" && state.step === 5;

  return (
    <header className="tut-mock-head">
      <div className="tut-mock-heading">
        {state.step === 1 ? (
          <>
            <span className="tut-mock-title">{copy["mock.host.name"]}</span>
            <span className="tut-status-chip">
              <span className="tut-online-dot" aria-hidden="true" />
              {copy["mock.host.status"]}
            </span>
          </>
        ) : state.step === 2 ? (
          <span className="tut-mock-title">{copy["mock.setup.title"]}</span>
        ) : (
          <>
            <span className="tut-mock-title">{copy["mock.conv.title"]}</span>
            <span className="tut-context-chip">{copy["mock.conv.files"]}</span>
            <span className="tut-context-chip">{copy["mock.conv.commands"]}</span>
          </>
        )}
      </div>

      {previewAvailable ? (
        <button
          type="button"
          className={cx(
            "tut-preview-toggle",
            "tut-target",
            state.previewOpen ? "active" : "tut-focus",
          )}
          onClick={() =>
            dispatch({ type: state.previewOpen ? "closePreview" : "openPreview" })
          }
        >
          <PanelRight size={14} />
          {state.previewOpen
            ? copy["mock.header.closePreview"]
            : copy["mock.header.preview"]}
        </button>
      ) : null}
    </header>
  );
}

function HostOverview({ copy }: { copy: TutorialCopy }) {
  return (
    <div className="tut-host-overview">
      <div className="tut-host-badge">
        <Server size={15} />
        {copy["mock.host.name"]}
      </div>
      <h2>{copy["mock.host.title"]}</h2>
      <p>{copy["mock.host.lead"]}</p>

      <div className="tut-diagram" aria-label={`${copy["mock.host.a"]} → ${copy["mock.host.b"]}`}>
        <div className="tut-diagram-node">
          <span className="tut-diagram-icon">
            <Laptop size={18} />
          </span>
          <span className="tut-diagram-kicker">{copy["mock.host.a"]}</span>
          <strong>{copy["mock.host.aBody"]}</strong>
        </div>
        <span className="tut-diagram-arrow" aria-hidden="true">
          <ArrowRight size={17} />
        </span>
        <div className="tut-diagram-node server">
          <span className="tut-diagram-icon">
            <Server size={18} />
          </span>
          <span className="tut-diagram-kicker">{copy["mock.host.b"]}</span>
          <strong>{copy["mock.host.bBody"]}</strong>
        </div>
      </div>

      <div className="tut-fine-note">
        <ShieldCheck size={13} />
        <span>{copy["mock.host.prereq"]}</span>
      </div>
    </div>
  );
}

function ChoiceRow({
  icon,
  label,
  value,
}: {
  icon: ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="tut-setup-row">
      <span className="tut-setup-icon">{icon}</span>
      <div>
        <div className="tut-field-label">{label}</div>
        <div className="tut-field-value">{value}</div>
      </div>
    </div>
  );
}

function SetupStage({
  copy,
  dispatch,
}: {
  copy: TutorialCopy;
  dispatch: Dispatch<TutorialAction>;
}) {
  return (
    <div className="tut-setup">
      <div className="tut-setup-section">
        <ChoiceRow
          icon={<Server size={14} />}
          label={copy["mock.setup.host"]}
          value={copy["mock.host.name"]}
        />
        <ChoiceRow
          icon={<Sparkles size={14} />}
          label={copy["mock.setup.harness"]}
          value={SAMPLE_HARNESS}
        />
      </div>

      <Target active className="tut-setup-choices">
        <div className="tut-field-label">{copy["mock.setup.files"]}</div>
        <div className="tut-segmented" role="group" aria-label={copy["mock.setup.files"]}>
          <span className="active">
            <span className="tut-radio-dot" aria-hidden="true" />
            {copy["mock.setup.computerA"]}
          </span>
          <span>{copy["mock.setup.serverB"]}</span>
        </div>

        <div className="tut-field-label">{copy["mock.setup.commands"]}</div>
        <div className="tut-segmented three" role="group" aria-label={copy["mock.setup.commands"]}>
          <span>{copy["mock.setup.aOnly"]}</span>
          <span>{copy["mock.setup.bOnly"]}</span>
          <span className="active">
            <span className="tut-radio-dot" aria-hidden="true" />
            {copy["mock.setup.aAndB"]}
          </span>
        </div>
      </Target>

      <div className="tut-setup-workspace">
        <span className="tut-setup-icon">
          <FolderOpen size={14} />
        </span>
        <div>
          <div className="tut-field-label">{copy["mock.setup.workspace"]}</div>
          <div className="tut-field-value">{SAMPLE_PROJECT}</div>
        </div>
      </div>

      <div className="tut-fine-note">
        <Info size={13} />
        <span>{copy["mock.setup.note"]}</span>
      </div>

      <div className="tut-setup-actions">
        <button
          type="button"
          className="tut-button primary"
          onClick={() => dispatch({ type: "createConversation" })}
        >
          <Sparkles size={14} />
          {copy["mock.setup.create"]}
        </button>
      </div>
    </div>
  );
}

function ToolCard({
  icon,
  title,
  meta,
  status,
}: {
  icon: ReactNode;
  title: string;
  meta: string;
  status: string;
}) {
  return (
    <div className="tut-tool-card">
      <span className="tut-tool-icon">{icon}</span>
      <div className="tut-tool-info">
        <div className="tut-tool-title">{title}</div>
        <div className="tut-tool-meta">{meta}</div>
      </div>
      <span className="tut-tool-status">
        <Check size={12} />
        {status}
      </span>
    </div>
  );
}

function PermissionCard({
  state,
  copy,
  dispatch,
}: {
  state: TutorialState;
  copy: TutorialCopy;
  dispatch: Dispatch<TutorialAction>;
}) {
  const decided = state.decision !== null;
  return (
    <div
      className={cx(
        "tut-permission",
        "tut-target",
        state.step === 4 && "tut-focus",
        decided && "resolved",
      )}
    >
      <div className="tut-permission-head">
        <span className="tut-permission-alert">
          <ShieldAlert size={15} />
        </span>
        <span>{copy["mock.perm.head"]}</span>
        <span className="tut-permission-kind">{copy["mock.perm.kind"]}</span>
      </div>
      <div className="tut-permission-title">{copy["mock.perm.title"]}</div>
      <div className="tut-permission-detail">
        <span>{copy["mock.perm.file"]}</span>
        <span>{copy["mock.perm.change"]}</span>
      </div>
      <div className="tut-permission-sample">
        <ShieldCheck size={12} />
        {copy["mock.perm.sample"]}
      </div>

      {!decided ? (
        <div className="tut-permission-actions">
          <button
            type="button"
            className="tut-button"
            onClick={() => dispatch({ type: "decide", decision: "deny" })}
          >
            {copy["mock.perm.deny"]}
          </button>
          <button
            type="button"
            className="tut-button primary"
            onClick={() => dispatch({ type: "decide", decision: "allow" })}
          >
            <Check size={14} />
            {copy["mock.perm.allow"]}
          </button>
        </div>
      ) : (
        <div className={cx("tut-permission-result", state.decision === "allow" ? "allow" : "deny")}>
          {state.decision === "allow" ? <Check size={13} /> : <X size={13} />}
          {state.decision === "allow"
            ? copy["mock.perm.allowed"]
            : copy["mock.perm.denied"]}
        </div>
      )}
    </div>
  );
}

function ConversationStage({
  state,
  copy,
  dispatch,
}: {
  state: TutorialState;
  copy: TutorialCopy;
  dispatch: Dispatch<TutorialAction>;
}) {
  const sent = state.step >= 4;
  const chatScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.step !== 4 && state.step !== 5) return;
    const target = chatScrollRef.current?.querySelector(
      state.step === 4 ? ".tut-permission" : ".tut-final",
    );
    target?.scrollIntoView({ block: "center" });
  }, [state.step, state.decision]);

  return (
    <div className="tut-chat">
      <div className="tut-chat-scroll" ref={chatScrollRef}>
        {sent ? (
          <>
            <div className="tut-message user">
              <div className="tut-message-author">{copy["mock.message.you"]}</div>
              <div className="tut-message-bubble">{copy["mock.prompt.body"]}</div>
            </div>

            <div className="tut-message">
              <div className="tut-message-author">
                <span className="tut-avatar">
                  <Sparkles size={12} />
                </span>
                {copy["mock.message.harness"]}
              </div>
              <div className="tut-message-text">{copy["mock.assistant.plan"]}</div>
              <div className="tut-tool-stack">
                <ToolCard
                  icon={<FileText size={15} />}
                  title={copy["mock.tool.readTitle"]}
                  meta={copy["mock.tool.readMeta"]}
                  status={copy["mock.tool.readStatus"]}
                />
                <ToolCard
                  icon={<Terminal size={15} />}
                  title={copy["mock.tool.testTitle"]}
                  meta={copy["mock.tool.testMeta"]}
                  status={copy["mock.tool.testStatus"]}
                />
              </div>
              <div className="tut-message-text">{copy["mock.assistant.write"]}</div>
              <PermissionCard state={state} copy={copy} dispatch={dispatch} />
              {state.decision ? (
                <div className={cx("tut-message-text", "tut-final")}>
                  {state.decision === "allow"
                    ? copy["mock.assistant.allowed"]
                    : copy["mock.assistant.denied"]}
                </div>
              ) : null}
            </div>
          </>
        ) : (
          <div className="tut-chat-empty">
            <span className="tut-chat-empty-icon">
              <Sparkles size={22} />
            </span>
            <strong>{copy["mock.conv.emptyTitle"]}</strong>
            <p>{copy["mock.conv.emptyBody"]}</p>
          </div>
        )}
      </div>

      {!sent ? (
        <Target active className="tut-composer">
          <div className="tut-composer-label">{copy["mock.prompt.label"]}</div>
          <div className="tut-prompt">{copy["mock.prompt.body"]}</div>
          <div className="tut-composer-foot">
            <span className="tut-composer-hint">
              <Sparkles size={12} />
              {copy["rail.sample"]}
            </span>
            <button
              type="button"
              className="tut-button primary"
              onClick={() => dispatch({ type: "sendPrompt" })}
            >
              {copy["mock.prompt.send"]}
              <ArrowRight size={14} />
            </button>
          </div>
        </Target>
      ) : null}
    </div>
  );
}

function PreviewPane({
  state,
  copy,
  dispatch,
}: {
  state: TutorialState;
  copy: TutorialCopy;
  dispatch: Dispatch<TutorialAction>;
}) {
  const codeRef = useRef<HTMLDivElement>(null);
  const changed = state.decision === "allow";
  const lines = [
    ...README_HEADER,
    ...README_BASE_ITEMS,
    ...(changed ? README_ADDED_ITEMS : []),
  ];
  const addedFrom = README_HEADER.length + README_BASE_ITEMS.length;

  useEffect(() => {
    if (!changed) return;
    codeRef.current
      ?.querySelector(".tut-code-line.added")
      ?.scrollIntoView({ block: "nearest" });
  }, [changed]);

  return (
    <aside
      className={cx(
        "tut-preview-pane",
        "tut-target",
        state.step === 5 && "tut-focus",
      )}
      aria-label={copy["mock.preview.title"]}
    >
      <div className="tut-preview-head">
        <span className="tut-preview-file">
          <FileText size={15} />
        </span>
        <div className="tut-preview-title">
          <strong>{copy["mock.preview.title"]}</strong>
          <span>{copy["mock.preview.path"]}</span>
        </div>
        <button
          type="button"
          className="tut-icon-button"
          onClick={() => dispatch({ type: "closePreview" })}
          aria-label={copy["mock.header.closePreview"]}
          data-tooltip={copy["mock.header.closePreview"]}
        >
          <X size={15} />
        </button>
      </div>

      <div className="tut-preview-meta">
        {changed ? (
          <span className="tut-added-badge">
            <Sparkles size={11} />
            {copy["mock.preview.added"]}
          </span>
        ) : null}
        <span className={cx("tut-preview-result", changed ? "changed" : "unchanged")}>
          {changed ? copy["mock.preview.allowed"] : copy["mock.preview.denied"]}
        </span>
      </div>

      <div className="tut-preview-code" role="document" ref={codeRef}>
        {lines.map((line, index) => (
          <div
            key={`${index}-${line}`}
            className={cx(
              "tut-code-line",
              changed && index >= addedFrom && "added",
              line.startsWith("#") && "heading",
            )}
          >
            <span className="tut-line-number" aria-hidden="true">
              {index + 1}
            </span>
            <span className="tut-line-content">{line || "\u00a0"}</span>
          </div>
        ))}
      </div>

      <div className="tut-preview-foot">
        <ShieldCheck size={12} />
        {copy["mock.preview.note"]}
      </div>
    </aside>
  );
}

export function SampleWorkspace({ state, dispatch, copy }: SampleWorkspaceProps) {
  const conversationCreated = state.step >= 3;
  const previewAvailable = state.step === 5;

  return (
    <div className="tut-window" role="region" aria-label={copy["mock.workspace"]}>
      <div className="tut-window-bar">
        <span className="tut-window-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="tut-window-label">{copy["mock.workspace"]}</span>
      </div>

      <div className="tut-window-body">
        <Sidebar step={state.step} copy={copy} />

        <section className="tut-mock-main">
          <MobileHost copy={copy} active={state.step === 1} />
          <Header state={state} copy={copy} dispatch={dispatch} />

          <div className="tut-workarea">
            <div className="tut-primary-pane">
              {state.step === 1 ? <HostOverview copy={copy} /> : null}
              {state.step === 2 ? <SetupStage copy={copy} dispatch={dispatch} /> : null}
              {conversationCreated ? (
                <ConversationStage state={state} copy={copy} dispatch={dispatch} />
              ) : null}
            </div>

            {previewAvailable && state.previewOpen ? (
              <PreviewPane state={state} copy={copy} dispatch={dispatch} />
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
