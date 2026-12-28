import {app,BrowserWindow} from 'electron'
import {Controller} from '../../electron/lib/controller.mjs'
import {relay} from './relay.mjs'
import {start} from './desktop.mjs'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
async function smoke(){
 const server=relay().listen(0,'127.0.0.1')
 await once(server,'listening')
 const owner=new Controller({statePath:join(process.env.HOME,'test-state','state.json')})
 owner.load()
 owner.peerStore.settings.enabled=true
 owner.peerStore.settings.shareMode='read'
 owner.state.conversations=[{id:'a',title:'Live test',workspacePath:'/tmp',messageCount:1,messages:[{role:'assistant',blocks:[{type:'text',text:'ACP success'}]}]}]
 const addr='127.0.0.1:'+server.address().port,secret=randomBytes(16).toString('hex')
 const stop=await start(owner,{ACP_RELAY:addr,ACP_NETWORK_KEY:secret,ACP_DEVICE:'Desktop'})
 const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}})
 win.webContents.on('console-message',(_,d)=>console.log(d.message||d))
 await win.loadFile(process.env.HOME+'/index.html')
 const run=s=>win.webContents.executeJavaScript(s)
 await run("document.getElementById('address').value='"+addr+"';document.getElementById('secret').value='"+secret+"';document.getElementById('connect').click()")
 for(const phrase of ['Desktop','Live test','ACP success']){
   for(let i=0;i<50;i++){
     const text=await run('document.body.textContent.slice(0,500)')
     if(text.includes(phrase))break
     if(i===49)throw Error(text)
     await sleep(200)
   }
   console.log('PASS',phrase)
   if(phrase!=='ACP success')await run("document.querySelector('.row').click()")
 }
 stop();server.close()
}
app.whenReady().then(smoke).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)})
