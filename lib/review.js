import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {Notice,guard,home,withLock} from './disk.js'

// 自审与反思：每个会话按固定轮数触发一次自审（due 会粘住，直到模型调用
// `zhiye review complete` 才清零，漏掉的回合不会悄悄消失）。同时记下自动捕获的
// 工具失败与用户纠正，下一次组提示时作为复盘线索交给模型，由模型查教训并沉淀。
// 这里不额外调用模型——节奏由插件提供，审查由当前会话的模型在收尾时完成。
export const reviewFile='review.json'
export const REVIEW_INTERVAL=6
export const MAX_PENDING=5

const MAX_SESSIONS=200
const MAX_REFLECTIONS=200
const MAX_BYTES=2*1024*1024
const MAX_READ=MAX_BYTES*8
const BAD='自审文件不符合知页格式，已停止处理。'
const BIG='自审文件过大，已停止处理。'
const RESERVED=new Set(['__proto__','constructor','prototype'])

const isObject=v=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
const opt=o=>o&&typeof o==='object'?o:{}
const iso=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))
const validId=s=>typeof s==='string'&&s.length>0&&s.length<=128&&!RESERVED.has(s)
const clip=(s,n)=>{s=String(s??'').replace(/\s+/g,' ').trim();return s.length>n?s.slice(0,n):s}

function textOf(data){
  if(!data)return ''
  if(Array.isArray(data.content))return data.content.filter(x=>x?.type==='text').map(x=>x.text||'').join('\n').trim()
  return typeof data.text==='string'?data.text.trim():''
}

// 用户明确在纠错，而不是在提问。只用来提示模型复盘，不直接当结论写进记忆。
const CORRECT=/(?:你(?:说|写|做|搞|理解|弄|算)?错|不对|错了|搞错|弄错|理解错|应该是|纠正|重新(?:说|写|做|核|查|来)|漏了|写错|说错|改错|有误|不是[^，。？!！]{1,24}是)/
export function isCorrection(text){
  const s=typeof text==='string'?text.trim():''
  if(!s||s.length>240||/[?？]$/.test(s)||/^【知页\s*·/.test(s))return false
  return CORRECT.test(s)
}

const okPending=e=>isObject(e)&&iso(e.t)&&typeof e.tool==='string'&&e.tool.length<=64&&typeof e.text==='string'&&e.text.length<=300
const okFix=e=>isObject(e)&&iso(e.t)&&typeof e.text==='string'&&e.text.length<=300
const okSession=s=>isObject(s)&&Number.isSafeInteger(s.turns)&&s.turns>=0&&Number.isSafeInteger(s.sinceReview)&&s.sinceReview>=0&&
  (s.lastReview===''||iso(s.lastReview))&&iso(s.updated)&&
  Array.isArray(s.pendingErrors)&&s.pendingErrors.length<=MAX_PENDING&&s.pendingErrors.every(okPending)&&
  Array.isArray(s.corrections)&&s.corrections.length<=MAX_PENDING&&s.corrections.every(okFix)
const okReflection=r=>isObject(r)&&typeof r.id==='string'&&r.id.length>0&&r.id.length<=64&&iso(r.t)&&validId(r.session)&&
  typeof r.topic==='string'&&r.topic.length<=120&&typeof r.summary==='string'&&r.summary.trim()!==''&&r.summary.length<=1200&&
  typeof r.improvement==='string'&&r.improvement.length<=600&&Number.isSafeInteger(r.confidence)&&r.confidence>=1&&r.confidence<=5

function validate(db){
  guard(isObject(db)&&db.version===1&&isObject(db.sessions)&&Array.isArray(db.reflections)&&db.reflections.length<=MAX_REFLECTIONS,BAD)
  const keys=Object.keys(db.sessions)
  guard(keys.length<=MAX_SESSIONS&&keys.every(validId),BAD)
  for(const k of keys)guard(okSession(db.sessions[k]),BAD)
  guard(db.reflections.every(okReflection),BAD)
  return db
}

