import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {candidate,modelConfig} from './providers.js'

const cli=fileURLToPath(new URL('./models.js',import.meta.url))
let busy=false,message='',lastBase,checked

export function modelStatus(){
  const {base,backend,model,locked}=modelConfig()
  const p=candidate(base,backend)
  const known=checked?.base===base&&checked.id===p?.id
  const ready=Boolean(p&&(known?checked.ok:backend==='onnx'))
  const fallback=backend==='off'?'语义检索已关闭':ready?'模型已就绪':p?'请测试本机服务':'请检查模型安装或配置'
  return {backend,model,ready,busy,locked,message:(locked?'环境变量已锁定。':'')+((lastBase===base&&message)||fallback)}
}

function install(base){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'install'],{stdio:'ignore',detached:process.platform!=='win32',
      env:{...process.env,ZHIYE_EMBED_HOME:base}})
    let expired=false
    const timer=setTimeout(()=>{
      expired=true
      try{if(process.platform==='win32')child.kill();else process.kill(-child.pid,'SIGKILL')}
      catch{child.kill('SIGKILL')}
    },600000)
    child.once('error',e=>{clearTimeout(timer);reject(e)})
    child.once('close',code=>{
      clearTimeout(timer)
      if(expired)reject(Error('install timeout'))
      else if(code!==0)reject(Error('install failed'))
      else resolve()
    })
  })
}

function save({base,file},backend){
  fs.mkdirSync(base,{recursive:true,mode:0o700})
  const tmp=file+'.'+randomUUID()
  try{
    fs.writeFileSync(tmp,JSON.stringify({backend}),{flag:'wx',mode:0o600})
    fs.renameSync(tmp,file)
  }finally{try{fs.unlinkSync(tmp)}catch{}}
}

async function run(action,config){
  const {base}=config
  const backend=action==='install'?'onnx':action==='test'?config.backend:action
  let failure='安装失败，请检查网络和运行环境'
  try{
    if(action==='install')await install(base)
    failure=backend==='onnx'?'验证失败，请检查本机模型安装':'验证失败，请检查本机 Ollama 服务和模型'
    message='正在验证模型'
    const p=candidate(base,backend)
    if(!p)throw Error('missing')
    try{
      const timeout=Math.min(60000,Math.max(1000,Number(process.env.ZHIYE_EMBED_TIMEOUT)||30000))
      const batch=await p.embed(['知页模型测试'],{query:true,timeout})
      const v=batch?.[0]
      if(!Array.isArray(batch)||batch.length!==1||!Array.isArray(v)||v.length>32768||!v.every(Number.isFinite))throw Error('invalid')
      const norm=v.reduce((s,x)=>s+x*x,0)
      if(!Number.isFinite(norm)||!norm)throw Error('invalid')
      checked={base,id:p.id,ok:true}
    }catch(e){checked={base,id:p.id,ok:false};throw e}
    finally{p.close()}
    if(action==='test'){message='模型测试通过';return}
    const now=modelConfig()
    if(now.locked||now.base!==base||candidate(base,backend)?.id!==p.id){message='配置已变化，请重试';return}
    failure='保存失败，已保留原设置'
    save(config,backend)
    message=backend==='onnx'?'验证通过，已启用 ONNX':'验证通过，已启用 Ollama'
  }catch(e){message=/timeout/.test(e.message)?'操作超时，请重试':failure}
  finally{busy=false}
}

export function startModelAction(action){
  if(!['test','install','onnx','ollama','off'].includes(action))return '未知操作'
  if(busy)return '模型任务进行中，请稍候'
  const config=modelConfig()
  if(config.locked&&action!=='test')return '后端已由环境变量锁定'
  if(action==='test'&&config.backend==='off')return '语义检索已关闭'
  lastBase=config.base
  if(action==='off'){
    try{save(config,'off');message='语义检索已关闭'}catch{message='保存失败，已保留原设置'}
    return message
  }
  busy=true
  message=action==='install'?'正在后台安装 ONNX':'正在后台验证模型'
  queueMicrotask(()=>run(action,config))
  return message
}
