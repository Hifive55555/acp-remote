import { FileText, Folder, Slash } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { commandSuggestions, completionAt, nativeCommands, pathSuggestions, type Suggestion } from "../lib/composer";
import { t } from "../lib/i18n";
import type { Conversation, WorkspaceListResult } from "../lib/types";

function useDirectory(
  api: AcpRemoteBridge,
  id: string,
  directory?: string,
  listFiles?: (directory: string) => Promise<WorkspaceListResult>,
) {
  const [result, setResult] = useState<WorkspaceListResult>();
  useEffect(() => {
    setResult(undefined);
    if (directory == null) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const pending = listFiles ? listFiles(directory) : api.listWorkspaceFiles(id, directory);
      pending.then(
        (response) => { if (!cancelled) setResult({ ...response, path: directory }); },
        () => { if (!cancelled) setResult({ ok: false, path: directory, error: t("Couldn't list workspace files") }); },
      );
    }, 80);
    return () => {
      clearTimeout(timer);
      cancelled = true;
    };
  }, [api, id, directory, listFiles]);
  return result?.path === directory ? result : undefined;
}

export function useComposerSuggestions({
  api, conversation, textarea, draft, onDraftChange, pending = false, listFiles, commandsLoading = false,
}: {
  api: AcpRemoteBridge;
  conversation: Pick<Conversation,
    "id" | "status" | "harnessKind" | "agentInfo" | "availableCommands" |
    "hostSessionActive" | "capabilityVersion"
  >;
  textarea: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (text: string) => void;
  pending?: boolean;
  /** Override workspace listing for draft conversations without a conversation id. */
  listFiles?: (directory: string) => Promise<WorkspaceListResult>;
  /** True while the draft probe is still discovering the Harness command list. */
  commandsLoading?: boolean;
}) {
  const id = useId();
  const nextCaret = useRef<number | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const completion = caret == null ? null : completionAt(draft, caret);
  const listing = useDirectory(
    api,
    conversation.id,
    completion?.kind === "path" ? completion.directory : undefined,
    listFiles,
  );
  const commands = nativeCommands(conversation);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState("");
  const lazy = !pending && conversation.hostSessionActive === false &&
    (!("shared" in conversation) || conversation.capabilityVersion === 1);
  const loading = connecting || conversation.status === "starting";
  const connect = async () => {
    if (loading) return;
    setConnecting(true);
    setConnectError("");
    try {
      const result = await api.connectSession(conversation.id);
      if (!result.ok) setConnectError(result.error || t("Failed to resume conversation"));
    } catch {
      setConnectError(t("Couldn't connect to Harness"));
    } finally {
      setConnecting(false);
    }
  };
  const items = completion?.kind === "command"
    ? commandSuggestions(commands, completion.query)
    : completion?.kind === "path" ? pathSuggestions(listing?.entries ?? [], completion.query) : [];
  const open = completion?.kind === "path" || (completion?.kind === "command" &&
    (items.length > 0 || !completion.query || (lazy && !completion.query.includes("/"))));
  const active = index < items.length ? index : 0;
  const selectedId = items.length ? `${id}-${active}` : undefined;

  useEffect(() => {
    if (selectedId) document.getElementById(selectedId)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  useLayoutEffect(() => {
    if (nextCaret.current == null) return;
    textarea.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  const track = (el: HTMLTextAreaElement) => {
    setCaret(el.selectionStart === el.selectionEnd ? el.selectionStart : null);
    if (caret !== el.selectionStart || draft !== el.value) setIndex(0);
  };

  const choose = (item: Suggestion) => {
    if (!completion || caret == null) return;
    const before = draft.slice(0, completion.start);
    const after = draft.slice(caret);
    setIndex(0);
    const value = before + (item.insert ?? `/${item.name}`);
    const dir = item.kind === "directory";
    const suffix = !dir && !after ? " " : "";
    nextCaret.current = value.length + (dir ? 0 : 1);
    setCaret(dir ? value.length : null);
    onDraftChange(value + suffix + after);
  };

  const intercept = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    const { key } = event;
    if (key === "Escape") {
      setCaret(null);
    } else if (completion?.kind === "command" && lazy && (key === "Tab" || key === "Enter")) {
      void connect();
    } else if (items.length && (key === "ArrowDown" || key === "ArrowUp")) {
      setIndex((active + (key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    } else if (items.length && (key === "Tab" || key === "Enter")) {
      choose(items[active]);
    } else if (!(key === "Enter" && !items.length &&
      (completion?.kind === "command" || (!listing && completion?.kind === "path")))) {
      return false;
    }
    event.preventDefault();
    return true;
  };

  const popup = open && (
    <div id={id} className="composer-suggestions" role="listbox"
      aria-label={completion?.kind === "path" ? t("Workspace files") : t("Commands")}
      onMouseDown={(event) => event.preventDefault()}>
      {completion?.kind === "command" && !items.length && (
        commandsLoading ? <div className="composer-hint" role="status">
          {t("Loading Harness commands…")}
        </div> : lazy ? <button type="button" role="option" aria-selected disabled={loading} onClick={() => void connect()}>
          {loading ? t("Loading Harness commands…") : t("Connect session and load native commands")}
          {connectError && <span>{connectError}</span>}
        </button> : <div className="composer-hint" role="status">
          {conversation.availableCommands?.length === 0 ? t("No commands available in this session") : conversation.agentInfo?.name === "deepseek-harness-acp"
            ? t("This DSH session doesn't provide native slash commands")
            : t("This session hasn't published native slash commands yet")}
        </div>
      )}
      {completion?.kind === "path" && !items.length && <div className="composer-hint" role="status">
        {!listing ? t("Reading directory…") : listing.error || t("No matching files")}
      </div>}
      {items.map((item, i) => {
        const isCommand = item.kind === "harness";
        const Icon = isCommand ? Slash : item.kind === "directory" ? Folder : FileText;
        return (
          <button type="button" key={`${item.kind}:${item.name}`} id={`${id}-${i}`}
            role="option" aria-selected={active === i} tabIndex={-1} data-tooltip={item.detail}
            onClick={() => choose(item)}>
            <Icon size={13} />
            <span>{isCommand ? "/" : ""}{item.name}</span>
            <span>{item.detail}</span>
            {isCommand && <small>{conversation.harnessKind}</small>}
          </button>
        );
      })}
    </div>
  );
  return {
    popup, intercept, track,
    textareaProps: {
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": selectedId,
      "aria-autocomplete": "list" as const,
      onBlur: () => setCaret(null),
    },
  };
}
