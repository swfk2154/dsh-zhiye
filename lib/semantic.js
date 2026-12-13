import fsp from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {provider} from './providers.js'
import {normal} from './disk.js'
import {live,isExpired} from './facts.js'

// 语义检索（可选能力）。
//
// 只做一件事：把「可见的最新事实」和「这一轮的问题」各自算成向量，返回余弦
// 降序的 [{row,score}]。词法检索仍在 rank.js，融合在 hybrid.js，这里不抢活。
//
// 约束（刻意的）：
//   · 默认本机 ONNX；显式 ZHIYE_EMBED_PROVIDER=ollama 才请求环回服务。
//   · 不阻塞引擎。进程懒启动、按批请求、带超时；空闲自动回收；缓存预暖可选。
//   · 只碰本机。ZHIYE_EMBED_HOME 可换根目录，默认 ~/.local/share/zhiye-embed/。
//   · 只读可见事实。归档、过期、被新修订顶掉的条目一律不参与。
//
// 本机文件布局（约定）：
//   <home>/venv/bin/python          解释器
//   <home>/model/model.onnx         Xenova/bge-small-zh-v1.5 量化模型
//   <home>/model/tokenizer.json     分词器
//   lib/embed.py                    常驻进程（stdin 每行 {texts,query}，stdout 每行 {vectors}）
//
// 环境变量：
//   ZHIYE_EMBED_HOME     模型根目录
//   ZHIYE_EMBED_OFF=1    或 ZHIYE_EMBED=off，强制禁用
//   ZHIYE_EMBED_TIMEOUT  单次请求超时毫秒（默认 12000，首次含加载 30000）
//   ZHIYE_EMBED_IDLE_MS  空闲回收毫秒（默认 120000）
//   ZHIYE_EMBED_BATCH    每批条数（默认 24）
//   ZHIYE_EMBED_BUDGET   单次调用总预算毫秒（默认 20000）

export function enabled(){return !!provider()}

let backend=null
const MAX_ENTRIES=5000
const vecs=new Map()          // hash -> {v:number[], n:number}
let cacheDim=0
let dirty=false
let flushTimer=null
let everBooted=false
let failStreak=0
let blockedUntil=0

const sha=t=>createHash('sha256').update(t,'utf8').digest('hex')
const pack=a=>{
  const v=a
  let n=0
  for(const x of v)n+=x*x
  return {v,n:Math.sqrt(n)}
}

// All transitions and delayed writes run on hitsChain, including close().
async function reset(){
  backend?.close()
  await saveCache()
  backend=null
  dirty=false
  cacheDim=0
  vecs.clear()
  everBooted=false
  noteOk()
}

async function select(next){
  if(next?.base!==backend?.base||next?.id!==backend?.id){
    await reset()
    backend=next
  }
  return backend&&!blocked()
}

const cacheFile=()=>path.join(backend.base,'cache',`semantic-${sha(backend.id)}-${cacheDim}.json`)
const valid=(a,d)=>Array.isArray(a)&&a.length===d&&d>0&&d<=32768&&
  a.every(Number.isFinite)&&Number.isFinite(a.reduce((sum,x)=>sum+x*x,0))&&a.some(x=>x*x>0)

async function useDimension(dim){
  if(cacheDim===dim)return
  await saveCache()
  dirty=false
  vecs.clear()
  cacheDim=dim
  try{
    const db=JSON.parse(await fsp.readFile(cacheFile(),'utf8'))
    if(db.v!==2||db.model!==backend.id||db.dim!==dim)return
    for(const [key,a] of Object.entries(db.items)){
      if(vecs.size>=MAX_ENTRIES)break
      if(valid(a,dim))vecs.set(key,pack(a))
    }
  }catch{} // Missing or malformed cache: rebuild on demand.
}

function flushSoon(){
  dirty=true
  if(flushTimer)return
  flushTimer=setTimeout(()=>{
    flushTimer=null
    hitsChain(saveCache).catch(()=>{})
  },1500)
  // 刻意不 unref：缓存是「增量」承诺的一部分，进程收尾前这一轮写入必须真的发生。
}

async function saveCache(){
  clearTimeout(flushTimer)
  flushTimer=null
  if(!dirty)return
  dirty=false
  const file=cacheFile()
  try{
    await fsp.mkdir(path.dirname(file),{recursive:true,mode:0o700})
    const items={}
    let n=0
    for(const [k,{v}] of vecs){
      if(n>=MAX_ENTRIES)break
      items[k]=v.map(x=>Math.round(x*1e5)/1e5)
      n++
    }
    const body=JSON.stringify({v:2,model:backend.id,dim:cacheDim,items})
    const tmp=`${file}.tmp-${process.pid}`
    await fsp.writeFile(tmp,body,{mode:0o600})
    await fsp.rename(tmp,file)
    try{await fsp.chmod(file,0o600)}catch{}
  }catch{
    dirty=true
  }
}
// 连续硬失败（超时/拉不起来）就先安静一会儿：模型坏了不该每轮都去拉进程。
const blocked=()=>Date.now()<blockedUntil
const noteFail=()=>{
  failStreak++
  if(failStreak>=2)blockedUntil=Date.now()+60000
}
const noteOk=()=>{failStreak=0;blockedUntil=0}

