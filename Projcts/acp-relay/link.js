globalThis.openLink=async function(address,secret,name,kind){
  const url=new URL(address.includes('://')?address:'http://'+address)
  if(!/^https?:$/.test(url.protocol)||url.username||url.password)throw Error('节点地址无效')
  if(!url.port&&url.protocol==='http:')url.port='8787'
  if(!/^[0-9a-f]{32}$/i.test(secret))throw Error('请输入电脑生成的 32 位网络密钥')
  const utf=new TextEncoder(),dec=new TextDecoder(),sub=crypto.subtle
  const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('')
  const random=()=>hex(crypto.getRandomValues(new Uint8Array(16)))
  const derive=s=>sub.digest('SHA-256',utf.encode('acp-v1/'+s+'/'+secret.toLowerCase()))
  const key=await sub.importKey('raw',await derive('key'),'AES-GCM',false,['encrypt','decrypt'])
  const id=random(),room=hex(await derive('room')),seen=new Map()
  async function seal(data){
    const iv=crypto.getRandomValues(new Uint8Array(12))
    const encrypted=new Uint8Array(await sub.encrypt({name:'AES-GCM',iv},key,utf.encode(JSON.stringify({...data,from:id,time:Date.now()}))))
    let raw=String.fromCharCode(...iv)
    for(let i=0;i<encrypted.length;i+=8192)raw+=String.fromCharCode(...encrypted.subarray(i,i+8192))
    return btoa(raw)
  }
  async function read(frame){
    const b=Uint8Array.from(atob(frame),v=>v.charCodeAt(0))
    const data=JSON.parse(dec.decode(await sub.decrypt({name:'AES-GCM',iv:b.slice(0,12)},key,b.slice(12))))
    if(!Number.isFinite(data.time)||Math.abs(Date.now()-data.time)>60000)throw Error('expired')
    return data
  }
  async function post(data){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000)
    try{
      const r=await fetch(url.origin+'/v1/'+room+'/'+id,{method:'POST',body:JSON.stringify(data),signal:controller.signal,redirect:'error',credentials:'omit'})
      if(!r.ok)throw Error('中转节点 HTTP '+r.status)
      return await r.json()
    }finally{clearTimeout(timer)}
  }
  return {id,random,
    async send(to,payload){return post({to,frame:await seal({to,payload,nonce:random()})})},
    async poll(){
      const {directory,inbox}=await post({hello:await seal({name,kind})})
      const nodes=[],messages=[]
      for(const [k,t] of seen)if(t<Date.now())seen.delete(k)
      for(const [peer,hello] of directory)try{
        const d=await read(hello)
        if(d.from===peer&&d.name&&d.kind)nodes.push(d)
      }catch{}
      for(const f of inbox)try{
        const d=await read(f)
        if(d.to===id&&d.nonce&&!seen.has(d.nonce)){
          seen.set(d.nonce,d.time+61000);messages.push(d)
        }
      }catch{}
      return {nodes,messages}
    }}
}
