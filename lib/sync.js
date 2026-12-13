// 知页 v2 · 多主机同步（ARCHITECTURE-v2.md 第 5 节）。
// 纯标准库；错误一律是 disk.js 的 Notice，文案中文、全角标点。
// 远端协议：POST {url}，头 X-Zhiye-Token（另带 X-Zhiye: 1 与 Content-Type: application/json，
// 与 index.js 的 /dsh-zhiye/api 入口一致），body {action:'sync-pull'|'sync-push', bundle, cwd}。
// 只接受 https；默认不启用，由调用方显式调用 pull()/push()。
import fs from 'node:fs'
import {isAbsolute,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {Notice,guard,hash,home,validName,validate,domain,identity,normal,readDB,commit,withLock} from './disk.js'

const FORMAT='zhiye-sync-v1'
const JOURNAL=/^[a-f0-9]{64}\.journal\.json$/
const BAD='同步数据的格式不符，已停止处理。'
const BAD_JOURNAL='同步数据的日志格式不符，已停止处理。'
const BIG='日志文件过大，已停止处理。'
// 与 lib/journal.js 的校验保持一致：写出去的日志必须能被 journal.js 读回。
const ROLES=['user','assistant']
const RESERVED=new Set(['__proto__','constructor','prototype'])
const MAX_SUMMARY=1200
const MAX_TURN=4000+'…（已截断）'.length
const MAX_JOURNAL=64*1024*1024
const isObject=v=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
const iso=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))
const rev=r=>Number.isSafeInteger(r?.rev)?r.rev:0
const stamp=r=>Date.parse(r?.updated)||0
const mark=r=>r.id+':'+rev(r)

// 键顺序不同的两份等价数据也要判为相同，否则同版本会被误报成冲突。
function canonical(v){
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']'
  if(isObject(v))return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}'
  return String(JSON.stringify(v))
}
// 复用 store.js 的去重键（domain+normal(text)）与事实键（identity），但容忍缺字段的入参。
const safe=r=>({...r,track:typeof r.track==='string'?r.track:'',branch:typeof r.branch==='string'?r.branch:'',
  session:typeof r.session==='string'?r.session:'',created:typeof r.created==='string'?r.created:'',
  key:typeof r.key==='string'?r.key:'',text:typeof r.text==='string'?r.text:''})
const dupKey=r=>{const s=safe(r);return domain(s)+normal(s.text)}
const factKey=r=>{const s=safe(r);return s.key&&s.state==='active'?identity(s):''}

// 日志分区：结构按 lib/journal.js 的契约校验，且 data.cwd 的哈希必须就是文件名，
// 否则写下去的文件 journal.js 永远读不回来。
function checkJournal(data,name){
  guard(isObject(data)&&data.version===1&&typeof data.cwd==='string'&&hash(data.cwd)+'.journal.json'===name,BAD_JOURNAL)
  const sessions=data.sessions
  guard(isObject(sessions)&&Object.getPrototypeOf(sessions)===Object.prototype,BAD_JOURNAL)
  for(const id of Object.keys(sessions)){
    const s=sessions[id]
    guard(typeof id==='string'&&id.length>0&&id.length<=128&&!RESERVED.has(id)&&isObject(s)&&s.id===id&&
      iso(s.started)&&iso(s.updated)&&Number.isSafeInteger(s.turn)&&s.turn>=0&&Array.isArray(s.turns)&&
      typeof s.summary==='string'&&s.summary.length<=MAX_SUMMARY&&
      (s.summary===''?s.summarizedAt==='':iso(s.summarizedAt)),BAD_JOURNAL)
    for(const t of s.turns)
      guard(isObject(t)&&iso(t.t)&&ROLES.includes(t.role)&&typeof t.text==='string'&&t.text.trim()!==''&&
        t.text.length<=MAX_TURN&&Number.isSafeInteger(t.turn)&&t.turn>=0,BAD_JOURNAL)
  }
  return data
}
function readJournal(root,name){
  const path=resolve(root,name)
  const st=fs.statSync(path,{throwIfNoEntry:false})
  if(!st)return null
  guard(st.isFile()&&st.size<=MAX_JOURNAL,BIG)
  let data
  try{data=JSON.parse(fs.readFileSync(path,'utf8'))}catch{throw new Notice('日志文件不符合知页格式，已停止处理。')}
  return checkJournal(data,name)
}
function writeJSON(path,data){
  const text=JSON.stringify(data)
  guard(Buffer.byteLength(text)<=MAX_JOURNAL,BIG)
  const tmp=path+'.'+randomUUID()+'.tmp'
  try{
    fs.writeFileSync(tmp,text,{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true})}
}