const timeoutMs=()=>Math.max(1000,Number(process.env.ZHIYE_EMBED_TIMEOUT)||(everBooted?12000:30000))
const batchSize=()=>Math.max(1,Math.min(128,Number(process.env.ZHIYE_EMBED_BATCH)||24))
const budget=()=>Math.max(1000,Number(process.env.ZHIYE_EMBED_BUDGET)||20000)
// ── 文本与向量 ──────────────────────────────────────────────────────────────

const docText=r=>normal([
  String(r.text||'').slice(0,600),
  String(r.key||'').slice(0,120),
  Array.isArray(r.tags)?r.tags.slice(0,6).join(' '):'',
].filter(Boolean).join(' ')).slice(0,800)

const seen=(rows)=>live(rows).filter(r=>r&&r.state==='active'&&!isExpired(r)&&
  typeof r.text==='string'&&r.text.trim())

const hitsChain=(()=>{
  let chain=Promise.resolve()
  return fn=>{
    const p=chain.then(fn,fn)
    chain=p.then(()=>{},()=>{})
    return p
  }
})()


async function request(texts,query,deadline,expected){
  const timeout=Math.min(timeoutMs(),deadline-Date.now())
  if(timeout<=0)throw new Error('budget exhausted')
  try{
    const result=await backend.embed(texts,{query,timeout})
    const dim=expected??result?.[0]?.length
    if(!Array.isArray(result)||result.length!==texts.length||!result.every(a=>valid(a,dim)))
      throw new Error('invalid embedding batch')
    everBooted=true
    return result
  }catch(e){noteFail();throw e}
}

async function documents(list,deadline,dim){
  // Warm-up has no query: use one real document to determine the space.
  if(!list.length)return
  if(!dim){
    const [first]=await request([list[0].text],false,deadline)
    dim=first.length
    await useDimension(dim)
    vecs.set(list[0].hash,pack(first))
    flushSoon()
  }else await useDimension(dim)
  const need=list.filter(x=>!vecs.has(x.hash))
  const size=Math.floor(batchSize())
  for(let i=0;i<need.length;i+=size){
    const chunk=need.slice(i,i+size)
    const vectors=await request(chunk.map(x=>x.text),false,deadline,dim)
    chunk.forEach(({hash},j)=>vecs.set(hash,pack(vectors[j])))
    flushSoon()
  }
  noteOk()
}

const cosine=(a,b)=>{
  if(!a||!b||!a.n||!b.n)return 0
  const len=Math.min(a.v.length,b.v.length)
  let dot=0
  for(let i=0;i<len;i++)dot+=a.v[i]*b.v[i]
  return dot/(a.n*b.n)
}

/** 语义命中：[{row,score}]，余弦降序。任何异常都退成空数组。 */
export function semanticHits(rows,query){
  const next=provider()
  return hitsChain(()=>hitsNow(rows,query,next))
}

async function hitsNow(rows,query,next){
  try{
    if(!await select(next)||typeof query!=='string'||!query.trim())return []
    const list=seen(rows)
    if(!list.length)return []
    const items=new Map()
    for(const r of list){
      const text=docText(r)
      if(!text)continue
      const h=sha(text)
      if(!items.has(h))items.set(h,{hash:h,text})
    }
    const deadline=Date.now()+budget()
    const [vector]=await request([normal(query).slice(0,240)],true,deadline)
    await documents([...items.values()],deadline,vector.length)
    const qv=pack(vector)
    const out=[]
    for(const r of list){
      const dv=vecs.get(sha(docText(r)))
      if(!dv||!dv.n)continue
      out.push({row:r,score:Math.round(cosine(qv,dv)*1e4)/1e4})
    }
    out.sort((a,b)=>b.score-a.score||String(a.row.id).localeCompare(String(b.row.id)))
    return out
  }catch{
    return []
  }
}

/** 预热缓存：把可见事实先算成向量，之后每轮只算问题。返回有向量可用的行数。 */
export function warm(rows,{limit=2000}={}){
  const next=provider()
  return hitsChain(async()=>{
    try{
      if(!await select(next))return 0
      const list=seen(rows).slice(0,Math.max(0,limit))
      const items=new Map()
      for(const r of list){
        const text=docText(r)
        if(!text)continue
        const h=sha(text)
        if(!items.has(h))items.set(h,{hash:h,text})
      }
      await documents([...items.values()],Date.now()+budget())
      await saveCache()
      let ready=0
      for(const r of list)if(vecs.has(sha(docText(r))))ready++
      return ready
    }catch{
      return 0
    }
  })
}

/** 收起后台进程并落盘。宿主卸载或测试收尾时调用。 */
export function close(){return hitsChain(reset)}
