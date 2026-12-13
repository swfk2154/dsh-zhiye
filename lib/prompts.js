import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {Notice,guard,home,normal,withLock} from './disk.js'

// 提示词模板：可编辑、可版本化，只保留最近几个版本。模板只是文本资产，
// 要不要注入、注入到哪里由调用方决定，本模块不关心注入时点。
// 默认不启用：导入与 createPrompts 都不碰磁盘，只有调用方显式调用才会读写 <root>/prompts.json。
// 落盘原语与记忆分区一致（disk.withLock 进程锁 + 临时文件原子替换）。写操作共用知页的进程锁，
// 不能在已经持锁的回调里调用。

export const MAX_HISTORY=10
export const promptsFile='prompts.json'

const MAX_TEMPLATES=500
const MAX_BYTES=4*1024*1024
const MAX_READ=MAX_BYTES*8
const MAX_CONTENT=8000
const MAX_TAGS=12
const MAX_VAR=2000
const MAX_RENDER=20000
const BAD='提示词文件不符合知页格式，已停止处理。'
const BIG='提示词文件过大，已停止处理。'
const CTRL=/[\u0000-\u001f\u007f]/
const SLOT=/\{\{\s*([\p{Letter}\p{Number}_.-]{1,40})\s*\}\}/gu

const isObject=v=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
const opt=o=>o&&typeof o==='object'?o:{}
const iso=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))
const strList=(v,max,len)=>Array.isArray(v)&&v.length<=max&&v.every(x=>typeof x==='string'&&x.trim()!==''&&x.length<=len)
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
// 入参校验与文件校验共用同一组上限。
function fields(src){
  const name=str(src.name,60,'模板名称')
  guard(name&&!CTRL.test(name),'模板名称需为 1 至 60 字，且不含控制字符。')
  const title=str(src.title,120,'模板标题')||name
  const description=str(src.description,300,'模板简介')
  const content=str(src.content,MAX_CONTENT,'模板内容')
  guard(content,'模板内容不能为空。')
  const tags=list(src.tags,MAX_TAGS,32,'标签')
  return {name,title,description,content,tags}
}
// 当前版本与历史版本是同一种快照，校验规则也就同一套。
const okSnap=s=>isObject(s)&&Number.isSafeInteger(s.version)&&s.version>0&&
  typeof s.title==='string'&&s.title.trim()!==''&&s.title.length<=120&&
  typeof s.description==='string'&&s.description.length<=300&&
  typeof s.content==='string'&&s.content.trim()!==''&&s.content.length<=MAX_CONTENT&&
  strList(s.tags,MAX_TAGS,32)&&typeof s.source==='string'&&s.source.length<=40
const okTemplate=t=>isObject(t)&&typeof t.id==='string'&&t.id.length>0&&t.id.length<=64&&
  typeof t.name==='string'&&t.name.trim()!==''&&t.name.length<=60&&!CTRL.test(t.name)&&
  okSnap(t)&&typeof t.enabled==='boolean'&&iso(t.created)&&iso(t.updated)&&
  Array.isArray(t.history)&&t.history.length<=MAX_HISTORY&&t.history.every(h=>okSnap(h)&&iso(h.savedAt))

// 严格校验：任何一项不符都抛 Notice，调用方拿不到半份数据，也不会覆盖原文件。
// 历史版本号必须从新到旧严格递减且小于当前版本号，模板的版本号因此不会读错。
function validate(db){
  guard(isObject(db)&&db.version===1&&Array.isArray(db.templates)&&db.templates.length<=MAX_TEMPLATES,BAD)
  const ids=new Set(),names=new Set()
  for(const t of db.templates){
    guard(okTemplate(t),BAD)
    const key=normal(t.name)
    guard(!ids.has(t.id)&&!names.has(key),BAD)
    ids.add(t.id);names.add(key)
    let last=t.version
    for(const h of t.history){
      guard(h.version<last,BAD)
      last=h.version
    }
  }
  return db
}
function read(dir){
  const path=resolve(dir,promptsFile)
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
  const path=resolve(dir,promptsFile),tmp=path+'.'+randomUUID()+'.tmp'
  const text=JSON.stringify(db)
  guard(Buffer.byteLength(text)<=MAX_READ,BIG)
  try{
    fs.writeFileSync(tmp,text,{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true})}
}

