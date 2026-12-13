import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {Notice,guard,home,normal,withLock} from './disk.js'
import {cues} from './recall.js'

// 经验技能：把重复出现的做法固化成可复用条目，每条带来源记忆引用。
// 默认不启用：导入与 createSkills 都不碰磁盘，只有调用方显式调用才会读写 <root>/skills.json。
// 落盘原语与记忆分区一致（disk.withLock 进程锁 + 临时文件原子替换）。写操作共用知页的进程锁，
// 不能在已经持锁的回调里调用。
// 技能不自动进提示词：match 只按线索给出候选并说明为什么命中，用不用由调用方决定。

export const SKILL_STATES=['active','archived']
export const skillFile='skills.json'

const MAX_SKILLS=2000
const MAX_BYTES=4*1024*1024
const MAX_READ=MAX_BYTES*8
const MAX_TEXT=4000
const MAX_STEPS=12,MAX_CUES=12,MAX_SOURCES=20
const BAD='技能文件不符合知页格式，已停止处理。'
const BIG='技能文件过大，已停止处理。'
const CTRL=/[\u0000-\u001f\u007f]/

const isObject=v=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
const opt=o=>o&&typeof o==='object'?o:{}
const iso=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))
const strList=(v,max,len)=>Array.isArray(v)&&v.length<=max&&v.every(x=>typeof x==='string'&&x.trim()!==''&&x.length<=len)
// 英文按整词匹配，免得 port 命中 report；其余（中文、带点或连字符的词）按子串。
const has=(s,t)=>/^[a-z0-9]+$/.test(t)?new RegExp('(?:^|[^a-z0-9])'+t+'(?![a-z0-9])').test(s):s.includes(t)
const strong=t=>t.length>=3&&/^[a-z0-9._-]+$/.test(t)
const defined=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!==undefined))

function str(v,max,label){
  if(v===undefined||v===null)return ''
  guard(typeof v==='string',label+'需为文字。')
  const s=v.trim()
  guard(s.length<=max,label+'最长 '+max+' 字。')
  return s
}
function list(v,max,len,label){
  if(v===undefined||v===null)return []
  guard(Array.isArray(v)&&v.length<=max,label+'最多 '+max+' 项。')
  const out=[]
  for(const x of v){
    guard(typeof x==='string'&&x.trim()!==''&&x.trim().length<=len,label+'每项需为 1 至 '+len+' 字。')
    const s=x.trim()
    if(!out.includes(s))out.push(s)
  }
  return out
}
// 入参校验与文件校验共用同一组上限，两边不会各说各话。
function fields(src){
  const name=str(src.name,60,'技能名称')
  guard(name&&!CTRL.test(name),'技能名称需为 1 至 60 字，且不含控制字符。')
  const title=str(src.title,120,'技能标题')||name
  const when=str(src.when,300,'适用场景')
  const steps=list(src.steps,MAX_STEPS,300,'做法步骤')
  guard(steps.length,'做法步骤至少一条。')
  const cueList=list(src.cues,MAX_CUES,32,'触发线索')
  guard(cueList.every(c=>c.length>=2),'触发线索每项需为 2 至 32 字。')
  const sources=list(src.sources,MAX_SOURCES,64,'来源记忆')
  return {name,title,when,steps,cues:cueList,sources}
}
const okSkill=s=>isObject(s)&&typeof s.id==='string'&&s.id.length>0&&s.id.length<=64&&
  typeof s.name==='string'&&s.name.trim()!==''&&s.name.length<=60&&!CTRL.test(s.name)&&
  typeof s.title==='string'&&s.title.trim()!==''&&s.title.length<=120&&
  typeof s.when==='string'&&s.when.length<=300&&
  strList(s.steps,MAX_STEPS,300)&&s.steps.length>=1&&
  strList(s.cues,MAX_CUES,32)&&s.cues.every(c=>c.length>=2)&&strList(s.sources,MAX_SOURCES,64)&&
  SKILL_STATES.includes(s.state)&&
  Number.isSafeInteger(s.evidence)&&s.evidence>=1&&Number.isSafeInteger(s.uses)&&s.uses>=0&&
  (s.lastUsed===''||iso(s.lastUsed))&&typeof s.source==='string'&&s.source.length<=40&&
  iso(s.created)&&iso(s.updated)

