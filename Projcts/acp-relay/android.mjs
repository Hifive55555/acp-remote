// Minimal Android binary XML and Dalvik writer for the bundled WebView activity.
import {createHash} from 'node:crypto'
export const cat=(...a)=>Buffer.concat(a.map(x=>Buffer.from(x)))
export const u16=(...a)=>cat(...a.map(x=>Buffer.from([x,x>>>8])))
export const u32=(...a)=>cat(...a.map(x=>u16(x,x>>>16)))
const pad=n=>Buffer.alloc((-n)&3)
export const hash=(a,name='sha256')=>createHash(name).update(a).digest()
export function manifest(){
 const attrs={label:1,name:3,exported:16,minSdkVersion:0x20c,versionCode:0x21b,targetSdkVersion:0x270,usesCleartextTraffic:0x4ec}
 const strings=Object.keys(attrs)
 function idx(s){if(!strings.includes(s))strings.push(s);return strings.indexOf(s)}
 const android=idx('android'),ns=idx('http://schemas.android.com/apk/res/android')
 const chunk=(type,h,b)=>cat(u16(type,h),u32(8+b.length),b)
 const node=(type,b)=>chunk(type,16,cat(u32(1,-1),b))
 const parts=[node(0x100,u32(android,ns))]
 function tag(name,values={},children=()=>{}){
   const i=idx(name)
   const fields=Object.entries(values).sort(([a],[b])=>attrs[a]-attrs[b]).map(([key,v])=>{
     const str=typeof v==='string',bool=typeof v==='boolean'
     return cat(u32(attrs[key]?ns:-1,idx(key),str?idx(v):-1),u16(8),[0,str?3:bool?18:16],u32(str?idx(v):bool?(v?-1:0):v))
   })
   parts.push(node(0x102,cat(u32(-1,i),u16(20,20,fields.length,0,0,0),...fields)))
   children()
   parts.push(node(0x103,u32(-1,i)))
 }
 tag('manifest',{versionCode:1,package:'cn.hi55555.acplink'},()=>{
   tag('uses-sdk',{minSdkVersion:26,targetSdkVersion:35})
   tag('uses-permission',{name:'android.permission.INTERNET'})
   tag('application',{label:'ACP Link',usesCleartextTraffic:true},()=>{
     tag('activity',{name:'cn.hi55555.acplink.Main',exported:true},()=>{
       tag('intent-filter',{},()=>{
         tag('action',{name:'android.intent.action.MAIN'})
         tag('category',{name:'android.intent.category.LAUNCHER'})
       })
     })
   })
 })
 parts.push(node(0x101,u32(android,ns)))
 let pool=Buffer.alloc(0)
 const offsets=strings.map(s=>{const n=pool.length;pool=cat(pool,u16(s.length),Buffer.from(s,'utf16le'),u16(0));return n})
 return chunk(3,8,cat(chunk(1,28,cat(u32(strings.length,0,0,28+4*strings.length,0,...offsets),pool,pad(pool.length))),
   chunk(0x180,8,u32(...Object.values(attrs).map(n=>0x1010000+n))),...parts))
}
function leb(n){return n<128?[n]:[128|(n&127),...leb(n>>>7)]}
export function dex(){
 const A='Landroid/app/Activity;',W='Landroid/webkit/WebView;',M='Lcn/hi55555/acplink/Main;',S='Landroid/webkit/WebSettings;'
 const B='Landroid/os/Bundle;',C='Landroid/content/Context;',T='Ljava/lang/String;',V='Landroid/view/View;'
 const url='file:///android_asset/index.html'
 const types=[A,W,M,S,B,C,T,V,'V','Z','I'].sort(),tid=t=>types.indexOf(t)
 const protos=[['V'],['V',B],['V',C],['V','Z'],['V',T],['V',V],[S],['V','I']]
 protos.sort(([a,b],[c,d])=>tid(a)-tid(c)||tid(b)-tid(d))
 const short=p=>p.map(t=>t[0]).join('')
 const methods=[]
 function method(cls,name,...sig){
   const p=protos.findIndex(p=>p.join()===sig.join())
   const m={cls,name,p};methods.push(m);return m
 }
 const init=method(M,'<init>','V'),create=method(M,'onCreate','V',B)
 const base=method(A,'<init>','V'),superCreate=method(A,'onCreate','V',B)
 const web=method(W,'<init>','V',C),settings=method(W,'getSettings',S)
 const js=method(S,'setJavaScriptEnabled','V','Z'),load=method(W,'loadUrl','V',T)
 const content=method(A,'setContentView','V',V),mixed=method(S,'setMixedContentMode','V','I')
 methods.sort((a,b)=>tid(a.cls)-tid(b.cls)||(a.name<b.name?-1:a.name>b.name?1:a.p-b.p))
 const strings=[...new Set([...types,...methods.map(m=>m.name),...protos.map(short),url])].sort(),sid=s=>strings.indexOf(s)
 const strOff=112,typeOff=strOff+strings.length*4,protoOff=typeOff+types.length*4,methodOff=protoOff+12*protos.length
 const classOff=methodOff+8*methods.length,dataOff=classOff+32
 let data=Buffer.alloc(0)
 const pos=()=>dataOff+data.length
 function put(b){const n=pos();data=cat(data,b);return n}
 function align(){put(pad(pos()))}
 const strIds=strings.map(s=>put(cat(leb(s.length),s,[0])))
 align()
 const lists=pos()
 const protoIds=protos.map(p=>cat(u32(sid(short(p)),tid(p[0]),p.length===1?0:put(cat(u32(1),u16(tid(p[1]),0))))))
 const mid=m=>methods.indexOf(m)
 const invoke=(op,m,a,b)=>[op+(b===undefined?0x1000:0x2000),mid(m),a|((b||0)<<4)]
 function code(regs,ins,words){
   align()
   return put(cat(u16(regs,ins,2,0),u32(0,words.length),u16(...words)))
 }
 const constructor=code(1,1,[...invoke(0x70,base,0),14])
 const onCreate=code(5,2,[
   ...invoke(0x6f,superCreate,3,4),0x22,tid(W),...invoke(0x70,web,0,3),
   ...invoke(0x6e,settings,0),0x10c,0x1212,...invoke(0x6e,js,1,2),
   0x0212,...invoke(0x6e,mixed,1,2),
   ...invoke(0x6e,content,3,0),0x21a,sid(url),...invoke(0x6e,load,0,2),14])
 const classData=put([0,0,1,1,...leb(mid(init)),...leb(0x10001),...leb(constructor),...leb(mid(create)),4,...leb(onCreate)])
 align()
 const map=pos()
 const entries=[[0,1,0],[1,strings.length,strOff],[2,types.length,typeOff],[3,protos.length,protoOff],[5,methods.length,methodOff],[6,1,classOff],
 [0x2002,strings.length,dataOff],[0x1001,protos.length-2,lists],[0x2001,2,constructor],[0x2000,1,classData],[0x1000,1,map]]
 put(cat(u32(entries.length),...entries.map(([t,n,o])=>cat(u16(t,0),u32(n,o)))))
 const out=cat('dex\n035\0',Buffer.alloc(24),u32(pos(),112,0x12345678,0,0,map,strings.length,strOff,types.length,typeOff,protos.length,protoOff,0,0,methods.length,methodOff,1,classOff,data.length,dataOff),
 u32(...strIds),u32(...types.map(sid)),...protoIds,...methods.map(m=>cat(u16(tid(m.cls),m.p),u32(sid(m.name)))),
 u32(tid(M),1,tid(A),0,-1,0,classData,0),data)
 hash(out.subarray(32),'sha1').copy(out,12)
 let a=1,b=0
 for(const v of out.subarray(12)){a=(a+v)%65521;b=(b+a)%65521}
 out.writeUInt32LE(a+65536*b,8)
 return out
}