// 把一次编辑落到模板上：内容有变才算新版本，旧版本压入历史，只留最近 MAX_HISTORY 个。
// 名称是键不是内容：只改名不升版，历史快照里也不带名称。
function apply(db,t,input,who){
  const f=fields({...t,...defined(input)})
  guard(!db.templates.some(x=>x!==t&&normal(x.name)===normal(f.name)),'已有同名模板。')
  const changed=f.title!==t.title||f.description!==t.description||f.content!==t.content||JSON.stringify(f.tags)!==JSON.stringify(t.tags)
  if(changed){
    const now=new Date().toISOString()
    t.history=[{version:t.version,title:t.title,description:t.description,content:t.content,tags:[...t.tags],savedAt:t.updated,source:t.source},...t.history].slice(0,MAX_HISTORY)
    Object.assign(t,f,{version:t.version+1,updated:now,source:who})
  }else if(f.name!==t.name)t.name=f.name
  return t
}

// 占位符替换：只认 {{名字}}，只替换调用方自己给出的变量，未知占位符原样保留。不做任何求值。
export function fill(content,vars={}){
  guard(typeof content==='string','模板内容需为文字。')
  guard(isObject(vars),'模板变量需为对象。')
  const out=content.replace(SLOT,(all,key)=>{
    // 没给或给的是 undefined 都算没给：可选变量的占位符原样留下。
    if(!Object.hasOwn(vars,key)||vars[key]===undefined)return all
    const v=vars[key]
    guard(typeof v==='string'||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)),'模板变量「'+key+'」需为文字、数字或布尔值。')
    guard(String(v).length<=MAX_VAR,'模板变量「'+key+'」最长 '+MAX_VAR+' 字。')
    return String(v)
  })
  guard(out.length<=MAX_RENDER,'渲染结果过长，请缩短模板或变量。')
  return out
}

