import http from 'node:http'
import {pathToFileURL} from 'node:url'

// The directory and mailboxes contain only random IDs and encrypted frames.
export function relay(){
  const peers=new Map()
  let bytes=0
  function remove(p){for(const f of p.queue) bytes-=f.length}
  function expire(){
    for(const [key,p] of peers) if(p.until<Date.now()){
      remove(p); peers.delete(key)
    }
  }
  const timer=setInterval(expire,5000).unref()
  const server=http.createServer({requestTimeout:15000},async(req,res)=>{
    res.setHeader('Access-Control-Allow-Origin','*')
    res.setHeader('Cache-Control','no-store')
    const fail=n=>{res.writeHead(n);res.end()}
    const match=/^\/v1\/([a-f0-9]{64})\/([a-f0-9]{32})$/.exec(req.url)
    if(!match||req.method!=='POST') return fail(404)
    try{
      let body=''
      for await(const part of req){
        body+=part
        if(body.length>1000000)return fail(413)
      }
      const {hello,to,frame}=JSON.parse(body)
      const [,room,id]=match,key=room+id
      expire()
      if(hello){
        if(typeof hello!=='string'||hello.length>1024)return fail(400)
        if(!peers.has(key)&&peers.size>=512)return fail(503)
        const p=peers.get(key)||{queue:[]}
        Object.assign(p,{hello,until:Date.now()+20000})
        peers.set(key,p)
        const directory=[]
        for(const [k,v] of peers)if(k.startsWith(room)&&k!==key) directory.push([k.slice(64),v.hello])
        const inbox=[]
        let size=0
        while(p.queue.length&&size<1000000){
          const f=p.queue.shift();inbox.push(f);bytes-=f.length;size+=f.length
        }
        return res.end(JSON.stringify({directory,inbox}))
      }
      if(!/^[a-f0-9]{32}$/.test(to)||typeof frame!=='string')return fail(400)
      const target=peers.get(room+to)
      if(!target||!peers.has(key))return fail(404)
      if(target.queue.length>=32||bytes+frame.length>16000000)return fail(429)
      target.queue.push(frame);bytes+=frame.length
      res.end('{}')
    }catch{fail(400)}
  })
  server.maxConnections=128
  return server.on('close',()=>clearInterval(timer))
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  relay().listen(Number(process.env.PORT||8787),process.env.HOST||'127.0.0.1',()=>console.log('Relay listening'))
