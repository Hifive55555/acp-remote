import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { AppSnapshot } from "../lib/types";

type Status = Awaited<ReturnType<NonNullable<AcpRemoteBridge["peerGateway"]>>>;
export function GatewaySettings({api,snapshot,pair,connect}:{
  api:AcpRemoteBridge;
  snapshot:AppSnapshot;
  pair:(address:string,port:number,name:string)=>Promise<void>;
  connect:(id:string)=>Promise<void>;
}) {
  const [address,setAddress]=useState("https://api.hi55555.cn/acp-peer");
  const [state,setState]=useState<Status>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{
    if(!api.peerGateway||busy)return;
    let live=true;
    const refresh=async()=>{
      try{
        const next=await api.peerGateway!();
        if(!live)return;
        setState(next);
        if(next.active&&next.address)setAddress(next.address);
      }catch(e){if(live)setError(String(e))}
    };
    void refresh();
    const timer=setInterval(refresh,1200);
    return ()=>{live=false;clearInterval(timer)};
  },[api,busy]);
  if(!api.peerGateway)return null;
  const toggle=async()=>{
    setBusy(true);setError("");
    try{
      const next=await api.peerGateway!(state?.active?null:{address:address.trim()});
      if(next.error&&!next.active)setError(next.error);
      else setState(next);
    }catch(e){setError(String(e))}finally{setBusy(false)}
  };
  return <div className="field">
    <div className="field-label">远程网关</div>
    <div className="peer-settings-box" style={{display:"grid",gap:10,padding:14,minWidth:0}}>
      <div className="toggle-sub">连接后，同一网关上的设备可以看到本机名称。会话仅向已配对的设备共享。</div>
      <input className="input" aria-label="网关地址" style={{minWidth:0,width:"100%"}} disabled={state?.active} value={address} onChange={e=>setAddress(e.target.value)}/>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8}}>
        <span>{state?.online?"已连接 · "+state.nodes.length+" 台其他设备":state?.active?"连接中…":"未连接"}</span>
        <button className="btn" disabled={busy||!state} onClick={()=>void toggle()}>{state?.active?"断开网关":"连接网关"}</button>
      </div>
      {(error||state?.error)&&<div role="alert">{error||state?.error}</div>}
      {state?.active&&!snapshot.peerSettings.enabled&&<div className="toggle-sub">在下方开启“允许配对与连接”，让其他设备也能访问本机。</div>}
      {state?.nodes?.map(n=>{
        const peer=snapshot.peers.find(p=>p.id===n.id);
        return <div key={n.id} className="toggle-row">
          <div className="toggle-info"><div className="toggle-title">{n.name}</div>
          <div className="toggle-sub">{n.platform} · {n.id.slice(-6)}</div></div>
          <button className="btn" disabled={!n.enabled||peer?.outgoing.online||busy}
            onClick={()=>void(peer?connect(n.id):pair(n.id+".acp.invalid",45872,n.name))}>
            {peer?.outgoing.online?"已连接":!n.enabled?"未开启共享":peer?"连接":"配对"}
          </button>
        </div>;
      })}
    </div>
  </div>;
}
