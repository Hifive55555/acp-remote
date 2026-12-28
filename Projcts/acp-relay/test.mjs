import assert from 'node:assert/strict'
import {relay} from './relay.mjs'
import {start,answer} from './desktop.mjs'
import {peerMethods} from '../../electron/lib/peer/peer-controller.mjs'
import {once} from 'node:events'
const server=relay().listen(0,'127.0.0.1')
await once(server,'listening')
const endpoint='127.0.0.1:'+server.address().port
const secret=crypto.randomUUID().replaceAll('-','')
const conv={id:'1',title:'同步测试',messages:[{role:'user',text:'你好'},{role:'assistant',blocks:[{type:'text',text:'已连接'}]}]}
const owner={...peerMethods,peerStore:{settings:{enabled:true,shareMode:'continue'},getPeer:()=>null},state:{conversations:[conv]},peerWorkspaces:()=>[],peerActiveInfo:()=>({}),peerConversationSummary:({id,title})=>({id,title}),findConversation:id=>id==='1'?conv:null,sendPrompt:async(id,text)=>{conv.messages.push({role:'user',text});return {ok:true}}}
const stop=await start(owner,{ACP_RELAY:endpoint,ACP_NETWORK_KEY:secret,ACP_MOBILE_WRITE:'1'})
try{
 const phone=await openLink(endpoint,secret,'phone','phone')
 const stranger=await openLink(endpoint,'0'.repeat(32),'stranger','phone')
 assert.equal((await stranger.poll()).nodes.length,0)
 const {nodes}=await phone.poll()
 assert.equal(nodes.length,1)
 async function rpc(args){
   const requestId=phone.random()
   await phone.send(nodes[0].from,{requestId,...args})
   for(let i=0;i<30;i++){
     await new Promise(r=>setTimeout(r,100))
     const result=(await phone.poll()).messages[0]?.payload
     if(result){assert.equal(result.requestId,requestId);return result}
   }
   throw Error('timeout')
 }
 assert.equal((await rpc({})).sessions[0].title,conv.title)
 assert.equal((await rpc({conversationId:'1'})).history[1].text,'已连接')
 assert.throws(()=>answer(owner,{conversationId:'1',text:'拒绝'}))
 assert.ok((await rpc({conversationId:'1',text:'继续'})).sent)
 assert.equal((await rpc({conversationId:'1'})).history.at(-1).text,'继续')
 owner.peerStore.settings.shareMode='off'
 assert.ok((await rpc({conversationId:'1'})).error)
 console.log('PASS: discovery, isolation, catalog, history, write, refresh, revocation')
}finally{stop();server.close()}