function read(dir){
  const path=resolve(dir,reviewFile)
  const st=fs.statSync(path,{throwIfNoEntry:false})
  if(!st)return null
  guard(st.isFile(),BAD)
  guard(st.size<=MAX_READ,BIG)
  let db
  try{db=JSON.parse(fs.readFileSync(path,'utf8'))}catch{throw new Notice(BAD)}
  return validate(db)
}

function write(dir,db){
  validate(db)
  const path=resolve(dir,reviewFile),tmp=path+'.'+randomUUID()+'.tmp'
  const text=JSON.stringify(db)
  guard(Buffer.byteLength(text)<=MAX_READ,BIG)
  try{
    fs.writeFileSync(tmp,text,{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true})}
}

const blank=now=>({turns:0,sinceReview:0,lastReview:'',pendingErrors:[],corrections:[],updated:now})

export function createReview(root=home(),{interval=REVIEW_INTERVAL}={}){
  guard(typeof root==='string'&&root,'自审目录无效。')
  guard(Number.isSafeInteger(interval)&&interval>=1&&interval<=50,'自审间隔需为 1 至 50 的整数。')
  const dir=resolve(root)

  // 只读调用不拿锁：写入是原子替换，读到的要么是旧整份、要么是新整份。
  function status(sessionId){
    const db=validId(sessionId)?read(dir):null
    const s=db?.sessions?.[sessionId]
    if(!s)return {due:false,sinceReview:0,turns:0,interval,lastReview:'',pendingErrors:[],corrections:[]}
    return {due:s.sinceReview>=interval,sinceReview:s.sinceReview,turns:s.turns,interval,
      lastReview:s.lastReview,pendingErrors:s.pendingErrors,corrections:s.corrections}
  }

  function edit(sessionId,fn){
    guard(validId(sessionId),'会话标识无效。')
    return withLock(dir,()=>{
      const db=read(dir)||{version:1,sessions:{},reflections:[]}
      const now=new Date().toISOString()
      const s=db.sessions[sessionId]||(db.sessions[sessionId]=blank(now))
      const out=fn(s,now)
      if(Object.keys(db.sessions).length>MAX_SESSIONS){
        const old=Object.entries(db.sessions).sort((a,b)=>String(a[1].updated).localeCompare(String(b[1].updated)))
        for(const [k] of old.slice(0,old.length-MAX_SESSIONS))if(k!==sessionId)delete db.sessions[k]
      }
      write(dir,db)
      return out
    })
  }

  function countTurn(sessionId){
    return edit(sessionId,(s,now)=>{s.turns++;s.sinceReview++;s.updated=now;return s.sinceReview})
  }

  function noteError(sessionId,info={}){
    const tool=clip(info.tool,64),text=clip(info.text,300)
    if(!text&&!tool)return 0
    return edit(sessionId,(s,now)=>{
      if(!s.pendingErrors.some(e=>e.text===text&&e.tool===tool)){
        s.pendingErrors.push({t:now,tool,text:text||'工具执行失败'})
        if(s.pendingErrors.length>MAX_PENDING)s.pendingErrors=s.pendingErrors.slice(-MAX_PENDING)
      }
      s.updated=now
      return s.pendingErrors.length
    })
  }

  function noteCorrection(sessionId,text){
    const body=clip(text,300)
    if(!body)return 0
    return edit(sessionId,(s,now)=>{
      if(!s.corrections.some(c=>c.text===body)){
        s.corrections.push({t:now,text:body})
        if(s.corrections.length>MAX_PENDING)s.corrections=s.corrections.slice(-MAX_PENDING)
      }
      s.updated=now
      return s.corrections.length
    })
  }

  function complete(sessionId,{topic='',summary='',improvement='',confidence=3}={}){
    guard(validId(sessionId),'会话标识无效。')
    guard(typeof summary==='string'&&summary.trim()&&summary.trim().length<=1200,'反思摘要需为 1 至 1200 字。')
    guard(typeof topic==='string'&&topic.length<=120,'反思主题最长 120 字。')
    guard(typeof improvement==='string'&&improvement.length<=600,'改进点最长 600 字。')
    guard(Number.isSafeInteger(confidence)&&confidence>=1&&confidence<=5,'置信度需为 1 至 5 的整数。')
    return withLock(dir,()=>{
      const db=read(dir)||{version:1,sessions:{},reflections:[]}
      const now=new Date().toISOString()
      const s=db.sessions[sessionId]||(db.sessions[sessionId]=blank(now))
      const r={id:randomUUID(),t:now,session:sessionId,topic:topic.trim(),summary:summary.trim(),improvement:improvement.trim(),confidence}
      db.reflections.unshift(r)
      if(db.reflections.length>MAX_REFLECTIONS)db.reflections=db.reflections.slice(0,MAX_REFLECTIONS)
      s.sinceReview=0;s.lastReview=now;s.pendingErrors=[];s.corrections=[];s.updated=now
      if(Object.keys(db.sessions).length>MAX_SESSIONS){
        const old=Object.entries(db.sessions).sort((a,b)=>String(a[1].updated).localeCompare(String(b[1].updated)))
        for(const [k] of old.slice(0,old.length-MAX_SESSIONS))if(k!==sessionId)delete db.sessions[k]
      }
      write(dir,db)
      return r
    })
  }

  function reflections(options){
    const {limit=10}=opt(options)
    guard(Number.isSafeInteger(limit)&&limit>=1&&limit<=200,'返回条数需在 1 至 200 之间。')
    const list=read(dir)?.reflections||[]
    return [...list].sort((a,b)=>b.t.localeCompare(a.t)).slice(0,limit)
  }

  function clear(sessionId){
    guard(validId(sessionId),'会话标识无效。')
    return withLock(dir,()=>{
      const db=read(dir)
      if(!db||!db.sessions[sessionId])return false
      delete db.sessions[sessionId]
      write(dir,db)
      return true
    })
  }

  function stats(){
    const db=read(dir)
    if(!db)return {sessions:0,due:0,reflections:0,pendingErrors:0}
    const list=Object.values(db.sessions)
    return {sessions:list.length,due:list.filter(s=>s.sinceReview>=interval).length,
      reflections:db.reflections.length,pendingErrors:list.reduce((n,s)=>n+s.pendingErrors.length,0)}
  }

  return {status,countTurn,noteError,noteCorrection,complete,reflections,clear,stats,interval}
}

