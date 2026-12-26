import { FileText, Folder, Slash } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { commandSuggestions, completionAt, expandTemplate, pathSuggestions, type CommandContext, type Suggestion } from "../lib/composer";
import type { Conversation, WorkspaceListResult } from "../lib/types";

function useDirectory(api: AcpRemoteBridge, id: string, directory?: string) {
  const [result, setResult] = useState<WorkspaceListResult>();
  useEffect(() => {
    setResult(undefined);
    if (directory == null) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api.listWorkspaceFiles(id, directory).then(
        (response) => { if (!cancelled) setResult({ ...response, path: directory }); },
        () => { if (!cancelled) setResult({ ok: false, path: directory, error: "无法列出工作区文件" }); },
      );
    }, 80);
    return () => {
      clearTimeout(timer);
      cancelled = true;
    };
  }, [api, id, directory]);
  return result?.path === directory ? result : undefined;
}

export function useComposerSuggestions({
  api, conversation, textarea, draft, onDraftChange, allowAttachments, context, onAction,
}: {
  api: AcpRemoteBridge;
  conversation: Conversation;
  textarea: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraftChange: (text: string) => void;
  allowAttachments: boolean;
  context: CommandContext;
  onAction: (item: Suggestion) => void;
}) {
  const id = useId();
  const nextCaret = useRef<number | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const completion = caret == null ? null : completionAt(draft, caret);
  const listing = useDirectory(api, conversation.id, completion?.kind === "path" ? completion.directory : undefined);
  const commands = conversation.availableCommands;
  const items = completion?.kind === "command"
    ? commandSuggestions(commands, completion.query, allowAttachments, context)
    : completion?.kind === "path" ? pathSuggestions(listing?.entries ?? [], completion.query) : [];
  const open = items.length > 0 || completion?.kind === "path";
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

  const expand = (item: Suggestion, args: string) => {
    const expanded = expandTemplate(item.insert!, args);
    nextCaret.current = expanded.caret;
    setCaret(null);
    onDraftChange(expanded.text);
    textarea.current?.focus();
  };

  const choose = (item: Suggestion) => {
    if (!completion || caret == null) return;
    const before = draft.slice(0, completion.start);
    const after = draft.slice(caret);
    setIndex(0);
    if (item.kind === "local") {
      setCaret(null);
      onDraftChange(before + after.trimStart());
      onAction(item);
      return;
    }
    if (item.kind === "template") return expand(item, after.trimStart());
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
    } else if (items.length && (key === "ArrowDown" || key === "ArrowUp")) {
      setIndex((active + (key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    } else if (items.length && (key === "Tab" || key === "Enter")) {
      choose(items[active]);
    } else if (!(key === "Enter" && !listing && completion?.kind === "path")) {
      return false;
    }
    event.preventDefault();
    return true;
  };

  // Typed templates expand for review before a second, explicit submit.
  const runLocal = (text: string) => {
    const name = /^\/(\S+)/.exec(text)?.[1];
    if (!name) return false;
    const [match] = commandSuggestions(commands, name, allowAttachments, context);
    if (match?.name !== name) return false;
    if (match.kind === "template") {
      expand(match, text.slice(name.length + 1).trimStart());
      return true;
    }
    if (match.kind !== "local" || text !== `/${match.name}`) return false;
    setCaret(null);
    onDraftChange("");
    onAction(match);
    return true;
  };

  const popup = open && (
    <div id={id} className="composer-suggestions" role="listbox"
      aria-label={completion?.kind === "path" ? "工作区文件" : "命令"}
      onMouseDown={(event) => event.preventDefault()}>
      {!items.length && <div className="composer-hint" role="status">
        {!listing ? "正在读取目录…" : listing.error || "没有匹配的文件"}
      </div>}
      {items.map((item, i) => {
        const isCommand = item.kind === "local" || item.kind === "harness" || item.kind === "template";
        const Icon = isCommand ? Slash : item.kind === "directory" ? Folder : FileText;
        return (
          <button type="button" key={`${item.kind}:${item.name}`} id={`${id}-${i}`}
            role="option" aria-selected={active === i} tabIndex={-1} title={item.detail}
            onClick={() => choose(item)}>
            <Icon size={13} />
            <span>{isCommand ? "/" : ""}{item.name}</span>
            <span>{item.detail}</span>
            {isCommand && <small>
              {item.kind === "template" ? "模板 · " : ""}
              {item.source || (item.kind === "local" ? "ACP Remote" : conversation.harnessKind)}
            </small>}
          </button>
        );
      })}
    </div>
  );
  return {
    popup, intercept, track, runLocal,
    textareaProps: {
      "aria-controls": open ? id : undefined,
      "aria-activedescendant": selectedId,
      "aria-autocomplete": "list" as const,
      onBlur: () => setCaret(null),
    },
  };
}
