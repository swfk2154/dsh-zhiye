import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {isAbsolute,resolve} from 'node:path'
import {Notice,guard,home,hash,normal,withLock} from './disk.js'
import {search as rankSearch} from './rank.js'
import {cues,has} from './lexicon.js'

// 对话日志：跨会话的原始记忆。它和记忆分区是两种文件，日志的读写自行实现，
// 不走 disk.readDB/commit（那里的分区名校验不认 .journal.json），但落盘原语一致：
// 原子替换写入，进程锁用 disk.withLock。

const ROLES=['user','assistant']
const CUT='…（已截断）'
const MAX_TEXT=4000        // 单条消息正文上限，超出截断并加后缀
const MAX_SUMMARY=1200     // 外部（AI）摘要上限
const MAX_AUTO=600         // 抽取式摘要上限
const MAX_BYTES=8*1024*1024 // 单文件容量硬上限
const READ_BYTES=MAX_BYTES*8 // 读取保险丝：超过即拒绝，避免把异常文件整个读进内存
const FILE_SESSIONS=100000 // 结构上限：8 MB 内不可能超过，只为挡住异常文件
const FILE_TURNS=200000
const MAX_RECALL_SCAN=2400 // 往日对话召回只扫最近这些消息
const RESERVED=new Set(['__proto__','constructor','prototype'])
const BAD='日志文件不符合知页格式，已停止处理。'
const BIG='日志文件过大，已停止处理。'

export const journalName=cwd=>hash(cwd)+'.journal.json'
const isJournal=f=>/^[a-f0-9]{64}\.journal\.json$/.test(f)
const iso=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=128&&!RESERVED.has(id)
const clone=v=>typeof structuredClone==='function'?structuredClone(v):JSON.parse(JSON.stringify(v))
const opt=o=>o&&typeof o==='object'?o:{}
// 截断时不让切口落在代理对中间，否则会写出一个孤立代理。
const head=s=>{const part=s.slice(0,MAX_TEXT);return /[\uD800-\uDBFF]$/.test(part)?part.slice(0,-1):part}
const clip=(s,n)=>{
  if(s.length<=n)return s
  if(n<=0)return ''
  const part=s.slice(0,n-1)
  return (/[\uD800-\uDBFF]$/.test(part)?part.slice(0,-1):part)+'…'
}

// 严格校验：任何一项不符都抛 Notice，调用方拿不到半份数据，也不会覆盖原文件。
function validate(db,cwd){
  const sessions=db?.sessions
  guard(db&&typeof db==='object'&&!Array.isArray(db)&&db.version===1&&db.cwd===cwd&&
    !!sessions&&typeof sessions==='object'&&!Array.isArray(sessions)&&
    Object.getPrototypeOf(sessions)===Object.prototype,BAD)
  guard(Object.keys(sessions).length<=FILE_SESSIONS,BAD)
  for(const id of Object.keys(sessions)){
    const s=sessions[id]
    guard(validId(id)&&!!s&&typeof s==='object'&&!Array.isArray(s)&&s.id===id&&
      iso(s.started)&&iso(s.updated)&&Number.isSafeInteger(s.turn)&&s.turn>=0&&
      Array.isArray(s.turns)&&s.turns.length<=FILE_TURNS&&
      typeof s.summary==='string'&&s.summary.length<=MAX_SUMMARY&&
      (s.summary===''?s.summarizedAt==='':iso(s.summarizedAt)),BAD)
    for(const t of s.turns){
      guard(!!t&&typeof t==='object'&&!Array.isArray(t)&&iso(t.t)&&ROLES.includes(t.role)&&
        typeof t.text==='string'&&t.text.trim()!==''&&t.text.length<=MAX_TEXT+CUT.length&&
        Number.isSafeInteger(t.turn)&&t.turn>=0,BAD)
    }
  }
  return db
}

