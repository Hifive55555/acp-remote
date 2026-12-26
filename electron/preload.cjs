const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("acpRemote", {
  platform: process.platform,
  getState: () => ipcRenderer.invoke("app:state"),
  pickDirectory: () => ipcRenderer.invoke("app:pickDirectory"),
  openExternal: (url) => ipcRenderer.invoke("app:openExternal", url),
  connect: (profile) => ipcRenderer.invoke("host:connect", profile),
  disconnect: () => ipcRenderer.invoke("host:disconnect"),
  refreshHarnesses: () => ipcRenderer.invoke("host:refresh"),
  createConversation: (opts) => ipcRenderer.invoke("conversation:create", opts),
  sendPrompt: (conversationId, text) => ipcRenderer.invoke("conversation:prompt", { conversationId, text }),
  cancelTurn: (conversationId) => ipcRenderer.invoke("conversation:cancel", conversationId),
  replyPermission: (conversationId, requestId, optionId) =>
    ipcRenderer.invoke("conversation:permission", { conversationId, requestId, optionId }),
  replyQuestion: (conversationId, requestId, action, content) =>
    ipcRenderer.invoke("conversation:question", { conversationId, requestId, action, content }),
  setOption: (conversationId, configId, value) =>
    ipcRenderer.invoke("conversation:setOption", { conversationId, configId, value }),
  deleteConversation: (conversationId) => ipcRenderer.invoke("conversation:delete", conversationId),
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
  createSharedConversation: (input) => ipcRenderer.invoke("peer:createConversation", input),
  onState: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on("state", listener);
    return () => ipcRenderer.removeListener("state", listener);
  },
});
