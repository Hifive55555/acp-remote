import { createHash } from "node:crypto";
import { PeerError } from "./peer-protocol.mjs";
import { t } from "../i18n.mjs";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const reject = () => { throw new PeerError("EINVAL", t("This shared action is unavailable. Refresh and try again.")); };
const text = (s, size = 128) => typeof s === "string" && s.length <= size ? s : "";

function declarations(owner, conv) {
  if (!conv.pluginId) return [];
  const plugin = owner.pluginManager.plugins.find(p => p.id === conv.pluginId && p.status === "active");
  return (plugin?.peer || []).map(item => ({
    ...item,
    key: digest([plugin.id, plugin.version, item.id, item.placement, conv.harnessId, conv.pluginConnectionId]),
  }));
}

export function peerContributions(conv, scope) {
  return declarations(this, conv)
    .filter(item => (item.placement === "create") === (scope === "create"))
    .map(({ key, title, placement }) => ({ key, title, placement }));
}

// Only plain text and bounded native fields cross the boundary. Do not forward
// plugin views, action ids, diagnostics, hidden inputs or provider credentials.
export function publicForm(view) {
  if (!Array.isArray(view?.fields) || view.fields.length > 12) reject();
  const names = new Set();
  const fields = view.fields.map(f => {
    if (!/^[a-z][a-zA-Z0-9_]{0,47}$/.test(text(f?.name)) || names.has(f.name)
        || !text(f.label) || !["text", "select"].includes(f.type)) reject();
    names.add(f.name);
    const field = { type: f.type, name: f.name, label: f.label, required: f.required === true };
    if (f.type === "select") {
      if (!Array.isArray(f.options) || !f.options.length || f.options.length > 100) reject();
      field.options = f.options.map(o => {
        if (!text(o?.value) || !text(o.label)) reject();
        return { value: o.value, label: o.label };
      });
    }
    return field;
  });
  return { fields, description: text(view.description, 1024), revision: digest([view.scope, fields, view.description]) };
}

function validatedValues(fields, values) {
  if (!values || typeof values !== "object" || Array.isArray(values)) reject();
  const result = Object.create(null);
  for (const { name, required, options } of fields) {
    const value = Object.hasOwn(values, name) ? values[name] : "";
    if (typeof value !== "string" || value.length > 512 || (required && !value.trim())
        || (options && value && !options.some(o => o.value === value))) reject();
    result[name] = value;
  }
  if (Object.keys(values).some(k => !Object.hasOwn(result, k))) reject();
  return result;
}

export async function runPeerContribution(params, ctx) {
  const { conversationId, messageId, key, workspaceId, revision, values } = params;
  const conv = this.peerSharedConversation({ conversationId }, { write: true });
  const item = declarations(this, conv).find(i => i.key === key);
  if (!item || !this.peerStore.getPeer(ctx.peerId)) reject();
  const creating = item.placement === "create";
  if (creating && !this.peerWorkspaces().find(w => w.id === workspaceId && w.forms.some(f =>
    f.key === key && f.conversationId === conversationId))) reject();
  if (item.placement === "message" && !conv.messages.some(m => m.id === messageId)) reject();
  const input = {
    conversationId: conv.id, nativeSessionId: conv.nativeSessionId, connectionId: conv.pluginConnectionId,
    workspace: conv.workspaceLocal, harnessId: conv.harnessId,
    ...(creating ? { workspaceSessions: this.state.conversations.filter(c =>
      c.pluginId === conv.pluginId && c.pluginConnectionId === conv.pluginConnectionId &&
      c.profileId === conv.profileId && c.workspaceLocal === conv.workspaceLocal &&
      c.harnessId === conv.harnessId && c.nativeSessionId
    ).map(c => c.nativeSessionId) } : {}),
    ...(item.placement === "message" ? { messageId } : {}),
  };
  const payload = { pluginId: conv.pluginId, panelId: item.id, input };
  const child = this.pluginManager.child;
  const request = method => this.pluginManager.requestHost(method, payload, 45000).catch(reject);
  const view = await request("peer.render");
  const form = publicForm(view);
  if (child !== this.pluginManager.child || this.peerSharedConversation(params, { write: true }) !== conv ||
      !this.peerStore.getPeer(ctx.peerId) || input.nativeSessionId !== conv.nativeSessionId ||
      input.workspace !== conv.workspaceLocal || !declarations(this, conv).some(i => i.key === key)) reject();
  if (revision === undefined) return { form };
  if (revision !== form.revision || item.placement === "status") reject();
  payload.action = { values: validatedValues(form.fields, values), scope: view.scope };
  const result = await request("peer.action");
  if (!result?.ok) reject();
  if (!creating) return { done: true };
  const created = this.peerSharedConversation({ conversationId: result.conversationId }, { write: true });
  if (created.pluginId !== conv.pluginId || created.pluginConnectionId !== conv.pluginConnectionId ||
      created.workspaceLocal !== input.workspace || created.profileId !== conv.profileId) reject();
  return { conversationId: created.id };
}
