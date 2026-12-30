import WebSocket from './vendor/ws/wrapper.mjs'
import {randomBytes} from 'node:crypto'
import {Duplex} from 'node:stream'
import {signText} from '../electron/lib/peer/peer-protocol.mjs'

const links=new Map()
const address=id=>id+'.acp.invalid'
const OPEN=1, DATA=2, CLOSE=3
class Channel extends Duplex {
  constructor(link,id,nonce){
    super()
    this.link=link
    this.remoteAddress=address(id)
    this.header=Buffer.concat([Buffer.from(id),nonce,Buffer.alloc(1)])
    this.index=this.header.subarray(0,34).toString('hex')
    link.channels.set(this.index,this)
    this.on('error',()=>{})
  }
  setTimeout(ms){
    clearTimeout(this.timer)
    this.ms=ms
    if(ms)this.timer=setTimeout(()=>this.emit('timeout'),ms).unref()
    return this
  }
  frame(type,chunk=Buffer.alloc(0),done){
    const ws=this.link.ws
    if(ws?.readyState!==1||ws.bufferedAmount>16777216){
      done?.(new Error('网关连接中断'))
      return
    }
    this.header[34]=type
    ws.send(Buffer.concat([this.header,chunk]),done)
  }
  _read(){}
  _write(chunk,encoding,done){this.setTimeout(this.ms);this.frame(DATA,chunk,done)}
  _final(done){this.destroy();done()}
  _destroy(err,done){
    clearTimeout(this.timer)
    this.link.channels.delete(this.index)
    if(!this.remoteClosed)this.frame(CLOSE)
    done(err)
  }
  drop(){this.remoteClosed=true;this.destroy()}
}
class Link {
  constructor(owner,url){
    this.owner=owner
    this.url=url
    this.nodes=[]
    this.channels=new Map()
    // Avoid an unbounded reconnect loop when a mobile device is offline or
    // changes networks. The old fixed 1–2 second retry kept waking Android in
    // the background and generated unnecessary traffic.
    this.retryAttempt=0
    this.connect()
  }
  status(){return {active:true,online:this.online===true,address:this.url.href,nodes:this.nodes,error:this.error}}
  dial(id){
    if(!this.nodes.some(n=>n.id===id&&n.enabled))throw Error('目标设备未在线或未开启共享')
    const stream=new Channel(this,id,randomBytes(16))
    stream.frame(OPEN)
    queueMicrotask(()=>{if(!stream.destroyed)stream.emit('connect')})
    return stream
  }
  receive(buf){
    if(buf.length<35)return
    const id=buf.toString('utf8',0,18)
    if(!this.nodes.some(n=>n.id===id))return
    const stream=this.channels.get(buf.subarray(0,34).toString('hex'))
    if(buf[34]===OPEN&&!stream&&this.channels.size<48){
      const incoming=new Channel(this,id,buf.subarray(18,34))
      const server=this.owner.peerServer
      if(!this.owner.peerStore.settings.enabled||!server?.boundPort)return incoming.destroy()
      server.onConnection(incoming)
    }else if(stream&&buf[34]===DATA){
      stream.setTimeout(stream.ms)
      stream.push(buf.subarray(35))
    }else if(stream&&buf[34]===CLOSE)stream.drop()
  }
  connect(){
    const url=new URL(this.url)
    url.protocol='wss:'
    url.pathname=url.pathname.replace(/\/$/,'')+'/v2'
    const ws=this.ws=new WebSocket(url,{handshakeTimeout:10000,maxPayload:9*1024*1024,perMessageDeflate:false})
    const {peerStore:store}=this.owner
    const {identityPub:pub,identityPriv,peerId}=store.identity
    const announce=signature=>{
      const info={name:store.displayName(),enabled:!!(store.settings.enabled&&this.owner.peerServer?.boundPort),platform:process.platform}
      if(ws.readyState!==1)return
      const state=JSON.stringify(info)
      if(signature||state!==this.last){
        ws.send(JSON.stringify({...info,pub,signature}))
        this.last=state
      }
    }
    // Bound registration even when the HTTP upgrade succeeds but no list arrives.
    const deadline=setTimeout(()=>ws.terminate(),12000)
    let lastSeen=Date.now()
    const heartbeat=()=>{lastSeen=Date.now()}
    const probe=setInterval(()=>{
      if(ws.readyState!==1)return
      if(Date.now()-lastSeen>15000)return ws.terminate()
      ws.ping()
    },6000)
    ws.on('pong',heartbeat)
    ws.on('ping',heartbeat)
    ws.on('message',(buf,binary)=>{
      if(this.closed)return
      try{
        heartbeat()
        if(binary)return this.receive(buf)
        const {challenge,list}=JSON.parse(buf)
        if(challenge){
          if(!/^[0-9a-f]{64}$/.test(challenge))throw Error('网关握手失败')
          announce(signText(identityPriv,'acp-gateway/2:'+challenge))
          clearInterval(this.interval)
          // Directory metadata changes rarely. Refresh it periodically so a
          // sharing toggle is reflected without sending a registration frame
          // every 1.5 seconds while the app is idle.
          this.interval=setInterval(()=>announce(),5000)
        }else{
          this.nodes=list.filter(n=>n.id!==peerId&&/^p_[0-9a-f]{16}$/.test(n.id))
          clearTimeout(deadline)
          this.online=true;this.error=undefined
          this.retryAttempt=0
          for(const s of this.channels.values())if(!this.nodes.some(n=>address(n.id)===s.remoteAddress))s.drop()
        }
      }catch(e){this.error=e.message;ws.terminate()}
    })
    ws.on('error',e=>{this.error=e.message})
    ws.on('close',()=>{
      this.online=false
      clearInterval(this.interval);clearTimeout(deadline);clearInterval(probe)
      for(const s of this.channels.values())s.drop()
      this.nodes=[]
      if(!this.closed){
        this.error ||= '连接中断，正在重试'
        const delay=Math.min(30000,1200*2**this.retryAttempt)+Math.random()*1000
        this.retryAttempt=Math.min(this.retryAttempt+1,5)
        this.retry=setTimeout(()=>this.connect(),delay)
      }
    })
  }
  close(){
    this.closed=true
    clearTimeout(this.retry)
    for(const s of this.channels.values())s.drop()
    this.ws.terminate()
  }
}
export function disconnectGateway(owner){
  for(const [o,l] of links)if(!owner||o===owner){
    links.delete(o);delete o.peerStore.gateway;l.close()
  }
}
export async function gateway(owner,options){
  if(options===undefined)return links.get(owner)?.status()||{active:false,nodes:[]}
  if(options===null){disconnectGateway(owner);return {active:false,nodes:[]}}
  if(typeof options?.address!=='string'||options.address.length>512)throw Error('请输入 HTTPS 网关地址')
  const url=new URL(options.address)
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('请输入 HTTPS 网关地址')
  disconnectGateway(owner)
  const link=new Link(owner,url)
  links.set(owner,link);owner.peerStore.gateway=link
  return link.status()
}
