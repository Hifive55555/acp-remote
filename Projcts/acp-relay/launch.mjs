import {Controller} from '../../electron/lib/controller.mjs'
import {app,BrowserWindow,ipcMain} from 'electron'
import {randomBytes} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {start} from './desktop.mjs'
const config={
  address:process.env.ACP_RELAY||'121.40.95.125:8787',
  secret:process.env.ACP_NETWORK_KEY||randomBytes(16).toString('hex'),
  name:process.env.ACP_DEVICE||'我的电脑'
}
delete process.env.ACP_NETWORK_KEY
const file=name=>fileURLToPath(new URL(name,import.meta.url))
function panel(owner){
  let stop,sequence=0
  const win=new BrowserWindow({width:460,height:670,autoHideMenuBar:true,
    webPreferences:{preload:file('panel.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  const send=data=>{if(!win.isDestroyed())win.webContents.send('link:state',data)}
  function disconnect(){
    sequence++
    stop?.()
    stop=null
  }
  ipcMain.handle('link:control',async(event,options)=>{
    if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw Error('invalid sender')
    if(!options)return config
    disconnect()
    if(!options.address)return
    const generation=sequence
    const close=await start(owner,{ACP_RELAY:options.address,ACP_NETWORK_KEY:options.secret,
      ACP_DEVICE:options.name,ACP_MOBILE_WRITE:options.write?'1':'0',ACP_BACKGROUND:true},
      state=>{if(sequence===generation)send(state)})
    if(sequence===generation)stop=close
    else close()
  })
  win.on('closed',()=>{disconnect();ipcMain.removeHandler('link:control')})
  app.on('before-quit',disconnect)
  app.on('browser-window-created',(_,w)=>{
    w.webContents.on('before-input-event',(_,key)=>{
      if(key.type==='keyDown'&&key.control&&key.shift&&key.code==='KeyL'&&!win.isDestroyed())win.show()
    })
    w.once('closed',()=>{if(!win.isDestroyed())win.destroy()})
  })
  win.loadFile(file('panel.html'))
}
const load=Controller.prototype.load
Controller.prototype.load=function(...args){
  const result=load.apply(this,args)
  panel(this)
  return result
}
await import('../../electron/main.mjs')
