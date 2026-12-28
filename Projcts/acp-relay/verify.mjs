import {readFileSync} from 'node:fs'
import {createHash,verify,X509Certificate} from 'node:crypto'
import assert from 'node:assert/strict'
import {crc32} from 'node:zlib'
const apk=readFileSync('ACP-Link.apk')
const sha=b=>createHash('sha256').update(b).digest()
const end=Buffer.from(apk.subarray(-22))
assert.equal(end.readUInt32LE(),0x06054b50)
const dir=end.readUInt32LE(16)
assert.equal(apk.toString('ascii',dir-16,dir),'APK Sig Block 42')
const size=Number(apk.readBigUInt64LE(dir-24)),offset=dir-size-8
assert.equal(Number(apk.readBigUInt64LE(offset)),size)
assert.equal(apk.readUInt32LE(offset+16),0x7109871a)
function record(bytes){
 const length=bytes.readUInt32LE()
 assert.ok(length+4<=bytes.length)
 return [bytes.subarray(4,4+length),bytes.subarray(4+length)]
}
const [signers]=record(apk.subarray(offset+20,dir-24))
const [signer]=record(signers)
const [signed,rest]=record(signer)
const [sigs,pk]=record(rest)
const [sig]=record(sigs)
assert.equal(sig.readUInt32LE(),0x103)
const [digests,more]=record(signed)
const [certs]=record(more)
const cert=new X509Certificate(record(certs)[0])
assert.deepEqual(cert.publicKey.export({type:'spki',format:'der'}),record(pk)[0])
assert.ok(verify('sha256',signed,cert.publicKey,record(sig.subarray(4))[0]))
end.writeUInt32LE(offset,16)
const chunks=[apk.subarray(0,offset),apk.subarray(dir,-22),end].map(bytes=>{
 const prefix=Buffer.alloc(5);prefix[0]=165;prefix.writeUInt32LE(bytes.length,1)
 return sha(Buffer.concat([prefix,bytes]))
})
const expected=sha(Buffer.concat([Buffer.from([90,3,0,0,0]),...chunks]))
assert.deepEqual(expected,record(record(digests)[0].subarray(4))[0])
for(let i=0;i<offset;){
 assert.equal(apk.readUInt32LE(i),0x04034b50)
 const name=apk.toString('utf8',i+30,i+30+apk.readUInt16LE(i+26))
 const start=i+30+apk.readUInt16LE(i+26)+apk.readUInt16LE(i+28)
 assert.equal(start%4,0)
 const b=apk.subarray(start,start+apk.readUInt32LE(i+18))
 assert.equal(crc32(b),apk.readUInt32LE(i+14))
 if(name==='classes.dex'){
   assert.equal(b.readUInt32LE(32),b.length)
   assert.deepEqual(createHash('sha1').update(b.subarray(32)).digest(),b.subarray(12,32))
 }
 if(name==='AndroidManifest.xml')assert.equal(b.readUInt32LE(4),b.length)
 console.log(name,b.length)
 i=start+b.length
}
console.log('PASS v2 RSA signature, content digest, CRC and alignment',sha(apk).toString('hex'))
