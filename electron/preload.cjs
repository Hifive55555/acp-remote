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
  setOption: (conversationId, configId, value) =>
    ipcRenderer.invoke("conversation:setOption", { conversationId, configId, value }),
  syncBack: (conversationId) => ipcRenderer.invoke("conversation:syncBack", conversationId),
  deleteConversation: (conversationId) => ipcRenderer.invoke("conversation:delete", conversationId),
  onState: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on("state", listener);
    return () => ipcRenderer.removeListener("state", listener);
  },
});
