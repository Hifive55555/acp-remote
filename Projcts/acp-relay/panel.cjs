const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('network',{
  control:options=>ipcRenderer.invoke('link:control',options),
  observe:fn=>ipcRenderer.on('link:state',(_,state)=>fn(state))
})
