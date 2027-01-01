import { Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { tagDisplayName } from "../lib/format";
import { t, useLocale } from "../lib/i18n";
import type { Conversation, ConversationTag } from "../lib/types";
import { Modal, Spinner } from "./ui";

/**
 * In-app tag editor for one conversation. Tags are added as chips by typing a
 * name and pressing Enter; each chip can be removed with its × button. Every
 * change is persisted immediately, and only this conversation's tags are
 * edited (there is no global tag-management list).
 */
export function ConversationTagsModal({
  conversation,
  tags,
  api,
  onClose,
  onToast,
  returnFocusTo,
}: {
  conversation: Conversation | null;
  tags: ConversationTag[];
  api: AcpRemoteBridge;
  onClose: () => void;
  onToast: (text: string, error?: boolean) => void;
  returnFocusTo?: HTMLElement | null;
}) {
  useLocale();
  const conversationId = conversation?.id ?? null;
  const [selectedIds, setSelectedIds] = useState<string[]>(() => conversation?.tagIds || []);
  const [extraTags, setExtraTags] = useState<ConversationTag[]>([]);
  const [newTagName, setNewTagName] = useState("");
  const [pendingAction, setPendingAction] = useState<"add" | "remove" | null>(null);
  const saving = pendingAction !== null;

  useEffect(() => {
    if (!conversationId) return;
    setSelectedIds(conversation?.tagIds || []);
    setExtraTags([]);
    setNewTagName("");
    setPendingAction(null);
    // Reset only when a different conversation is opened; snapshot updates
    // while the modal is open must not discard the user's current edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  const displayTags = useMemo(() => {
    const byId = new Map<string, ConversationTag>();
    for (const tag of tags) byId.set(tag.id, tag);
    for (const tag of extraTags) {
      if (!byId.has(tag.id)) byId.set(tag.id, tag);
    }
    return [...byId.values()];
  }, [tags, extraTags]);

  const selectedTags = useMemo(() => {
    const ids = new Set(selectedIds);
    return displayTags.filter((tag) => ids.has(tag.id) && !tag.system);
  }, [displayTags, selectedIds]);

  if (!conversation) return null;

  const addTag = async () => {
    const name = newTagName.trim().replace(/\s+/g, " ");
    if (!name || saving) return;
    const existing = displayTags.find(
      (tag) =>
        !tag.system &&
        tagDisplayName(tag).toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    if (existing && selectedIds.includes(existing.id)) {
      setNewTagName("");
      return;
    }
    setPendingAction("add");
    try {
      let tag = existing;
      if (!tag) {
        const created = await api.createConversationTag(name);
        if (!created.ok || !created.tag) {
          onToast(created.error || t("Failed to create tag"), true);
          return;
        }
        tag = created.tag;
        setExtraTags((current) =>
          current.some((item) => item.id === tag!.id) ? current : [...current, tag!],
        );
      }
      const nextIds = selectedIds.includes(tag.id)
        ? selectedIds
        : [...selectedIds, tag.id];
      const result = await api.setConversationTags(conversation.id, nextIds);
      if (!result.ok) {
        onToast(result.error || t("Failed to update tags"), true);
        return;
      }
      setSelectedIds(nextIds);
      setNewTagName("");
    } catch (error) {
      onToast(error instanceof Error ? error.message : t("Failed to update tags"), true);
    } finally {
      setPendingAction(null);
    }
  };

  const removeTag = async (tagId: string) => {
    if (saving) return;
    const nextIds = selectedIds.filter((id) => id !== tagId);
    setPendingAction("remove");
    try {
      const result = await api.setConversationTags(conversation.id, nextIds);
      if (!result.ok) {
        onToast(result.error || t("Failed to update tags"), true);
        return;
      }
      setSelectedIds(nextIds);
    } catch (error) {
      onToast(error instanceof Error ? error.message : t("Failed to update tags"), true);
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <Modal
      title={t("Edit tags")}
      onClose={onClose}
      closeDisabled={saving}
      returnFocusTo={returnFocusTo}
      footer={
        <button
          type="button"
          className="btn"
          onClick={onClose}
          disabled={saving}
        >
          {t("Close")}
        </button>
      }
    >
      <div className="field">
        <div className="field-label">{t("Conversation tags")}</div>
        {selectedTags.length > 0 ? (
          <div className="tag-chip-list">
            {selectedTags.map((tag) => {
              const label = tagDisplayName(tag);
              return (
                <span
                  key={tag.id}
                  className="tag-chip"
                  style={{ color: tag.color, borderColor: tag.color }}
                >
                  <span className="tag-chip-label">{label}</span>
                  <button
                    type="button"
                    className="tag-chip-remove"
                    aria-label={t("Remove tag “{name}”", { name: label })}
                    disabled={saving}
                    onClick={() => void removeTag(tag.id)}
                  >
                    <X size={12} />
                  </button>
                </span>
              );
            })}
          </div>
        ) : (
          <div className="field-hint">
            {t("No tags yet. Type a tag and press Enter to add one.")}
          </div>
        )}
        <div className="tag-input-row">
          <input
            id="conversation-new-tag-name"
            className="input"
            value={newTagName}
            onChange={(event) => setNewTagName(event.target.value)}
            maxLength={64}
            placeholder={t("Type a tag and press Enter")}
            aria-label={t("Add tag")}
            disabled={saving}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void addTag();
              }
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={() => void addTag()}
            disabled={!newTagName.trim() || saving}
            aria-busy={pendingAction === "add" || undefined}
          >
            {pendingAction === "add" ? <Spinner size={13} /> : <Plus size={13} aria-hidden="true" />}
            {t("Add tag")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
