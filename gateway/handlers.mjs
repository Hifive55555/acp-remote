import { gateway } from "./native.mjs";
import { validateNetworkProxySettings } from "../electron/lib/ipc-input.mjs";

import { join } from "node:path";
import { DraftStore } from "../electron/lib/drafts.mjs";
import { classifyError } from "../electron/lib/error-info.mjs";
import { getLocale, setLocale, t } from "../electron/lib/i18n.mjs";
import { matchLocale } from "../electron/lib/locale.mjs";
import { listSystemFonts } from "../electron/lib/system-fonts.mjs";
import {
  validateContinuePayload,
  validateSetPinnedPayload,
  validateCreateConversation,
  validateConfigureNewConversationPayload,
  validateCreateSharedConversationPayload,
  validateConfigureSharedConversationPayload,
  validateConfirmPairPayload,
  validateConversationHistoryOptions,
  validateDraftPayload,
  validateId,
  validateMessageAttachmentPayload,
  validateOpenExternalUrl,
  validateOptionalId,
  validatePeerApprovePayload,
  validatePeerPairPayload,
  validatePeerSettingsPatch,
  validatePermissionPayload,
  validatePluginActionPayload,
  validatePluginMarketPayload,
  validatePluginTogglePayload,
  validatePluginViewPayload,
  validateProfile,
  validatePromptPayload,
  validateQuestionPayload,
  validateRenamePayload,
  validateSetOptionPayload,
  validateSwitchHostPayload,
  validateWorkspaceListPayload,
  validateWorkspaceReadPayload,
} from "../electron/lib/ipc-input.mjs";