function raw(dir,name){
  const path=resolve(dir,name)
  const st=fs.statSync(path,{throwIfNoEntry:false})
  if(!st)return null
  guard(st.isFile(),BAD)
  guard(st.size<=READ_BYTES,BIG)
  return fs.readFileSync(path,'utf8')
}
function parse(text,cwd){
  let db
  try{db=JSON.parse(text)}catch{throw new Notice(BAD)}
  return validate(db,cwd)
}
const load=(dir,name,cwd)=>{const text=raw(dir,name);return text===null?null:parse(text,cwd)}

function save(dir,name,text){
  guard(isJournal(name),'未知日志分区。')
  const path=resolve(dir,name),tmp=path+'.'+randomUUID()+'.tmp'
  try{
    fs.writeFileSync(tmp,text,{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true})}
}

// 会话按最后活跃时间从旧到新；同刻再按开始时间、标识，保证删除顺序稳定。
const byAge=db=>Object.keys(db.sessions).sort((a,b)=>
  Date.parse(db.sessions[a].updated)-Date.parse(db.sessions[b].updated)||
  Date.parse(db.sessions[a].started)-Date.parse(db.sessions[b].started)||
  (a<b?-1:a>b?1:0))

// 容量硬上限：只丢最旧的消息（会话里一条消息都不剩时丢最旧的会话），直到整份文件回到上限以内。
function trim(db){
  const out={removedSessions:0,removedTurns:0}
  for(let i=0;i<64;i++){
    const size=Buffer.byteLength(JSON.stringify(db))
    if(size<=MAX_BYTES)break
    const all=[]
    for(const s of Object.values(db.sessions))for(const t of s.turns)all.push(t)
    // 按超出的比例一次多丢一点（留 5% 余量），免得逐条删除时反复序列化整份文件。
    const over=(size-MAX_BYTES)/size*1.05
    if(!all.length){
      const ids=byAge(db)
      if(!ids.length)break
      for(const id of ids.slice(0,Math.min(ids.length,Math.max(1,Math.ceil(ids.length*over))))){delete db.sessions[id];out.removedSessions++}
      continue
    }
    all.sort((a,b)=>Date.parse(a.t)-Date.parse(b.t))
    const cut=new Set(all.slice(0,Math.min(all.length,Math.max(1,Math.ceil(all.length*over)))))
    for(const s of Object.values(db.sessions))s.turns=s.turns.filter(t=>!cut.has(t))
    out.removedTurns+=cut.size
  }
  return out
}
function pack(db){
  let text=JSON.stringify(db)
  if(Buffer.byteLength(text)>MAX_BYTES){trim(db);text=JSON.stringify(db)}
  return text
}

// 抽取式摘要：首条、最长的两条、末条用户消息，去重后按 600 字预算分配，短的不截、长的让出余量。
function extract(turns){
  const users=turns.filter(t=>t.role==='user')
  if(!users.length)return ''
  const longest=[...users].sort((a,b)=>b.text.length-a.text.length).slice(0,2)
  const seen=new Set(),parts=[]
  for(const t of [users[0],...longest,users[users.length-1]]){
    const text=t.text.replace(/\s+/g,' ').trim()
    const key=normal(text)
    if(!key||seen.has(key))continue
    seen.add(key)
    parts.push(text)
  }
  if(!parts.length)return ''
  const limits=parts.map(()=>0)
  const order=[...parts.keys()].sort((a,b)=>parts[a].length-parts[b].length||a-b)
  let left=MAX_AUTO-(parts.length-1),remain=parts.length
  for(const i of order){
    limits[i]=Math.min(parts[i].length,Math.floor(left/remain))
    left-=limits[i]
    remain--
  }
  return parts.map((p,i)=>clip(p,limits[i])).join('；')
}

