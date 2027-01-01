import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { TAG_COLOR_PALETTE, tagDisplayName } from "../lib/format";
import { t, useLocale } from "../lib/i18n";
import type { ConversationTag } from "../lib/types";

/**
 * Settings → Conversations tag management: create tags, rename/recolor
 * existing user/plugin tags, and delete them with an inline confirmation.
 * System tags stay visible as read-only entries.
 */
export function ConversationTagsSettings({
  tags,
  api,
  onToast,
}: {
  tags: ConversationTag[];
  api: AcpRemoteBridge;
  onToast: (text: string, error?: boolean) => void;
}) {
  useLocale();
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState(TAG_COLOR_PALETTE[0]);
  const [creating, setCreating] = useState(false);

  const createTag = async () => {
    const name = newTagName.trim();
    if (!name || creating) return;
    setCreating(true);
    const result = await api.createConversationTag(name, newTagColor);
    setCreating(false);
    if (!result.ok) {
      onToast(result.error || t("Failed to create tag"), true);
      return;
    }
    setNewTagName("");
    setNewTagColor(
      TAG_COLOR_PALETTE[
        (TAG_COLOR_PALETTE.indexOf(newTagColor) + 1) % TAG_COLOR_PALETTE.length
      ],
    );
    onToast(t("Tag created"));
  };

  return (
    <div className="field">
      <div className="field-label">{t("Conversation tags")}</div>
      <div className="field-hint">
        {t("Tags are shown on conversation rows and can be used to filter or group the sidebar.")}
      </div>
      {tags.length > 0 ? (
        <div className="tag-manage-list">
          {tags.map((tag) =>
            tag.system ? (
              <div key={tag.id} className="tag-manage-row">
                <span
                  className="tag-color-dot"
                  style={{ background: tag.color }}
                  aria-hidden="true"
                />
                <span className="tag-manage-readonly">{tagDisplayName(tag)}</span>
                <span className="tag-system-badge">{t("System")}</span>
              </div>
            ) : (
              <TagManageRow key={tag.id} tag={tag} api={api} onToast={onToast} />
            ),
          )}
        </div>
      ) : (
        <div className="field-hint">{t("No tags yet. Create one below.")}</div>
      )}
      <div className="tag-create-row">
        <input
          className="input"
          value={newTagName}
          onChange={(event) => setNewTagName(event.target.value)}
          maxLength={64}
          placeholder={t("Tag name")}
          aria-label={t("Tag name")}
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
          className="btn sm"
          onClick={() => void createTag()}
          disabled={!newTagName.trim() || creating}
        >
          {t("Create tag")}
        </button>
      </div>
    </div>
  );
}

function TagManageRow({
  tag,
  api,
  onToast,
}: {
  tag: ConversationTag;
  api: AcpRemoteBridge;
  onToast: (text: string, error?: boolean) => void;
}) {
  const displayName = tagDisplayName(tag);
  const [draftName, setDraftName] = useState(tag.name);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    setDraftName(tag.name);
  }, [tag.name]);

  const trimmedName = draftName.trim();
  const dirty = trimmedName.length > 0 && trimmedName !== tag.name;

  const recolor = async (color: string) => {
    const result = await api.updateConversationTag(tag.id, { color });
    if (!result.ok) onToast(result.error || t("Failed to update tag"), true);
  };

  const rename = async () => {
    if (busy || !dirty) return;
    setBusy(true);
    const result = await api.updateConversationTag(tag.id, { name: trimmedName });
    setBusy(false);
    if (!result.ok) {
      onToast(result.error || t("Failed to update tag"), true);
      return;
    }
    onToast(t("Tag updated"));
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    const result = await api.deleteConversationTag(tag.id);
    setBusy(false);
    if (!result.ok) {
      onToast(result.error || t("Failed to delete tag"), true);
      return;
    }
    setConfirming(false);
    onToast(t("Tag deleted"));
  };

  return (
    <div className="tag-manage-row">
      <input
        type="color"
        className="tag-color-input"
        value={/^#[0-9a-f]{6}$/i.test(tag.color) ? tag.color : TAG_COLOR_PALETTE[0]}
        aria-label={t("Tag color for “{name}”", { name: displayName })}
        onChange={(event) => void recolor(event.target.value)}
      />
      <input
        className="input tag-manage-name"
        value={draftName}
        onChange={(event) => setDraftName(event.target.value)}
        maxLength={64}
        aria-label={t("Tag name for “{name}”", { name: displayName })}
        disabled={busy}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void rename();
          }
        }}
      />
      <button
        type="button"
        className="btn sm"
        onClick={() => void rename()}
        disabled={busy || !dirty}
      >
        {t("Save")}
      </button>
      {confirming ? (
        <>
          <span className="tag-manage-confirm">
            {t("Delete tag “{name}”?", { name: displayName })}
          </span>
          <button
            type="button"
            className="btn sm"
            onClick={() => setConfirming(false)}
            disabled={busy}
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="btn sm danger"
            onClick={() => void remove()}
            disabled={busy}
          >
            {t("Confirm delete")}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn sm ghost"
          onClick={() => setConfirming(true)}
          aria-label={t("Delete tag “{name}”", { name: displayName })}
          disabled={busy}
        >
          {t("Delete")}
        </button>
      )}
    </div>
  );
}