export function createPrompts(root=home()){
  guard(typeof root==='string'&&root,'提示词目录无效。')
  const dir=resolve(root)
  const all=()=>read(dir)?.templates||[]
  const limitOf=(limit,max)=>guard(Number.isSafeInteger(limit)&&limit>=1&&limit<=max,'返回条数需在 1 至 '+max+' 之间。')
  // 先按 id 找，找不到再按名称找。
  const lookup=(db,idOrName)=>{
    if(typeof idOrName!=='string'||!idOrName)return null
    return db?.templates.find(t=>t.id===idOrName)||db?.templates.find(t=>normal(t.name)===normal(idOrName))||null
  }
  const snapshot=t=>({version:t.version,title:t.title,description:t.description,content:t.content,tags:[...t.tags],savedAt:t.updated,source:t.source})

  // 按名称保存：没有就新建为第 1 版，已有则内容有变才升版；内容没变不产生新版本。
  function save(input,{source='手工编辑'}={}){
    guard(isObject(input),'模板内容格式不正确。')
    const who=str(source,40,'来源')||'手工编辑'
    const name=str(input.name,60,'模板名称')
    guard(name&&!CTRL.test(name),'模板名称需为 1 至 60 字，且不含控制字符。')
    return withLock(dir,()=>{
      const db=read(dir)||{version:1,templates:[]}
      const before=JSON.stringify(db)
      const t=db.templates.find(x=>normal(x.name)===normal(name))
      let out
      if(t)out=apply(db,t,input,who)
      else{
        guard(db.templates.length<MAX_TEMPLATES,'提示词模板已达上限，请先删除不用的模板。')
        const now=new Date().toISOString()
        out={id:randomUUID(),...fields({...input,name}),enabled:true,version:1,source:who,created:now,updated:now,history:[]}
        db.templates.unshift(out)
      }
      if(JSON.stringify(db)!==before)write(dir,db)
      return out
    })
  }

  // 按 id 编辑：与 save 同一套版本规则；名称可以改，但不能撞上别的模板。
  function edit(id,patch,{source='手工编辑'}={}){
    guard(isObject(patch),'模板内容格式不正确。')
    const who=str(source,40,'来源')||'手工编辑'
    return withLock(dir,()=>{
      const db=read(dir)
      const t=lookup(db,id)
      guard(t,'没有这个提示词模板。')
      const before=JSON.stringify(db)
      const out=apply(db,t,patch,who)
      if(JSON.stringify(db)!==before)write(dir,db)
      return out
    })
  }

  // 只读，不创建目录。
  function get(idOrName){
    return lookup(read(dir),idOrName)
  }

  function list(options){
    const {enabled,tag,limit=50}=opt(options)
    guard(enabled===undefined||typeof enabled==='boolean','启用状态需为 true 或 false。')
    guard(tag===undefined||typeof tag==='string','标签需为文字。')
    limitOf(limit,500)
    const wanted=tag===undefined?'':normal(tag)
    return all().filter(t=>(enabled===undefined||t.enabled===enabled)&&(tag===undefined||t.tags.some(x=>normal(x)===wanted)))
      .sort((a,b)=>b.updated.localeCompare(a.updated)).slice(0,limit)
  }

  // 当前版本在前，历史版本从新到旧；每个版本带保存时间与来源。
  function versions(idOrName){
    const t=lookup(read(dir),idOrName)
    guard(t,'没有这个提示词模板。')
    return [{...snapshot(t),current:true},...t.history.map(h=>({...h,tags:[...h.tags],current:false}))]
  }

  // 回退不是抹掉后来的版本，而是把旧内容存成新版本：历史完整保留，回退本身也能再回退。
  function rollback(idOrName,version,{source='版本回退'}={}){
    guard(Number.isSafeInteger(version)&&version>0,'版本号需为正整数。')
    const who=str(source,40,'来源')||'版本回退'
    return withLock(dir,()=>{
      const db=read(dir)
      const t=lookup(db,idOrName)
      guard(t,'没有这个提示词模板。')
      guard(version!==t.version,'这已经是当前版本。')
      const snap=t.history.find(h=>h.version===version)
      guard(snap,'找不到该版本，可能已被更新的版本挤出。')
      t.history=[snapshot(t),...t.history].slice(0,MAX_HISTORY)
      Object.assign(t,{title:snap.title,description:snap.description,content:snap.content,tags:[...snap.tags],
        version:t.version+1,updated:new Date().toISOString(),source:who})
      write(dir,db)
      return t
    })
  }

  // 启用状态不是内容，不产生新版本，也不改更新时间。
  function setEnabled(idOrName,on){
    return withLock(dir,()=>{
      const db=read(dir)
      const t=lookup(db,idOrName)
      guard(t,'没有这个提示词模板。')
      if(t.enabled!==on){t.enabled=on;write(dir,db)}
      return t
    })
  }
  const enable=idOrName=>setEnabled(idOrName,true)
  const disable=idOrName=>setEnabled(idOrName,false)

  function remove(idOrName){
    return withLock(dir,()=>{
      const db=read(dir)
      const t=lookup(db,idOrName)
      guard(t,'没有这个提示词模板。')
      db.templates.splice(db.templates.indexOf(t),1)
      write(dir,db)
      return t
    })
  }

  function render(idOrName,vars){
    const t=lookup(read(dir),idOrName)
    guard(t,'没有这个提示词模板。')
    return fill(t.content,vars)
  }

  function stats(){
    const templates=all()
    return {
      total:templates.length,
      enabled:templates.filter(t=>t.enabled).length,
      disabled:templates.filter(t=>!t.enabled).length,
      versions:templates.reduce((n,t)=>n+1+t.history.length,0)
    }
  }

  return {save,edit,get,list,versions,rollback,enable,disable,remove,render,stats}
}
