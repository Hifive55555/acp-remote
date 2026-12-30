import { Check, ChevronRight, Circle, ListTodo, Loader2 } from "lucide-react";
import { memo, useState } from "react";
import { t, useLocale } from "../lib/i18n";
import {
  loadConversationTodoCollapsed,
  saveConversationTodoCollapsed,
  sessionTodoProgress,
  type SessionTodoEntry,
} from "../lib/session-todo";

/**
 * Session-level TODO list pinned above the composer. It shows the current
 * plan from the Harness (DSH todo writes / SmartRouter TodoWrite) without
 * requiring the user to expand activity groups in the transcript. It starts
 * collapsed and remembers each conversation's expanded/collapsed state.
 */
export const SessionTodoList = memo(function SessionTodoList({
  conversationId,
  shared = false,
  entries,
}: {
  conversationId: string;
  shared?: boolean;
  entries: readonly SessionTodoEntry[];
}) {
  useLocale();
  const [collapsed, setCollapsed] = useState(() =>
    loadConversationTodoCollapsed(conversationId, shared),
  );
  if (entries.length === 0) return null;
  const { done, total } = sessionTodoProgress(entries);
  const running = entries.some((entry) => entry.status === "in_progress");
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    saveConversationTodoCollapsed(conversationId, next, shared);
  };
  return (
    <section
      className={`session-todo${collapsed ? " collapsed" : ""}`}
      aria-label={t("Session TODO list")}
    >
      <button
        type="button"
        className="session-todo-head"
        aria-expanded={!collapsed}
        onClick={toggle}
      >
        <span className="session-todo-icon">
          {running ? (
            <Loader2 size={13} className="spin" />
          ) : (
            <ListTodo size={13} />
          )}
        </span>
        <span className="session-todo-title">{t("TODO list")}</span>
        <span className="session-todo-count">
          {done}/{total}
        </span>
        <ChevronRight
          size={13}
          className={`disclosure-chevron${collapsed ? "" : " open"}`}
        />
      </button>
      {collapsed ? null : (
        <ol className="session-todo-list">
          {entries.map((entry, index) => (
            <li className={`session-todo-row ${entry.status}`} key={index}>
              <span className={`plan-mark ${entry.status}`}>
                {entry.status === "completed" ? (
                  <Check size={12} />
                ) : entry.status === "in_progress" ? (
                  <Loader2 size={11} className="spin" />
                ) : (
                  <Circle size={8} />
                )}
              </span>
              <span className="session-todo-text">{entry.content}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
});
