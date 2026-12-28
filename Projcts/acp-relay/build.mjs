import {cat,u16,u32,hash,dex,manifest} from './android.mjs'
import {crc32} from 'node:zlib'
import {readFileSync as read,writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {sign,X509Certificate,verify} from 'node:crypto'
const lp=b=>cat(u32(b.length),b),long=n=>u32(n,0)
const files={'AndroidManifest.xml':manifest(),'classes.dex':dex(),'assets/index.html':Buffer.from(read('index.html','utf8').replace('/*LINK*/',()=>read('link.js','utf8')))}
let data=Buffer.alloc(0),directory=Buffer.alloc(0)
for(const [name,b] of Object.entries(files)){
 const h=cat(u16(20,0,0,0,0x5821),u32(crc32(b),b.length,b.length),u16(name.length))
 const extra=Buffer.alloc((-(data.length+30+name.length))&3)
 directory=cat(directory,u32(0x02014b50),u16(20),h,u16(0,0,0,0),u32(0,data.length),name)
 data=cat(data,u32(0x04034b50),h,u16(extra.length),name,extra,b)
}
const end=offset=>cat(u32(0x06054b50),u16(0,0,3,3),u32(directory.length,offset),u16(0))
const digest=(...parts)=>hash(cat([0x5a],u32(parts.length),...parts.map(b=>hash(cat([0xa5],lp(b))))))
const alg=u32(0x0103)
const temp=mkdtempSync(tmpdir()+'/acplink-')
try{
 const key=temp+'/key',cert=temp+'/cert'
 execFileSync('openssl',['req','-new','-newkey','rsa:2048','-nodes','-x509','-days','3650','-subj','/CN=ACP Link Test','-outform','DER','-keyout',key,'-out',cert],{stdio:'ignore'})
 const certificate=read(cert),pub=new X509Certificate(certificate).publicKey
 const signed=cat(lp(lp(cat(alg,lp(digest(data,directory,end(data.length)))))),lp(lp(certificate)),lp(Buffer.alloc(0)))
 const signature=sign('sha256',signed,read(key))
 if(!verify('sha256',signed,pub,signature))throw Error('signature')
 const signer=cat(lp(signed),lp(lp(cat(alg,lp(signature)))),lp(pub.export({type:'spki',format:'der'})))
 const entry=cat(u32(0x7109871a),lp(lp(signer)))
 const size=long(entry.length+32)
 const block=cat(size,long(entry.length),entry,size,'APK Sig Block 42')
 const apk=cat(data,block,directory,end(data.length+block.length))
 writeFileSync('ACP-Link.apk',apk)
 console.log('SHA256',hash(apk).toString('hex'))
}finally{rmSync(temp,{recursive:true})}
