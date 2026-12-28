import {app,BrowserWindow} from 'electron'
import {relay} from './relay.mjs'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import './link.js'
import {randomBytes} from 'node:crypto'
const server=relay().listen(0,'127.0.0.1')
await once(server,'listening')
const addr='127.0.0.1:'+server.address().port,secret=randomBytes(16).toString('hex')
Object.assign(process.env,{ACP_REMOTE_STATE_DIR:process.env.HOME+'/acplink-test',ACP_REMOTE_NO_AUTOCONNECT:'1',ACP_RELAY:addr,ACP_NETWORK_KEY:secret})
await import('./launch.mjs')
async function test(){
 const phone=await openLink(addr,secret,'Test Android','phone')
 await phone.poll()
 for(let i=0;i<40;i++){
   const windows=BrowserWindow.getAllWindows()
   const panel=windows.find(w=>w.webContents.getURL().endsWith('/panel.html'))
   if(panel&&windows.length>=2){
     const run=s=>panel.webContents.executeJavaScript(s)
     if(!await run("document.querySelector('#toggle')?.disabled===false")){await sleep(300);continue}
     await run("document.querySelector('#toggle').click()")
     await sleep(2200)
     console.log('Desktop panel:',await run('document.body.textContent.slice(-130)'))
     if((await phone.poll()).nodes.length!==1)throw Error('desktop offline')
     console.log('PASS desktop instance')
     return
   }
   await sleep(300)
 }
 throw Error('Desktop startup timeout')
}
test().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)})