// 严格校验：任何一项不符都抛 Notice，调用方拿不到半份数据，也不会覆盖原文件。
function validate(db){
  guard(isObject(db)&&db.version===1&&Array.isArray(db.skills)&&db.skills.length<=MAX_SKILLS,BAD)
  const ids=new Set(),names=new Set()
  for(const s of db.skills){
    guard(okSkill(s),BAD)
    const key=normal(s.name)
    guard(!ids.has(s.id)&&!names.has(key),BAD)
    ids.add(s.id);names.add(key)
  }
  return db
}
function read(dir){
  const path=resolve(dir,skillFile)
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
  const path=resolve(dir,skillFile),tmp=path+'.'+randomUUID()+'.tmp'
  const text=JSON.stringify(db)
  guard(Buffer.byteLength(text)<=MAX_READ,BIG)
  try{
    fs.writeFileSync(tmp,text,{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true})}
}

export function createSkills(root=home()){
  guard(typeof root==='string'&&root,'技能目录无效。')
  const dir=resolve(root)
  const all=()=>read(dir)?.skills||[]
  const limitOf=(limit,max)=>guard(Number.isSafeInteger(limit)&&limit>=1&&limit<=max,'返回条数需在 1 至 '+max+' 之间。')
  const find=(db,id)=>db?.skills.find(s=>s.id===id)

  // 同名再学一次是加固而不是重复：证据加一，来源取并集（超限时留最新的），
  // 这次给出的字段覆盖旧值，没给的保持不变。
  function learn(input,{source='AI 提议'}={}){
    guard(isObject(input),'技能内容格式不正确。')
    const who=str(source,40,'来源')||'AI 提议'
    return withLock(dir,()=>{
      const db=read(dir)||{version:1,skills:[]}
      const given=defined(input)
      const named=typeof given.name==='string'?normal(given.name):''
      const old=named?db.skills.find(s=>normal(s.name)===named):null
      const f=fields(old?{...old,...given}:input)
      const now=new Date().toISOString()
      let out
      if(old){
        guard(old.state==='active','同名技能已归档，请先恢复或换一个名称。')
        Object.assign(old,f,{sources:[...new Set([...old.sources,...f.sources])].slice(-MAX_SOURCES),evidence:old.evidence+1,source:who,updated:now})
        out=old
      }else{
        guard(db.skills.length<MAX_SKILLS,'技能条目已达上限，请先清理已归档的技能。')
        out={id:randomUUID(),...f,state:'active',evidence:1,uses:0,lastUsed:'',source:who,created:now,updated:now}
        db.skills.unshift(out)
      }
      write(dir,db)
      return out
    })
  }

  function list(options){
    const {state='active',limit=50}=opt(options)
    guard([...SKILL_STATES,'all'].includes(state),'技能状态需为 active、archived 或 all。')
    limitOf(limit,500)
    return all().filter(s=>state==='all'||s.state===state)
      .sort((a,b)=>b.updated.localeCompare(a.updated)).slice(0,limit)
  }

  // 先按 id 找，找不到再按名称找；只读，不创建目录。
  function get(id){
    if(typeof id!=='string'||!id)return null
    const skills=all()
    return skills.find(s=>s.id===id)||skills.find(s=>normal(s.name)===normal(id))||null
  }

  // 线索唤起：技能自己声明的线索出现在文本里就算命中；一条都没命中时，靠正文里的词——
  // 至少两个弱线索，或一个足够长的英文词——才算。命中了要说清楚命中了什么。
  function match(text,options){
    guard(typeof text==='string'&&text.length<=MAX_TEXT,'线索文本需为不超过 '+MAX_TEXT+' 字的文字。')
    const {limit=5}=opt(options)
    limitOf(limit,50)
    const body=normal(text)
    if(!body)return []
    const terms=cues(text,24)
    const found=[]
    for(const s of read(dir)?.skills||[]){
      if(s.state!=='active')continue
      const direct=[],keys=[]
      for(const c of s.cues){
        const t=normal(c)
        if(t&&has(body,t)&&!keys.includes(t)){direct.push(c);keys.push(t)}
      }
      const sbody=normal([s.name,s.title,s.when,...s.steps,...s.cues].join(' '))
      const fuzzy=terms.filter(t=>!keys.includes(t)&&has(sbody,t))
      if(!direct.length&&fuzzy.length<2&&!fuzzy.some(strong))continue
      found.push({...s,score:2*direct.length+fuzzy.length,why:'线索：'+[...direct,...fuzzy].slice(0,4).join('、')})
    }
    return found.sort((a,b)=>b.score-a.score||b.uses-a.uses||b.updated.localeCompare(a.updated)).slice(0,limit)
  }

  // 采用一次只记使用次数与时间，不改内容，也不改 updated。
  function use(id){
    return withLock(dir,()=>{
      const db=read(dir)
      const s=find(db,id)
      guard(s,'没有这个技能。')
      guard(s.state==='active','这条技能已归档。')
      s.uses++
      s.lastUsed=new Date().toISOString()
      write(dir,db)
      return s
    })
  }

  function edit(id,patch){
    guard(isObject(patch),'技能内容格式不正确。')
    return withLock(dir,()=>{
      const db=read(dir)
      const s=find(db,id)
      guard(s,'没有这个技能。')
      const f=fields({...s,...defined(patch)})
      guard(!db.skills.some(x=>x!==s&&normal(x.name)===normal(f.name)),'已有同名技能。')
      Object.assign(s,f,{updated:new Date().toISOString()})
      write(dir,db)
      return s
    })
  }

  function setState(id,state){
    return withLock(dir,()=>{
      const db=read(dir)
      const s=find(db,id)
      guard(s,'没有这个技能。')
      if(state==='archived')guard(s.state!=='archived','这条技能已归档。')
      else guard(s.state==='archived','这条技能未归档。')
      s.state=state
      s.updated=new Date().toISOString()
      write(dir,db)
      return s
    })
  }
  const archive=id=>setState(id,'archived')
  const restore=id=>setState(id,'active')

  // 只删已归档的：归档是软删除，删除是调用方明确要求的最后一步。
  function remove(id){
    return withLock(dir,()=>{
      const db=read(dir)
      const s=find(db,id)
      guard(s,'没有这个技能。')
      guard(s.state==='archived','请先归档再删除。')
      db.skills.splice(db.skills.indexOf(s),1)
      write(dir,db)
      return s
    })
  }

  function stats(){
    const skills=all()
    return {
      total:skills.length,
      active:skills.filter(s=>s.state==='active').length,
      archived:skills.filter(s=>s.state==='archived').length,
      uses:skills.reduce((n,s)=>n+s.uses,0)
    }
  }

  return {learn,list,get,match,use,edit,archive,restore,remove,stats}
}

