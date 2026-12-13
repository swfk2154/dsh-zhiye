import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import http from 'node:http'

const HERE=path.dirname(fileURLToPath(import.meta.url))
const EMBED_PY=path.join(HERE,'embed.py')
const PY_REL=path.join('venv','bin','python')
const MODEL_REL=path.join('model','model.onnx')
const TOKENIZER_REL=path.join('model','tokenizer.json')

const TRUE=/^(1|true|on|yes)$/i
const home=()=>{
  const v=typeof process.env.ZHIYE_EMBED_HOME==='string'?process.env.ZHIYE_EMBED_HOME.trim():''
  return v?path.resolve(v):path.join(os.homedir(),'.local','share','zhiye-embed')
}
const forcedOff=()=>TRUE.test(String(process.env.ZHIYE_EMBED_OFF||'').trim())||
  String(process.env.ZHIYE_EMBED||'').trim().toLowerCase()==='off'

const isFile=p=>{try{return fs.statSync(p).isFile()}catch{return false}}
const isExec=p=>{try{fs.accessSync(p,fs.constants.X_OK);return true}catch{return false}}


// Factory contract: no I/O beyond local file checks until embed().
// id identifies the vector space; semantic.js adds the actual output dimension.
export function modelConfig(){
  const base=home(),file=path.join(base,'provider.json')
  const override=forcedOff()?'off':process.env.ZHIYE_EMBED_PROVIDER?.trim().toLowerCase()
  let name=override
  if(!name){
    try{name=JSON.parse(fs.readFileSync(file,'utf8')).backend}
    catch(e){name=e.code==='ENOENT'?'onnx':'off'}
  }
  const backend=['onnx','ollama'].includes(name)?name:'off'
  const model=backend==='ollama'?ollamaModel():backend==='onnx'?'bge-small-zh-v1.5':''
  return {base,file,backend,model,locked:Boolean(override)}
}
const ollamaModel=()=>(process.env.ZHIYE_OLLAMA_MODEL??'nomic-embed-text').trim()

export function provider(){
  const {base,backend}=modelConfig()
  return candidate(base,backend)
}

export function candidate(base,name){
  try{
    switch(name){
      case 'onnx':return onnx(base)
      case 'ollama':return ollama(base)
      default:return null
    }
  }catch{return null}
}

function ollama(base){
  const origin=process.env.ZHIYE_OLLAMA_URL??'http://127.0.0.1:11434'
  const match=/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?\/?$/i.exec(origin.trim())
  if(!match)return null
  const hostname=match[1]==='[::1]'?'::1':'127.0.0.1'
  const port=Number(match[2]??80)
  const model=ollamaModel()
  if(!port||port>65535||!model||/(:|-)(cloud)$/i.test(model))return null
  const id=JSON.stringify(['ollama',hostname,port,model])
  let active
  async function embed(input,{timeout}){
    // Numeric address, dedicated connection, no proxy, DNS or redirects.
    const req=http.request({hostname,port,path:'/api/embed',method:'POST',agent:false,
      headers:{'Content-Type':'application/json'}})
    active=req
    const timer=setTimeout(()=>req.destroy(new Error('embed timeout')),timeout)
    try{
      const response=await new Promise((resolve,reject)=>{
        req.once('error',reject).once('response',resolve)
        req.end(JSON.stringify({model,input}))
      })
      if(response.statusCode!==200)throw new Error('embed HTTP error')
      let size=0
      const chunks=[]
      for await(const chunk of response){
        size+=chunk.length
        if(size>16*1024*1024)throw new Error('embed response too large')
        chunks.push(chunk)
      }
      const body=JSON.parse(Buffer.concat(chunks).toString())
      if(body.error||body.model!=null&&body.model!==model)throw new Error('unexpected model')
      return body.embeddings
    }finally{
      clearTimeout(timer)
      req.destroy()
      active=null
    }
  }
  return {base,id,embed,close:()=>active?.destroy(new Error('closed'))}
}

function onnx(base){
  if(!isFile(EMBED_PY)||!isExec(path.join(base,PY_REL)))return null
  const files=[MODEL_REL,TOKENIZER_REL].map(rel=>fs.statSync(path.join(base,rel)))
  if(!files.every(f=>f.isFile()))return null
  const id=JSON.stringify(['onnx',...files.map(f=>[f.size,f.mtimeMs,f.ino,f.ctimeMs])])
  let worker=null
  let outBuf=''
  let pending=[]                // {resolve,reject,timer}
  let idleTimer=null
  const idleMs=()=>Math.max(1000,Number(process.env.ZHIYE_EMBED_IDLE_MS)||120000)
  function armIdle(){
    if(idleTimer)clearTimeout(idleTimer)
    idleTimer=setTimeout(()=>{
      idleTimer=null
      if(!pending.length)killWorker('idle')
    },idleMs())
    idleTimer.unref?.()
  }

  function killWorker(reason){
    const child=worker
    worker=null
    outBuf=''
    if(idleTimer){clearTimeout(idleTimer);idleTimer=null}
    const list=pending
    pending=[]
    for(const p of list){
      clearTimeout(p.timer)
      p.reject(new Error(reason))
    }
    if(child){
      try{child.stdin?.destroy()}catch{}
      try{child.kill('SIGKILL')}catch{}
    }
  }

  function startWorker(){
    if(worker)return worker
    const child=spawn(path.join(base,PY_REL),[EMBED_PY],{
      cwd:HERE,
      env:{
        ...process.env,
        ZHIYE_EMBED_HOME:base,
        PYTHONUNBUFFERED:'1',
        HF_HUB_OFFLINE:'1',
        TRANSFORMERS_OFFLINE:'1',
        TOKENIZERS_PARALLELISM:'false',
      },
      stdio:['pipe','pipe','pipe'],
    })
    worker=child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{if(worker===child)onData(chunk)})
    child.stderr.resume()
    child.stdin.on('error',()=>{if(worker===child)killWorker('embed stdin failed')})
    child.on('error',()=>{
      if(worker===child)killWorker('embed spawn failed')
    })
    child.on('exit',()=>{
      if(worker===child)killWorker('embed exited')
    })
    // 宿主退出时别把 python 留在后台。
    const stop=()=>{try{child.kill('SIGKILL')}catch{}}
    process.once('exit',stop)
    child.once('close',()=>process.off('exit',stop))
    return child
  }

  function onData(chunk){
    outBuf+=chunk
    let i
    while((i=outBuf.indexOf('\n'))>=0){
      const line=outBuf.slice(0,i).trim()
      outBuf=outBuf.slice(i+1)
      if(!line)continue
      let msg
      try{msg=JSON.parse(line)}catch{continue}
      // 协议 v1 是 {"vectors":[[...]]}；早期/裸数组写法也接住，免得两侧版本漂移就整体失效。
      const vecs=Array.isArray(msg)?msg:Array.isArray(msg?.vectors)?msg.vectors:null
      if(!vecs)continue
      const p=pending.shift()
      if(!p)continue
      clearTimeout(p.timer)
      p.resolve(vecs)
    }
  }

  async function embed(texts,{query,timeout:limit}){
    const child=startWorker()
    try{
      return await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>killWorker('embed timeout'),limit)
        pending.push({resolve,reject,timer})
        try{child.stdin.write(JSON.stringify({texts,query:Boolean(query)})+'\n')}
        catch{killWorker('embed write failed')}
      })
    }finally{if(worker)armIdle()}
  }
  return {id,base,embed,close:()=>killWorker('closed')}
}