export function createBridgeHandlers({ controller, stateDir, updateState }) {
  let draftStore = null;
  const drafts = () => {
    if (!draftStore) draftStore = new DraftStore(join(stateDir, "drafts.json"));
    return draftStore;
  };
  const updateUnavailable = () => ({
    ok: false,
    error: updateState?.reason || t("Update service unavailable"),
  });

  /** Same contract as main.mjs: errors become { ok:false, error, errorInfo }. */
  const handle = (fn) => async (...args) => {
    try {
      const result = await fn(...args);
      if (
        result &&
        typeof result === "object" &&
        result.ok === false &&
        typeof result.error === "string" &&
        !result.errorInfo
      ) {
        return {
          ...result,
          errorInfo: classifyError(result.error, result.errorCode || null, getLocale()),
        };
      }
      return result;
    } catch (error) {
      const message = error?.message ? String(error.message) : String(error);
      return {
        ok: false,
        error: message,
        errorInfo: classifyError(error, error?.code || null, getLocale()),
      };
    }
  };

  return {
    "app:state": handle(() => controller.getRendererSnapshot()),
    "peer:gateway": handle((options) => gateway(controller, options)),
    "app:setLocale": handle(async (locale) => {
      const next = matchLocale(locale);
      if (!next) return { ok: false, error: t("Unsupported interface language") };
      setLocale(next);
      process.env.ACP_REMOTE_LOCALE = next;
      return controller.setLocale(next);
    }),
    "app:setNetworkProxy": handle((options) => controller.setNetworkProxy(validateNetworkProxySettings(options))),
    "app:pickFile": handle(() => null),
    "drafts:get": handle(() => ({ ok: true, drafts: drafts().snapshot() })),
    "drafts:set": handle((payload) => {
      const draft = validateDraftPayload(payload);
      return drafts().set(draft.conversationId, draft.shared, draft.text);
    }),
    "app:fonts": handle(() => listSystemFonts()),
    // There is no native folder dialog on the gateway host. The web bridge
    // replaces this with a prompt for an absolute path on that host.
    "app:pickDirectory": handle(async () => null),
    "app:openExternal": handle(async (url) => {
      validateOpenExternalUrl(url);
      return { ok: true };
    }),
    "app:updateState": handle(() => updateState),
    "app:updateCheck": handle(async () => updateUnavailable()),
    "app:updateDownload": handle(async () => updateUnavailable()),
    "app:updateInstall": handle(async () => updateUnavailable()),

    "conversation:getMessages": handle((conversationId, options) =>
      controller.getConversationMessages(
        validateId(conversationId, t("conversation ID")),
        validateConversationHistoryOptions(options),
      ),
    ),
    "host:connect": handle((profile) => controller.connectProfile(validateProfile(profile))),
    "host:disconnect": handle((profileId) =>
      controller.disconnect(validateOptionalId(profileId, t("server ID"))),
    ),
    "host:refresh": handle((profileId) =>
      controller.refreshHarnesses(validateOptionalId(profileId, t("server ID"))),
    ),
    "host:rememberProfile": handle((profileId) =>
      controller.setLastHostProfile(validateId(profileId, t("server ID"))),
    ),
    "conversation:create": handle((opts) => controller.createConversation(validateCreateConversation(opts))),
    "conversation:configureNew": handle((input) => {
      const { options, selections, change } = validateConfigureNewConversationPayload(input);
      return controller.configureNewConversation(options, selections, change);
    }),
    "workspace:list": handle((payload) => {
      const { conversationId, path } = validateWorkspaceListPayload(payload);
      return controller.listWorkspaceFiles(conversationId, path);
    }),
    "workspace:read": handle((payload) => {
      const { conversationId, path } = validateWorkspaceReadPayload(payload);
      return controller.readWorkspaceFile(conversationId, path);
    }),
    "workspace:reveal": handle(async (payload) => {
      const { conversationId, path } = validateWorkspaceReadPayload(payload);
      const result = await controller.resolveWorkspaceFileForReveal(conversationId, path);
      if (!result.ok || !result.path) return result;
      return { ok: false, error: t("Reveal in file manager is not available through the web gateway test.") };
    }),
    "message:readAttachment": handle((payload) => {
      const { conversationId, attachmentId } = validateMessageAttachmentPayload(payload);
      return controller.readMessageAttachment(conversationId, attachmentId);
    }),
    "conversation:switchHost": handle((payload) => {
      const { conversationId, profileId } = validateSwitchHostPayload(payload);
      return controller.switchConversationHost(conversationId, profileId);
    }),
    "conversation:connect": handle((conversationId) =>
      controller.connectSession(validateId(conversationId, t("conversation ID"))),
    ),
    "conversation:refreshOptions": handle((conversationId) =>
      controller.refreshConversationOptions(validateId(conversationId, t("conversation ID"))),
    ),
    "conversation:prompt": handle((payload) => {
      const { conversationId, text, attachments } = validatePromptPayload(payload);
      return controller.sendPrompt(conversationId, text, attachments);
    }),
    "conversation:cancel": handle((conversationId) =>
      controller.cancelTurn(validateId(conversationId, t("conversation ID"))),
    ),
    "conversation:permission": handle((payload) => {
      const { conversationId, requestId, optionId } = validatePermissionPayload(payload);
      return controller.replyPermission(conversationId, requestId, optionId);
    }),
    "conversation:question": handle((payload) => {
      const { conversationId, requestId, action, content } = validateQuestionPayload(payload);
      return controller.replyQuestion(conversationId, requestId, action, content);
    }),
    "conversation:setOption": handle((payload) => {
      const { conversationId, configId, value } = validateSetOptionPayload(payload);
      return controller.setOption(conversationId, configId, value);
    }),
    "conversation:markRead": handle((conversationId) =>
      controller.markConversationRead(validateId(conversationId, t("conversation ID"))),
    ),
    "conversation:setPinned": handle((payload) => {
      const { conversationId, pinned } = validateSetPinnedPayload(payload);
      return controller.setConversationPinned(conversationId, pinned);
    }),
    "conversation:continue": handle((payload) => {
      const { conversationId, text } = validateContinuePayload(payload);
      return controller.continueConversation(conversationId, text);
    }),
    "conversation:delete": handle((conversationId) =>
      controller.deleteConversation(validateId(conversationId, t("conversation ID"))),
    ),
    "conversation:rename": handle((payload) => {
      const { conversationId, title } = validateRenamePayload(payload);
      return controller.renameConversation(conversationId, title);
    }),

    "plugin:setEnabled": handle((payload) => {
      const { pluginId, enabled } = validatePluginTogglePayload(payload);
      return controller.setPluginEnabled(pluginId, enabled);
    }),
    "plugin:reload": handle(() => controller.reloadPlugins()),
    "plugin:panel": handle((payload) => {
      const { pluginId, panelId, input } = validatePluginViewPayload(payload, "panel");
      return controller.renderPluginPanel(pluginId, panelId, input);
    }),
    "plugin:panelAction": handle((payload) => {
      const { pluginId, panelId, action, input } = validatePluginActionPayload(payload, { kind: "panel" });
      return controller.pluginPanelAction(pluginId, panelId, action, input);
    }),
    "plugin:sidebar": handle((payload) => {
      const { pluginId, sidebarId, input } = validatePluginViewPayload(payload, "sidebar");
      return controller.renderPluginSidebar(pluginId, sidebarId, input);
    }),
    "plugin:sidebarAction": handle((payload) => {
      const { pluginId, sidebarId, action, input } = validatePluginActionPayload(payload, { kind: "sidebar" });
      return controller.pluginSidebarAction(pluginId, sidebarId, action, input);
    }),
    "plugin:connections": handle((payload) => {
      const { pluginId, connectionId, input } = validatePluginViewPayload(payload, "connection");
      return controller.renderPluginConnections(pluginId, connectionId, input);
    }),
    "plugin:connectionAction": handle((payload) => {
      const { pluginId, connectionId, action, input } = validatePluginActionPayload(payload, {
        kind: "connection",
      });
      return controller.pluginConnectionAction(pluginId, connectionId, action, input);
    }),
    "plugin:settings": handle((payload) => {
      const { pluginId, settingsId, input } = validatePluginViewPayload(payload, "settings");
      return controller.renderPluginSettings(pluginId, settingsId, input);
    }),
    "plugin:settingsAction": handle((payload) => {
      const { pluginId, settingsId, action, input } = validatePluginActionPayload(payload, {
        kind: "settings",
      });
      return controller.pluginSettingsAction(pluginId, settingsId, action, input);
    }),
    ...(controller.pluginManager?.android ? {
      "plugin:remove": handle(payload => controller.removePlugin(validatePluginMarketPayload(payload), {
        confirm: ({ id, version }) => payload.confirmVersion === version && payload.pluginId === id,
      })),
    } : {}),
    "plugin:marketList": handle(() => controller.listPluginMarket()),
    "plugin:marketInstall": handle((payload) =>
      controller.installPluginFromMarket(validatePluginMarketPayload(payload)),
    ),
    "plugin:marketUpdate": handle((payload) =>
      controller.updatePluginFromMarket(validatePluginMarketPayload(payload)),
    ),

    "peer:scan": handle(() => controller.scanPeers()),
    "peer:beginPair": handle((input) => controller.beginPeerPair(validatePeerPairPayload(input))),
    "peer:confirmPair": handle((input) => controller.confirmPeerPair(validateConfirmPairPayload(input))),
    "peer:approvePairing": handle((pairingId) =>
      controller.approvePeerPairing(validateId(pairingId, t("pairing ID"))),
    ),
    "peer:rejectPairing": handle((pairingId) =>
      controller.rejectPeerPairing(validateId(pairingId, t("pairing ID"))),
    ),
    "peer:connect": handle((peerId) => controller.connectPeer(validateId(peerId, t("computer ID")))),
    "peer:disconnect": handle((peerId) => controller.disconnectPeer(validateId(peerId, t("computer ID")))),
    "peer:disconnectIncoming": handle((peerId) =>
      controller.disconnectIncomingPeer(validateId(peerId, t("computer ID"))),
    ),
    "peer:reconnectIncoming": handle((peerId) =>
      controller.reconnectIncomingPeer(validateId(peerId, t("computer ID"))),
    ),
    "peer:unpair": handle((peerId) => controller.unpairPeer(validateId(peerId, t("computer ID")))),
    "peer:setApprove": handle((payload) => {
      const { peerId, approve } = validatePeerApprovePayload(payload);
      return controller.setPeerApprove(peerId, approve);
    }),
    "peer:setSettings": handle((patch) => controller.setPeerSettings(validatePeerSettingsPatch(patch))),
    "peer:contribution": handle((input) => controller.sharedContribution(input)),
    "peer:configureConversation": handle((input) =>
      controller.configureSharedConversation(validateConfigureSharedConversationPayload(input)),
    ),
    "peer:createConversation": handle((input) =>
      controller.createSharedConversation(validateCreateSharedConversationPayload(input)),
    ),
  };
}