export function createJournal(root=home()){
  guard(typeof root==='string'&&root,'日志目录无效。')
  const dir=resolve(root)
  const file=cwd=>{
    guard(typeof cwd==='string'&&isAbsolute(cwd),'日志需要绝对路径的项目目录。')
    return journalName(cwd)
  }
  const sessionOf=(db,sessionId)=>{
    guard(validId(sessionId),'会话标识无效。')
    return db?.sessions[sessionId]
  }
  const limitOf=limit=>guard(Number.isSafeInteger(limit)&&limit>=1&&limit<=500,'返回条数需在 1 至 500 之间。')

  function append(cwd,sessionId,message){
    const name=file(cwd)
    const {role,text,turn}=opt(message)
    guard(ROLES.includes(role),'日志只记录用户与助手的消息。')
    guard(typeof text==='string'&&text.trim()!=='','日志内容不能为空。')
    return withLock(dir,()=>{
      const db=load(dir,name,cwd)||{version:1,cwd,sessions:{}}
      const now=new Date().toISOString()
      const s=sessionOf(db,sessionId)||(db.sessions[sessionId]={id:sessionId,started:now,updated:now,turn:0,turns:[],summary:'',summarizedAt:''})
      // 轮次可省略：沿用本会话当前轮次，助手回复与用户提问常常同属一轮。
      const n=turn===undefined?s.turn:turn
      guard(Number.isSafeInteger(n)&&n>=0,'日志轮次需为非负整数。')
      const body=text.trim()
      const entry={t:now,role,text:body.length>MAX_TEXT?head(body)+CUT:body,turn:n}
      s.turns.push(entry)
      s.updated=now
      s.turn=Math.max(s.turn,n)
      save(dir,name,pack(db))
      return {...entry}
    })
  }

  function session(cwd,sessionId){
    const s=sessionOf(load(dir,file(cwd),cwd),sessionId)
    return s?clone(s):null
  }

  function sessions(cwd,options){
    const {limit=20}=opt(options)
    limitOf(limit)
    const db=load(dir,file(cwd),cwd)
    if(!db)return []
    return Object.values(db.sessions)
      .map(s=>({id:s.id,started:s.started,updated:s.updated,turnCount:s.turns.length,hasSummary:s.summary!==''}))
      .sort((a,b)=>Date.parse(b.updated)-Date.parse(a.updated)||(a.id<b.id?-1:a.id>b.id?1:0))
      .slice(0,limit)
  }

  function search(cwd,query,options){
    const {limit=10}=opt(options)
    limitOf(limit)
    const db=load(dir,file(cwd),cwd)
    if(!db||!normal(typeof query==='string'?query:''))return []
    const rows=[]
    for(const s of Object.values(db.sessions))for(const t of s.turns)rows.push({...t,updated:t.t,sessionId:s.id})
    // 复用 rank.js 的词法检索：中文按相邻字、英文按整词，命中才返回。
    return rankSearch(rows,query).slice(0,limit).map(({sessionId,t,role,text,turn})=>({sessionId,t,role,text,turn}))
  }

  function summarize(cwd,sessionId,summary){
    const name=file(cwd)
    const text=typeof summary==='string'?summary.trim():''
    guard(text!==''&&text.length<=MAX_SUMMARY,'摘要需为 1 至 1200 字。')
    return withLock(dir,()=>{
      const db=load(dir,name,cwd)
      const s=sessionOf(db,sessionId)
      guard(s,'没有这个会话的日志。')
      s.summary=text
      s.summarizedAt=new Date().toISOString()
      save(dir,name,pack(db))
      return text
    })
  }

  function autosummarize(cwd,sessionId){
    const name=file(cwd)
    return withLock(dir,()=>{
      const db=load(dir,name,cwd)
      const s=sessionOf(db,sessionId)
      guard(s,'没有这个会话的日志。')
      if(s.summary)return s.summary
      const text=extract(s.turns)
      if(!text)return ''
      s.summary=text
      s.summarizedAt=new Date().toISOString()
      save(dir,name,pack(db))
      return text
    })
  }

  function prune(cwd,options){
    const {maxSessions=30,maxTurns=400}=opt(options)
    guard(Number.isSafeInteger(maxSessions)&&maxSessions>=1&&maxSessions<=1000,'会话上限需在 1 至 1000 之间。')
    guard(Number.isSafeInteger(maxTurns)&&maxTurns>=1&&maxTurns<=FILE_TURNS,'消息上限需为正整数。')
    const name=file(cwd)
    return withLock(dir,()=>{
      const db=load(dir,name,cwd)
      const out={removedSessions:0,removedTurns:0}
      if(!db)return out
      for(const s of Object.values(db.sessions)){
        if(s.turns.length>maxTurns){
          const drop=s.turns.length-maxTurns
          s.turns=s.turns.slice(drop)
          out.removedTurns+=drop
        }
      }
      const ids=byAge(db)
      for(const id of ids.slice(0,Math.max(0,ids.length-maxSessions))){
        out.removedTurns+=db.sessions[id].turns.length
        delete db.sessions[id]
        out.removedSessions++
      }
      // 显式放宽上限时，8 MB 硬上限仍然生效。
      const fitted=trim(db)
      out.removedSessions+=fitted.removedSessions
      out.removedTurns+=fitted.removedTurns
      if(out.removedSessions||out.removedTurns)save(dir,name,JSON.stringify(db))
      return out
    })
  }

  // 往日对话召回：按线索找以前的聊天片段，只在自动召回时用。
  // 只扫最近 MAX_RECALL_SCAN 条消息，免得大日志每轮拖慢提示词组装；
  // 排除当前会话，避免把本轮内容当成历史；至少两个线索或一个够硬的词才算命中。
  function recall(cwd,query,options){
    const {excludeSession='',limit=4}=opt(options)
    limitOf(limit)
    const db=load(dir,file(cwd),cwd)
    if(!db)return []
    const terms=[...new Set(cues(typeof query==='string'?query:'',16))]
    if(!terms.length)return []
    const strong=t=>/^[a-z0-9][a-z0-9._-]{2,}$/.test(t)||t.length>=4
    const recent=[]
    for(const s of Object.values(db.sessions)){
      if(excludeSession&&s.id===excludeSession)continue
      for(const t of s.turns)recent.push({sessionId:s.id,...t})
    }
    recent.sort((a,b)=>Date.parse(b.t)-Date.parse(a.t))
    const found=[]
    for(const t of recent.slice(0,MAX_RECALL_SCAN)){
      const body=normal(t.text)
      const hit=terms.filter(x=>has(body,x))
      if(!hit.length)continue
      if(hit.length<2&&!hit.some(strong))continue
      found.push({sessionId:t.sessionId,t:t.t,role:t.role,text:t.text.slice(0,600),turn:t.turn,
        score:hit.length+(hit.some(strong)?0.5:0),cues:hit})
    }
    return found.sort((a,b)=>b.score-a.score||Date.parse(b.t)-Date.parse(a.t)).slice(0,limit)
  }

  function stats(cwd){
    const text=raw(dir,file(cwd))
    const out={sessions:0,turns:0,bytes:0,oldest:'',newest:''}
    if(text===null)return out
    const db=parse(text,cwd)
    out.bytes=Buffer.byteLength(text)
    let low=Infinity,high=-Infinity
    for(const s of Object.values(db.sessions)){
      out.sessions++
      for(const t of s.turns){
        out.turns++
        const ms=Date.parse(t.t)
        if(ms<low){low=ms;out.oldest=t.t}
        if(ms>high){high=ms;out.newest=t.t}
      }
    }
    return out
  }

  function clear(cwd){
    const name=file(cwd)
    return withLock(dir,()=>{
      const db=load(dir,name,cwd)
      const out={removedSessions:0,removedTurns:0}
      if(!db)return out
      for(const s of Object.values(db.sessions)){out.removedSessions++;out.removedTurns+=s.turns.length}
      fs.rmSync(resolve(dir,name),{force:true})
      return out
    })
  }

  return {append,session,sessions,search,recall,summarize,autosummarize,prune,stats,clear}
}