// 同 id 的会话保留消息更多的一方，同样多则保留更新时间更晚的一方；摘要只补缺，不覆盖。
function mergeJournal(root,name,remote){
  const local=readJournal(root,name)||{version:1,cwd:remote.cwd,sessions:{}}
  const sessions={...local.sessions}
  let changed=0
  for(const id of Object.keys(remote.sessions)){
    const next=remote.sessions[id],have=sessions[id]
    if(have&&!(next.turns.length>have.turns.length||(next.turns.length===have.turns.length&&stamp(next)>stamp(have))))continue
    const kept={...next}
    if(have&&!next.summary&&have.summary){kept.summary=have.summary;kept.summarizedAt=have.summarizedAt}
    sessions[id]=kept
    changed++
  }
  if(changed)writeJSON(resolve(root,name),{version:1,cwd:local.cwd||remote.cwd,sessions})
  return changed
}

// 导出：分区读取沿用 lib/backup.js 的做法（在进程锁内整库读一遍），日志文件按 kind:'journal' 一起导出。
// 给出 cwd 时只导出 shared.json + 该项目的分区与日志；不给则导出库里的全部分区与日志。
export function exportBundle({root=home(),cwd}={}){
  guard(typeof root==='string'&&root,'记忆库目录无效。')
  const scoped=typeof cwd==='string'&&cwd!==''
  if(scoped)guard(isAbsolute(cwd),'同步需要绝对路径的项目目录。')
  const want=new Set()
  if(scoped){
    want.add(hash(cwd))
    try{want.add(hash(fs.realpathSync(cwd)))}catch{ /* 目录不存在时按原路径的哈希找文件 */ }
  }
  const partitions=withLock(root,()=>{
    const names=fs.readdirSync(root)
    const mine=name=>!scoped||name==='shared.json'||want.has(name.slice(0,64))
    const out=[]
    for(const name of names.filter(validName).sort())
      if(mine(name))out.push({name,data:readDB(root,name)})
    for(const name of names.filter(n=>JOURNAL.test(n)).sort())
      if(mine(name))out.push({name,kind:'journal',data:readJournal(root,name)})
    return out
  })
  return {format:FORMAT,at:new Date().toISOString(),partitions}
}

// 合并：id 相同比 rev，高者胜；id 不同按 store 的去重键判重，重复者保留 updated 新的；
// 裁决不了的情况（版本号相同内容不同、同一事实键已有已确认条目）只报告，不删除任何已有行。
// 返回的 rows 是 current 的浅拷贝加上胜出的 incoming 行，不修改传入的行对象。
export function mergeRows(current,incoming){
  guard(Array.isArray(current)&&Array.isArray(incoming),BAD)
  const rows=current.slice()
  const conflicts=[]
  const byId=new Map(),byDup=new Map(),byFact=new Map()
  const add=(m,k,i)=>{const a=m.get(k);if(a)a.push(i);else m.set(k,[i])}
  const remove=(m,k,i)=>{const a=m.get(k);if(!a)return;const p=a.indexOf(i);if(p>=0)a.splice(p,1);if(!a.length)m.delete(k)}
  const link=(i,row)=>{
    byId.set(row.id,i)
    add(byDup,dupKey(row),i)
    const f=factKey(row)
    if(f)add(byFact,f,i)
  }
  const place=(i,row)=>{
    const old=rows[i]
    if(byId.get(old.id)===i)byId.delete(old.id)
    remove(byDup,dupKey(old),i)
    const f=factKey(old)
    if(f)remove(byFact,f,i)
    rows[i]=row
    link(i,row)
  }
  rows.forEach((row,i)=>{if(isObject(row)&&typeof row.id==='string')link(i,row)})
  for(const row of incoming){
    guard(isObject(row)&&typeof row.id==='string'&&row.id!=='',BAD)
    const at=byId.get(row.id)
    if(at!==undefined){
      const have=rows[at]
      if(rev(row)>rev(have))place(at,row)
      else if(rev(row)===rev(have)&&canonical(row)!==canonical(have))
        conflicts.push({id:row.id,kept:mark(have),dropped:mark(row),reason:'版本号相同但内容不同，保留已有版本。'})
      continue
    }
    const dup=byDup.get(dupKey(row))?.[0]
    if(dup!==undefined){
      if(stamp(row)>stamp(rows[dup]))place(dup,row)
      continue
    }
    const fact=byFact.get(factKey(row))?.[0]
    if(fact!==undefined){
      conflicts.push({id:row.id,kept:mark(rows[fact]),dropped:mark(row),reason:'同一事实键已有已确认条目，该版本未写入。'})
      continue
    }
    rows.push(row)
    link(rows.length-1,row)
  }
  return {rows,conflicts}
}

