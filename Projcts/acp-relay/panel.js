const get=id=>document.getElementById(id)
const toggle=get('toggle'),statusLine=get('status'),fields=['name','address','secret']
let active=false
network.control().then(config=>{
  for(const id of fields)get(id).value=config[id]
  toggle.disabled=false
})
network.observe(state=>{
  if(!active)return
  statusLine.textContent=state.error?'连接失败，正在重试 · '+state.error:
    !state.enabled||state.mode==='off'?'已连接。请在附近的电脑中开启共享。':
    '在线 · '+(get('write').checked&&state.mode==='continue'?'允许发送':'只读')+' · 其他设备 '+state.nodes.length
  get('nodes').textContent=(state.nodes||[]).map(n=>(n.kind==='phone'?'手机 · ':'电脑 · ')+n.name).join('\n')
})
toggle.onclick=async()=>{
  toggle.disabled=true
  const options=Object.fromEntries(fields.map(id=>[id,get(id).value.trim()]))
  if(!active&&(!options.address||!options.name)){statusLine.textContent='请填写节点和设备名称';toggle.disabled=false;return}
  try{
    await network.control(active?{}:{...options,write:get('write').checked})
    active=!active
    for(const id of [...fields,'write'])get(id).disabled=active
    toggle.textContent=active?'断开连接':'加入网络'
    statusLine.textContent=active?'正在连接…':'已断开'
    get('nodes').textContent=''
  }catch(e){statusLine.textContent=e.message}
  toggle.disabled=false
}
