// Adapt the desktop preload to an authenticated loopback channel.
const listeners=new Map(), waiting=new Map()
let sequence=0
const channel=new WebSocket('ws://'+location.host+location.pathname+'rpc')
const ready=new Promise((resolve,reject)=>{
  channel.onopen=resolve
  channel.onerror=()=>reject(Error('无法连接本机 ACP Remote'))
})
channel.onclose=()=>{
  for(const call of waiting.values())call({ok:false,error:'本机连接中断'})
  waiting.clear()
  setTimeout(()=>location.reload(),1300)
}
channel.onmessage=event=>{
  const {id,result,key,data}=JSON.parse(event.data)
  if(key){
    for(const listener of listeners.get(key)||[])listener(null,data)
  }else{
    waiting.get(id)?.(result)
    waiting.delete(id)
  }
}
const contextBridge={exposeInMainWorld:(key,api)=>{window[key]=api}}
const ipcRenderer={
  sendSync:()=>['zh-CN'],
  on(key,fn){if(!listeners.has(key))listeners.set(key,new Set());listeners.get(key).add(fn)},
  removeListener(key,fn){listeners.get(key)?.delete(fn)},
  async invoke(method,...args){
    if(method==="peer:gateway"&&args[0]===undefined)args=[]
    if(method==='app:pickDirectory')return window.prompt('输入工作区的绝对路径')
    await ready
    const id=++sequence
    if (channel.readyState !== WebSocket.OPEN) throw Error("本机连接中断")
    const result = await new Promise(resolve=>{
      waiting.set(id,resolve)
      channel.send(JSON.stringify({method,args,id}))
    })
    if (method === "app:openExternal" && result?.ok) window.acpBars?.openLink?.(args[0])
    if (method === "app:updateInstall" && result?.ok) {
      if (!window.acpBars?.installUpdate) return {ok:false,error:"请在 Android 应用中安装"}
      const error = window.acpBars.installUpdate()
      if (error) return {ok:false,error}
    }
    return result
  }
}

// Route Android back through the same topmost layer as Escape. The IME
// consumes its own back event before the Activity receives one.
window.acpBack = () => {
  const overlay = document.querySelector(".pair-prompt[open], .reply-image-overlay[open], .modal-overlay, .dropdown-menu, .conn-menu")
  const panel = document.querySelector(".show-left, .show-right")
  const suggestions = !overlay && !panel && document.querySelector(".composer-suggestions")
  const search = !overlay && document.querySelector(".show-left .sidebar-search-input")
  if (!overlay && !panel && !suggestions) return false
  const target = search || (suggestions && document.querySelector(".composer textarea")) || document.activeElement || document
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  return true
}