// 远端返回的整包先整体校验：任何一项不符都抛 Notice，此时本地一个字都不会写。
export function checkBundle(bundle){
  guard(isObject(bundle)&&bundle.format===FORMAT&&Array.isArray(bundle.partitions),BAD)
  const seen=new Set(),parts=[]
  for(const part of bundle.partitions){
    guard(isObject(part)&&typeof part.name==='string'&&!seen.has(part.name),BAD)
    seen.add(part.name)
    if(part.kind==='journal'){
      guard(JOURNAL.test(part.name),BAD)
      parts.push({name:part.name,kind:'journal',data:checkJournal(part.data,part.name)})
    }else{
      guard(part.kind===undefined||part.kind==='memory',BAD)
      guard(validName(part.name),BAD)
      parts.push({name:part.name,kind:'memory',data:validate(part.data,part.name==='shared.json')})
    }
  }
  return parts
}

// 设置不参与同步：已有分区保留本地设置与 cwd，只有本地没有 cwd 时才沿用远端的。
export function applyBundle(root,parts){
  const out={added:0,updated:0,conflicts:[],journalSessions:0}
  withLock(root,()=>{
    for(const part of parts){
      if(part.kind==='journal'){out.journalSessions+=mergeJournal(root,part.name,part.data);continue}
      const db=readDB(root,part.name)
      const before=new Map(db.rows.map(r=>[r.id,canonical(r)]))
      const {rows,conflicts}=mergeRows(db.rows,part.data.rows)
      out.conflicts.push(...conflicts)
      for(const row of rows){
        const old=before.get(row.id)
        if(old===undefined)out.added++
        else if(old!==canonical(row))out.updated++
      }
      if(rows.length===db.rows.length&&rows.every((r,i)=>r===db.rows[i]))continue
      const next={...db,rows}
      if(part.name!=='shared.json'&&!next.cwd&&typeof part.data.cwd==='string')next.cwd=part.data.cwd
      commit(root,part.name,next)
    }
  })
  return out
}

function checkEndpoint(url,fetchImpl){
  guard(typeof url==='string'&&url.trim()!=='','请填写同步地址。')
  let parsed
  try{parsed=new URL(url)}catch{throw new Notice('同步地址格式不正确。')}
  guard(parsed.protocol==='https:','同步地址必须使用 https。')
  guard(typeof fetchImpl==='function','缺少可用的网络请求实现。')
}
async function refused(res){
  let detail=''
  try{
    const text=typeof res?.text==='function'?await res.text():''
    const parsed=text?JSON.parse(text):null
    if(typeof parsed?.error==='string')detail=parsed.error.slice(0,120)
  }catch{ /* 响应体不可读时只报状态码 */ }
  return new Notice('同步失败：远端返回 '+(res?.status??'未知状态')+(detail?'（'+detail+'）':'')+'。')
}
async function request(url,token,body,fetchImpl){
  const headers={'Content-Type':'application/json','X-Zhiye':'1'}
  if(typeof token==='string'&&token.trim()!=='')headers['X-Zhiye-Token']=token.trim()
  let res
  try{res=await fetchImpl(url,{method:'POST',headers,body:JSON.stringify(body)})}
  catch(e){throw e instanceof Notice?e:new Notice('同步失败：无法连接远端（'+(e?.message||'未知错误')+'）。')}
  const ok=Boolean(res)&&(res.ok===true||(res.ok===undefined&&Number.isInteger(res.status)&&res.status>=200&&res.status<300))
  if(!ok)throw await refused(res)
  if(typeof res.text!=='function')throw new Notice(BAD)
  let data
  try{data=JSON.parse(await res.text())}catch{throw new Notice('同步响应不是有效的 JSON，已停止处理。')}
  return data
}

// 拉取：把远端的分区与日志并入本地。响应可以是 bundle 本身，也可以是 {bundle}。
export async function pull({url,token,cwd,root=home(),fetchImpl=globalThis.fetch}={}){
  checkEndpoint(url,fetchImpl)
  const bundle=exportBundle({root,cwd})
  const data=await request(url,token,{action:'sync-pull',bundle,cwd},fetchImpl)
  const remote=isObject(data)&&isObject(data.bundle)?data.bundle:data
  return applyBundle(root,checkBundle(remote))
}

// 推送：把本地导出整包发给远端，由远端裁决并回报 accepted 与 conflicts。
export async function push({url,token,cwd,root=home(),fetchImpl=globalThis.fetch}={}){
  checkEndpoint(url,fetchImpl)
  const bundle=exportBundle({root,cwd})
  const sent=bundle.partitions.reduce((n,p)=>n+(Array.isArray(p.data?.rows)?p.data.rows.length:0),0)
  const data=await request(url,token,{action:'sync-push',bundle,cwd},fetchImpl)
  guard(isObject(data)&&Number.isSafeInteger(data.accepted)&&data.accepted>=0,BAD)
  const conflicts=data.conflicts===undefined?[]:data.conflicts
  guard(Array.isArray(conflicts)&&conflicts.every(c=>isObject(c)&&typeof c.id==='string'),BAD)
  return {sent,accepted:data.accepted,conflicts}
}