// 来源记忆引用解析成记忆摘要：引用的记忆可能已归档、已过期或根本不存在，调用方据此提示。
// 纯函数，不碰磁盘；rows 传 store 的记忆行即可。
export function resolveSources(skill,rows){
  guard(isObject(skill)&&Array.isArray(skill.sources),'技能格式不正确。')
  guard(Array.isArray(rows),'记忆列表格式不正确。')
  const byId=new Map()
  for(const r of rows)if(isObject(r)&&typeof r.id==='string'&&!byId.has(r.id))byId.set(r.id,r)
  return skill.sources.map(id=>{
    const r=byId.get(id)
    if(!r)return {id,found:false,state:'',verify:'',expired:false,text:''}
    return {id,found:true,state:typeof r.state==='string'?r.state:'',verify:typeof r.verified==='string'?r.verified:'unverified',
      expired:r.expired===true,text:typeof r.text==='string'?r.text.slice(0,200):''}
  })
}

// 一条技能渲染成可注入的提示块。纯函数；要不要注入、注入到哪里由调用方决定。
export function brief(skill){
  guard(isObject(skill)&&typeof skill.title==='string'&&Array.isArray(skill.steps)&&skill.steps.every(s=>typeof s==='string'),'技能格式不正确。')
  const out=['【知页 · 经验技能：可复用的做法】','标题：'+skill.title]
  if(typeof skill.when==='string'&&skill.when)out.push('适用：'+skill.when)
  out.push('做法：',...skill.steps.map((s,i)=>(i+1)+'. '+s))
  if(Array.isArray(skill.sources)&&skill.sources.length)out.push('来源记忆：'+skill.sources.join('、')+'（需要细节用 zhiye read 取全文）')
  return out.join('\n')
}
