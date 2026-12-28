import './link.js'
import {hostname} from 'node:os'

export function answer(owner,request,write=false){
  const {enabled,shareMode}=owner.peerStore.settings
  if(!enabled||shareMode==='off')throw Error('电脑未开启共享')
  const {conversationId,text}=request
  if(!conversationId){
    const {conversations}=owner.peerCatalog({})
    return {sessions:conversations.slice(0,500).map(c=>({id:c.id,title:String(c.title||'新会话').slice(0,100),running:c.running})),write:write&&shareMode==='continue'}
  }
  if(text!==undefined){
    if(!write||typeof text!=='string'||!text.trim()||text.length>8000)throw Error('禁止发送或内容过长')
    const conv=owner.peerSharedConversation({conversationId},{write:true})
    return owner.sendPrompt(conv.id,text).then(r=>r.ok?{sent:true}:{error:r.error||'发送失败'})
  }
  const {messages,truncated}=owner.peerConversationHistory({conversationId})
  const history=[]
  let budget=90000
  for(const m of messages.slice(-200).reverse()){
    if(!['user','assistant'].includes(m.role))continue
    const text=m.text??m.blocks?.filter(b=>b.type==='text').map(b=>b.text).join('')??''
    if(budget<=0)break
    history.unshift({role:m.role,text:text.slice(-budget)})
    budget-=text.length
  }
  return {history,truncated:truncated||budget<0||messages.length>200}
}
export async function start(owner,env=process.env,report=()=>{}){
  const link=await openLink(env.ACP_RELAY,env.ACP_NETWORK_KEY,env.ACP_DEVICE||hostname(),'desktop')
  let closed=false,timer
  async function tick(){
    if(closed)return
    try{
      const {nodes,messages}=await link.poll()
      if(closed)return
      report({nodes,enabled:owner.peerStore.settings.enabled,mode:owner.peerStore.settings.shareMode})
      for(const {from,payload} of messages){
        if(!payload?.requestId||closed)continue
        let result
        try{result=await answer(owner,payload,env.ACP_MOBILE_WRITE==='1')}
        catch(e){result={error:e.message}}
        await link.send(from,{...result,requestId:payload.requestId})
      }
    }catch(e){if(!closed)report({error:e.message})}
    if(!closed)timer=setTimeout(tick,900)
  }
  if(env.ACP_BACKGROUND)void tick();else await tick()
  return ()=>{closed=true;clearTimeout(timer)}
}
