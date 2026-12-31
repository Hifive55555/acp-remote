import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {mkdirSync,writeFileSync,renameSync} from 'node:fs'
const root=dirname(dirname(fileURLToPath(import.meta.url)))
const stateDir=join(dirname(root),'profile')
mkdirSync(stateDir,{recursive:true})
process.env.HOME=stateDir
process.env.TMPDIR=stateDir
process.env.ACP_REMOTE_LOCALE='zh-CN'
const ready=join(root,'ready')
try{
  const {Controller}=await import('../electron/lib/controller.mjs')
  const {serve}=await import('./local.mjs')
  const owner=new Controller({androidPlugins:true,statePath:join(stateDir,'state.json'),locale:'zh-CN',hostScriptPath:join(root,'host/host.mjs')})
  owner.load()
  if(owner.peerStore.settings.name===(await import("node:os")).hostname())owner.peerStore.setSettings({name:'Android'})
  const url=await serve(owner,stateDir,{platform:'android',sourceApk:process.argv[2]})
  writeFileSync(ready+'.tmp',url,{mode:0o600})
  renameSync(ready+'.tmp',ready)
}catch(e){writeFileSync(ready,'ACP Remote 启动失败 '+String(e.stack||e))}
