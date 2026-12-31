import { androidUpdates } from "./android-update.mjs";
// Android and opt-in local desktop preview. Only listen on IPv4 loopback.
// An unguessable path protects both assets and IPC. Never share it with the relay.
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {join,dirname,extname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomBytes} from 'node:crypto'
import {WebSocketServer} from './vendor/ws/wrapper.mjs'
import {createBridgeHandlers} from './handlers.mjs'
const root=dirname(dirname(fileURLToPath(import.meta.url)))
const text=p=>readFileSync(join(root,p),'utf8')
const types={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png'}
export async function serve(controller,stateDir,{platform=process.platform,sourceApk}={}){
  if (platform === "android") controller.peerLazyHistory = true;
  const handlers=createBridgeHandlers({controller,stateDir,updateState:{platform,disabled:true,supported:false,status:'unsupported',currentVersion:JSON.parse(text('package.json')).version}})
  const prefix='/'+randomBytes(24).toString('hex')+'/'
  const preload='(()=>{'+text('gateway/local-client.js')+'\n'+text('electron/preload.cjs').split('\n').slice(1).join('\n').replace('process.platform',JSON.stringify(platform))+'})();'
  const html=()=>text('dist/index.html').replace('<head>','<head><script src="./bridge.js"></script>')
  const sockets=new WebSocketServer({noServer:true,maxPayload:64*1024*1024})
  if (platform === "android") {
    Object.assign(handlers, androidUpdates(stateDir, JSON.parse(text("package.json")).version, data => {
      const message = JSON.stringify({key: "update-state", data});
      for (const ws of sockets.clients) if (ws.readyState === 1) ws.send(message);
    }, fetch, sourceApk));
  }
  let host
  const http=createServer((req,res)=>{
    const path=req.url.slice(prefix.length)
    if(req.headers.host!==host||!req.url.startsWith(prefix)||req.method!=='GET'){
      res.writeHead(404);return res.end()
    }
    const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self'; connect-src 'self' ws://"+host+"; img-src 'self' data: blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"}
    try{
      if(path===''){res.writeHead(200,{...headers,'Content-Type':'text/html;charset=utf-8'});return res.end(html())}
      if(path==='bridge.js'){res.writeHead(200,{...headers,'Content-Type':'text/javascript;charset=utf-8'});return res.end(preload)}
      if(!/^assets\/[\w.-]+$/.test(path))throw Error()
      const body=readFileSync(join(root,'dist',path))
      res.writeHead(200,{...headers,'Content-Type':types[extname(path)]||'application/octet-stream'})
      res.end(body)
    }catch{res.writeHead(404);res.end()}
  })
  http.on('upgrade',(req,socket,head)=>{
    if(req.headers.host!==host||req.url!==prefix+'rpc'||req.headers.origin!=='http://'+host)return socket.destroy()
    sockets.handleUpgrade(req,socket,head,ws=>{
      ws.on('error',()=>ws.terminate())
      ws.on('message',async buf=>{
        try{
          const {method,args,id}=JSON.parse(buf)
          if(typeof method!=='string'||!Array.isArray(args)||!Number.isSafeInteger(id))throw Error()
          const result=Object.hasOwn(handlers,method)?await handlers[method](...args):{ok:false,error:'该平台暂不支持此操作'}
          if(ws.readyState===1)ws.send(JSON.stringify({id,result}))
        }catch{ws.terminate()}
      })
    })
  })
  for(const key of ['state','conversation-message']){
    controller.on(key,data=>{
      for(const ws of sockets.clients)if(ws.readyState===1)ws.send(JSON.stringify({key,data}))
    })
  }
  await new Promise((ok,fail)=>http.once('error',fail).listen(0,'127.0.0.1',ok))
  host='127.0.0.1:'+http.address().port
  return 'http://'+host+prefix
}
