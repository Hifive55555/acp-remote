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
    return new Promise(resolve=>{
      waiting.set(id,resolve)
      channel.send(JSON.stringify({method,args,id}))
    })
  }
}