// 监听会话事件：计数、捕获工具失败与用户纠正。只观察，不打断回合；
// 任何异常都在插件内部吸收，绝不污染会话结果。
export function attachReview(ctx,{review, warn}={}){
  if(typeof ctx?.on!=='function'||!review)return
  const calls=new Map()
  ctx.on('session/event',(session,event)=>{
    try{
      if(!session?.header||session.header.origin==='subagent'||session.header.delegationDepth>0)return
      const data=event?.data
      if(event.type==='user/message'){
        if(data?.source?.kind!=='user')return
        const text=textOf(data)
        if(!text)return
        review.countTurn(session.id)
        if(isCorrection(text))review.noteCorrection(session.id,text)
        return
      }
      if(event.type==='tool/call'){
        if(typeof data?.callId==='string')calls.set(data.callId,typeof data.name==='string'?data.name:'')
        return
      }
      if(event.type==='tool/result'){
        const id=data?.message?.source?.callId||data?.callId
        const name=typeof id==='string'?calls.get(id)||'':data?.tool||''
        if(typeof id==='string')calls.delete(id)
        if(data?.message?.isError===true){
          const text=textOf(data.message)||String(data?.error?.name||'')||'工具执行失败'
          review.noteError(session.id,{tool:name,text})
        }
      }
    }catch(e){warn?.('知页未能记录自审线索：'+(e?.message||e))}
  },{global:true})
}
