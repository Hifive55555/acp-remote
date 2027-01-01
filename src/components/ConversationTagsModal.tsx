import { useEffect, useMemo, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { TAG_COLOR_PALETTE, tagDisplayName } from "../lib/format";
import { t, useLocale } from "../lib/i18n";
import type { Conversation, ConversationTag } from "../lib/types";
import { Modal, Spinner } from "./ui";

/**
 * In-app tag editor for one conversation. Lists all user/plugin tags, lets the
 * user toggle assignments and create new tags, and persists the result through
 * the bridge instead of the unsupported window.prompt.
 */
export function ConversationTagsModal({
  conversation,
  tags,
  api,
  onClose,
  onToast,
  onManageTags,
  returnFocusTo,
}: {
  conversation: Conversation | null;
  tags: ConversationTag[];
  api: AcpRemoteBridge;
  onClose: () => void;
  onToast: (text: string, error?: boolean) => void;
  onManageTags?: () => void;
  returnFocusTo?: HTMLElement | null;
}) {
  useLocale();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [extraTags, setExtraTags] = useState<ConversationTag[]>([]);
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState(TAG_COLOR_PALETTE[0]);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const conversationId = conversation?.id ?? null;

  useEffect(() => {
    if (!conversationId) return;
    setSelected(new Set(conversation?.tagIds || []));
    setExtraTags([]);
    setNewTagName("");
    setNewTagColor(TAG_COLOR_PALETTE[0]);
    setCreating(false);
    setSaving(false);
    // Reset only when a different conversation is opened; snapshot updates
    // while the modal is open must not discard the user's checkbox changes.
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

  const selectableTags = useMemo(
    () => displayTags.filter((tag) => !tag.system),
    [displayTags],
  );
  const preservedTagIds = useMemo(() => {
    const systemTagIds = new Set(
      displayTags.filter((tag) => tag.system).map((tag) => tag.id),
    );
    systemTagIds.add("system:archived");
    return (conversation?.tagIds || []).filter((id) => systemTagIds.has(id));
  }, [conversation?.tagIds, displayTags]);

  if (!conversation) return null;

  const toggleTag = (tagId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      return next;
    });
  };

  const createTag = async () => {
    const name = newTagName.trim();
    if (!name || creating) return;
    setCreating(true);
    const result = await api.createConversationTag(name, newTagColor);
    setCreating(false);
    if (!result.ok || !result.tag) {
      onToast(result.error || t("Failed to create tag"), true);
      return;
    }
    const tag = result.tag;
    setExtraTags((current) =>
      current.some((item) => item.id === tag.id) ? current : [...current, tag],
    );
    setSelected((current) => new Set(current).add(tag.id));
    setNewTagName("");
    setNewTagColor(
      TAG_COLOR_PALETTE[
        (TAG_COLOR_PALETTE.indexOf(newTagColor) + 1) % TAG_COLOR_PALETTE.length
      ],
    );
    onToast(t("Tag created"));
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    const selectedUserIds = selectableTags
      .filter((tag) => selected.has(tag.id))
      .map((tag) => tag.id);
    const tagIds = [...new Set([...preservedTagIds, ...selectedUserIds])];
    const result = await api.setConversationTags(conversation.id, tagIds);
    setSaving(false);
    if (!result.ok) {
      onToast(result.error || t("Failed to update tags"), true);
      return;
    }
    onToast(t("Tags updated"));
    onClose();
  };

  return (
    <Modal
      title={t("Edit tags")}
      onClose={saving ? () => {} : onClose}
      returnFocusTo={returnFocusTo}
      footer={
        <>
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={saving}
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void save()}
            disabled={saving}
          >
            {saving ? <Spinner size={13} /> : null}
            {t("Save")}
          </button>
        </>
      }
    >
      <div className="field">
        <div className="field-label">{t("Conversation tags")}</div>
        {selectableTags.length > 0 ? (
          <div className="tag-option-list">
            {selectableTags.map((tag) => {
              const label = tagDisplayName(tag);
              return (
                <label key={tag.id} className="tag-option">
                  <input
                    type="checkbox"
                    checked={selected.has(tag.id)}
                    onChange={() => toggleTag(tag.id)}
                  />
                  <span
                    className="tag-color-dot"
                    style={{ background: tag.color }}
                    aria-hidden="true"
                  />
                  <span className="tag-option-name">{label}</span>
                </label>
              );
            })}
          </div>
        ) : (
          <div className="field-hint">{t("No tags yet. Create one below.")}</div>
        )}
      </div>
      <div className="field">
        <label className="field-label" htmlFor="conversation-new-tag-name">
          {t("Create a tag")}
        </label>
        <div className="input-row">
          <input
            id="conversation-new-tag-name"
            className="input"
            value={newTagName}
            onChange={(event) => setNewTagName(event.target.value)}
            maxLength={64}
            placeholder={t("Tag name")}
            disabled={creating}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void createTag();
              }
            }}
          />
          <input
            type="color"
            className="tag-color-input"
            value={newTagColor}
            aria-label={t("Tag color")}
            onChange={(event) => setNewTagColor(event.target.value)}
            disabled={creating}
          />
          <button
            type="button"
            className="btn"
            onClick={() => void createTag()}
            disabled={!newTagName.trim() || creating}
          >
            {creating ? <Spinner size={13} /> : null}
            {t("Create tag")}
          </button>
        </div>
        <div className="field-hint">{t("New tags are selected for this conversation.")}</div>
      </div>
      {onManageTags ? (
        <div>
          <button
            type="button"
            className="btn ghost sm"
            onClick={onManageTags}
            disabled={saving}
          >
            {t("Manage tags…")}
          </button>
        </div>
      ) : null}
    </Modal>
  );
}
