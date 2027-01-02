const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("acpRemote", {
  platform: process.platform,
  // System display languages in preference order, used to pick the UI locale.
  systemLanguages: ipcRenderer.sendSync("app:systemLanguages"),
  getState: () => ipcRenderer.invoke("app:state"),
  setLocale: (locale) => ipcRenderer.invoke("app:setLocale", locale),
  setNetworkProxy: (settings) => ipcRenderer.invoke("app:setNetworkProxy", settings),
  getDrafts: () => ipcRenderer.invoke("drafts:get"),
  saveDraft: (conversationId, shared, text) =>
    ipcRenderer.invoke("drafts:set", { conversationId, shared, text }),
  getSystemFonts: () => ipcRenderer.invoke("app:fonts"),
  windowControl: (action) => ipcRenderer.invoke("window:control", action),
  getWindowState: () => ipcRenderer.invoke("window:state"),
  onWindowState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("window-state", listener);
    return () => ipcRenderer.removeListener("window-state", listener);
  },
  getConversationMessages: (conversationId, options) =>
    ipcRenderer.invoke("conversation:getMessages", conversationId, options),
  pickDirectory: () => ipcRenderer.invoke("app:pickDirectory"),
  pickFile: () => ipcRenderer.invoke("app:pickFile"),
  openExternal: (url) => ipcRenderer.invoke("app:openExternal", url),
  writeClipboard: (text) => ipcRenderer.invoke("app:writeClipboard", text),
  getUpdateState: () => ipcRenderer.invoke("app:updateState"),
  checkForUpdates: () => ipcRenderer.invoke("app:updateCheck"),
  downloadUpdate: () => ipcRenderer.invoke("app:updateDownload"),
  installUpdate: () => ipcRenderer.invoke("app:updateInstall"),
  connect: (profile) => ipcRenderer.invoke("host:connect", profile),
  disconnect: (profileId) => ipcRenderer.invoke("host:disconnect", profileId),
  refreshHarnesses: (profileId) => ipcRenderer.invoke("host:refresh", profileId),
  rememberHostProfile: (profileId) => ipcRenderer.invoke("host:rememberProfile", profileId),
  createConversation: (opts) => ipcRenderer.invoke("conversation:create", opts),
  configureNewConversation: (options, selections, change) =>
    ipcRenderer.invoke("conversation:configureNew", { options, selections, change }),
  switchConversationHost: (conversationId, profileId) =>
    ipcRenderer.invoke("conversation:switchHost", { conversationId, profileId }),
  connectSession: (conversationId) => ipcRenderer.invoke("conversation:connect", conversationId),
  refreshConversationOptions: (conversationId) =>
    ipcRenderer.invoke("conversation:refreshOptions", conversationId),
  sendPrompt: (conversationId, text, attachments) =>
    ipcRenderer.invoke("conversation:prompt", { conversationId, text, attachments }),
  cancelTurn: (conversationId) => ipcRenderer.invoke("conversation:cancel", conversationId),
  replyPermission: (conversationId, requestId, optionId) =>
    ipcRenderer.invoke("conversation:permission", { conversationId, requestId, optionId }),
  replyQuestion: (conversationId, requestId, action, content) =>
    ipcRenderer.invoke("conversation:question", { conversationId, requestId, action, content }),
  setOption: (conversationId, configId, value) =>
    ipcRenderer.invoke("conversation:setOption", { conversationId, configId, value }),
  markConversationRead: (conversationId) =>
    ipcRenderer.invoke("conversation:markRead", conversationId),
  setConversationPinned: (conversationId, pinned) =>
    ipcRenderer.invoke("conversation:setPinned", { conversationId, pinned }),
  continueConversation: (conversationId, text) =>
    ipcRenderer.invoke("conversation:continue", { conversationId, text }),
  deleteConversation: (conversationId) => ipcRenderer.invoke("conversation:delete", conversationId),
  renameConversation: (conversationId, title) =>
    ipcRenderer.invoke("conversation:rename", { conversationId, title }),
  setConversationTags: (conversationId, tagIds) =>
    ipcRenderer.invoke("conversation:setTags", { conversationId, tagIds }),
  setConversationArchived: (conversationId, archived) =>
    ipcRenderer.invoke("conversation:setArchived", { conversationId, archived }),
  createConversationTag: (name, color) =>
    ipcRenderer.invoke("tag:create", { name, color }),
  updateConversationTag: (tagId, patch) =>
    ipcRenderer.invoke("tag:update", { tagId, ...patch }),
  deleteConversationTag: (tagId) => ipcRenderer.invoke("tag:delete", tagId),
  forkConversation: (conversationId, messageId) =>
    ipcRenderer.invoke("conversation:fork", { conversationId, messageId }),
  listWorkspaceFiles: (conversationId, path) =>
    ipcRenderer.invoke("workspace:list", { conversationId, path }),
  listDraftWorkspaceFiles: (scope, path) =>
    ipcRenderer.invoke("workspace:listDraft", { scope, path }),
  readWorkspaceFile: (conversationId, path) =>
    ipcRenderer.invoke("workspace:read", { conversationId, path }),
  getWorkspaceGitStatus: (conversationId, options = {}) =>
    ipcRenderer.invoke("workspace:gitStatus", { conversationId, ...options }),
  getWorkspaceGitLocations: (conversationId, options = {}) =>
    ipcRenderer.invoke("workspace:gitLocations", { conversationId, ...options }),
  getWorkspaceGitLog: (conversationId, options = {}) =>
    ipcRenderer.invoke("workspace:gitLog", { conversationId, ...options }),
  getWorkspaceGitCommit: (conversationId, hash, options = {}) =>
    ipcRenderer.invoke("workspace:gitShow", { conversationId, hash, ...options }),
  getWorkspaceGitDiff: (conversationId, request, options = {}) =>
    ipcRenderer.invoke("workspace:gitDiff", { conversationId, ...request, ...options }),
  getWorkspaceGitRefs: (conversationId, options = {}) =>
    ipcRenderer.invoke("workspace:gitRefs", { conversationId, ...options }),
  getWorkspaceGitTurnDiff: (conversationId, turnId) =>
    ipcRenderer.invoke("workspace:gitTurnDiff", { conversationId, turnId }),
  revealWorkspaceFile: (conversationId, path) =>
    ipcRenderer.invoke("workspace:reveal", { conversationId, path }),
  readMessageAttachment: (conversationId, attachmentId) =>
    ipcRenderer.invoke("message:readAttachment", { conversationId, attachmentId }),
  setPluginEnabled: (pluginId, enabled) =>
    ipcRenderer.invoke("plugin:setEnabled", { pluginId, enabled }),
  reloadPlugins: () => ipcRenderer.invoke("plugin:reload"),
  preparePluginDevelopment: () => ipcRenderer.invoke("plugin:prepareDevelopment"),
  importLocalPlugin: (kind) => ipcRenderer.invoke("plugin:importLocal", kind),
  setPluginWatch: (pluginId, enabled) => ipcRenderer.invoke("plugin:setWatch", { pluginId, enabled }),
  detachLocalPlugin: (pluginId) => ipcRenderer.invoke("plugin:detachLocal", { pluginId }),
  removePlugin: (pluginId, confirmVersion) => ipcRenderer.invoke("plugin:remove", { pluginId, confirmVersion }),
  getPluginLogs: (pluginId) => ipcRenderer.invoke("plugin:logs", { pluginId }),
  renderPluginPanel: (pluginId, panelId, input) =>
    ipcRenderer.invoke("plugin:panel", { pluginId, panelId, input }),
  pluginPanelAction: (pluginId, panelId, action, input) =>
    ipcRenderer.invoke("plugin:panelAction", { pluginId, panelId, action, input }),
  renderPluginConversationForm: (pluginId, sourceId, input) =>
    ipcRenderer.invoke("plugin:panel", { pluginId, panelId: sourceId, input }),
  pluginConversationFormAction: (pluginId, sourceId, action, input) =>
    ipcRenderer.invoke("plugin:panelAction", { pluginId, panelId: sourceId, action, input }),
  renderPluginSidebar: (pluginId, sidebarId, input) =>
    ipcRenderer.invoke("plugin:sidebar", { pluginId, sidebarId, input }),
  pluginSidebarAction: (pluginId, sidebarId, action, input) =>
    ipcRenderer.invoke("plugin:sidebarAction", { pluginId, sidebarId, action, input }),
  renderPluginPet: (pluginId, petId, input) =>
    ipcRenderer.invoke("plugin:pet", { pluginId, petId, input }),
  pluginPetAction: (pluginId, petId, action, input) =>
    ipcRenderer.invoke("plugin:petAction", { pluginId, petId, action, input }),
  renderPluginConnections: (pluginId, connectionId, input) =>
    ipcRenderer.invoke("plugin:connections", { pluginId, connectionId, input }),
  pluginConnectionAction: (pluginId, connectionId, action, input) =>
    ipcRenderer.invoke("plugin:connectionAction", { pluginId, connectionId, action, input }),
  renderPluginSettings: (pluginId, settingsId, input) =>
    ipcRenderer.invoke("plugin:settings", { pluginId, settingsId, input }),
  pluginSettingsAction: (pluginId, settingsId, action, input) =>
    ipcRenderer.invoke("plugin:settingsAction", { pluginId, settingsId, action, input }),
  listPluginMarket: () => ipcRenderer.invoke("plugin:marketList"),
  installPluginFromMarket: (pluginId) => ipcRenderer.invoke("plugin:marketInstall", { pluginId }),
  updatePluginFromMarket: (pluginId) => ipcRenderer.invoke("plugin:marketUpdate", { pluginId }),
  retryHarnessInstall: (pluginId) => ipcRenderer.invoke("plugin:retryHarnessInstall", { pluginId }),
  dismissPluginOperation: (pluginId) =>
    ipcRenderer.invoke("plugin:marketDismiss", { pluginId }),
  updatePluginsFromMarket: (pluginIds) =>
    ipcRenderer.invoke("plugin:marketUpdateAll", { pluginIds }),
  peerGateway: (...args) => ipcRenderer.invoke("peer:gateway", ...args),
  scanPeers: () => ipcRenderer.invoke("peer:scan"),
  beginPeerPair: (input) => ipcRenderer.invoke("peer:beginPair", input),
  confirmPeerPair: (input) => ipcRenderer.invoke("peer:confirmPair", input),
  approvePeerPairing: (pairingId) => ipcRenderer.invoke("peer:approvePairing", pairingId),
  rejectPeerPairing: (pairingId) => ipcRenderer.invoke("peer:rejectPairing", pairingId),
  connectPeer: (peerId) => ipcRenderer.invoke("peer:connect", peerId),
  disconnectPeer: (peerId) => ipcRenderer.invoke("peer:disconnect", peerId),
  disconnectIncomingPeer: (peerId) => ipcRenderer.invoke("peer:disconnectIncoming", peerId),
  reconnectIncomingPeer: (peerId) => ipcRenderer.invoke("peer:reconnectIncoming", peerId),
  unpairPeer: (peerId) => ipcRenderer.invoke("peer:unpair", peerId),
  setPeerApprove: (peerId, approve) => ipcRenderer.invoke("peer:setApprove", { peerId, approve }),
  setPeerSettings: (patch) => ipcRenderer.invoke("peer:setSettings", patch),
  sharedContribution: (input) => ipcRenderer.invoke("peer:contribution", input),
  configureSharedConversation: (input) => ipcRenderer.invoke("peer:configureConversation", input),
  createSharedConversation: (input) => ipcRenderer.invoke("peer:createConversation", input),
  onPluginPreview: (callback) => {
    const listener = (_event, id) => callback(id);
    ipcRenderer.on("plugin:preview", listener);
    return () => ipcRenderer.removeListener("plugin:preview", listener);
  },
  onState: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on("state", listener);
    return () => ipcRenderer.removeListener("state", listener);
  },
  onUpdateState: (callback) => {
    const listener = (_event, updateState) => callback(updateState);
    ipcRenderer.on("update-state", listener);
    return () => ipcRenderer.removeListener("update-state", listener);
  },
  onConversationMessage: (callback) => {
    const listener = (_event, event) => callback(event);
    ipcRenderer.on("conversation-message", listener);
    return () => ipcRenderer.removeListener("conversation-message", listener);
  },
  onPluginMarketUpdateProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("plugin:marketUpdateProgress", listener);
    return () => ipcRenderer.removeListener("plugin:marketUpdateProgress", listener);
  },
});
