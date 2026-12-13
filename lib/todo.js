import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {isAbsolute,resolve} from 'node:path'
import {Notice,guard,home,normal,validDay,withLock} from './disk.js'

// 意图待办：跨会话保留「要做的事」。只留一条轨——每条可带项目目录（空 = 不限项目）、
// 截止日期与优先级，状态只有 open / done / cancelled。
// 默认不启用：导入与 createTodo 都不碰磁盘，只有调用方显式调用才会读写 <root>/todo.json。
// 落盘原语与记忆分区一致（disk.withLock 进程锁 + 临时文件原子替换）。写操作共用知页的进程锁，
// 不能在已经持锁的回调里调用。

export const TODO_STATES=['open','done','cancelled']
export const PRIORITIES=['high','normal','low']
export const todoFile='todo.json'

const MAX_ITEMS=5000
const MAX_BYTES=4*1024*1024
const MAX_READ=MAX_BYTES*8
const MAX_PATH=4096
const RANK={high:0,normal:1,low:2}
const ORDER={open:0,done:1,cancelled:2}
const BAD='待办文件不符合知页格式，已停止处理。'
const BIG='待办文件过大，已停止处理。'

const isObject=v=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
const opt=o=>o&&typeof o==='object'?o:{}
const iso=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))
const defined=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!==undefined))

function str(v,max,label){
  if(v===undefined||v===null)return ''
  guard(typeof v==='string',label+'需为文字。')
  const s=v.trim()
  guard(s.length<=max,label+'最长 '+max+' 字。')
  return s
}
// 入参校验与文件校验共用同一组上限。
function fields(src){
  const text=str(src.text,500,'待办内容')
  guard(text,'待办内容不能为空。')
  const note=str(src.note,1000,'备注')
  const project=str(src.project,MAX_PATH,'项目目录')
  guard(project===''||isAbsolute(project),'项目目录需为绝对路径。')
  const due=src.due===undefined||src.due===null?'':str(src.due,10,'截止日期')
  guard(due===''||validDay(due),'截止日期需为 YYYY-MM-DD。')
  const priority=src.priority===undefined||src.priority===null?'normal':src.priority
  guard(PRIORITIES.includes(priority),'优先级需为 high、normal 或 low。')
  return {text,note,project,due,priority}
}
const okItem=t=>isObject(t)&&typeof t.id==='string'&&t.id.length>0&&t.id.length<=64&&
  typeof t.text==='string'&&t.text.trim()!==''&&t.text.length<=500&&
  typeof t.note==='string'&&t.note.length<=1000&&
  typeof t.project==='string'&&t.project.length<=MAX_PATH&&(t.project===''||isAbsolute(t.project))&&
  (t.due===''||validDay(t.due))&&PRIORITIES.includes(t.priority)&&TODO_STATES.includes(t.status)&&
  Number.isSafeInteger(t.hits)&&t.hits>=1&&typeof t.source==='string'&&t.source.length<=40&&
  iso(t.created)&&iso(t.updated)&&(t.status==='open'?t.closedAt==='':iso(t.closedAt))

// 严格校验：任何一项不符都抛 Notice，调用方拿不到半份数据，也不会覆盖原文件。
function validate(db){
  guard(isObject(db)&&db.version===1&&Array.isArray(db.items)&&db.items.length<=MAX_ITEMS,BAD)
  const ids=new Set()
  for(const t of db.items){
    guard(okItem(t)&&!ids.has(t.id),BAD)
    ids.add(t.id)
  }
  return db
}
function read(dir){
  const path=resolve(dir,todoFile)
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
  const path=resolve(dir,todoFile),tmp=path+'.'+randomUUID()+'.tmp'
  const text=JSON.stringify(db)
  guard(Buffer.byteLength(text)<=MAX_READ,BIG)
  try{
    fs.writeFileSync(tmp,text,{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true})}
}

// 未完成的先排：按截止日期（不限期的排最后）、优先级、创建时间；已关闭的按关闭时间从新到旧。
// 时间戳只到毫秒，同一刻的条目不靠随机 id 决胜：sort 是稳定的，并列时保持文件顺序（后加入的在前）。
const byDue=(a,b)=>(a.due||'9999-99-99').localeCompare(b.due||'9999-99-99')||RANK[a.priority]-RANK[b.priority]||a.created.localeCompare(b.created)
const byState=(a,b)=>ORDER[a.status]-ORDER[b.status]||(a.status==='open'?byDue(a,b):b.closedAt.localeCompare(a.closedAt))

export function createTodo(root=home()){
  guard(typeof root==='string'&&root,'待办目录无效。')
  const dir=resolve(root)
  const all=()=>read(dir)?.items||[]
  const limitOf=(limit,max)=>guard(Number.isSafeInteger(limit)&&limit>=1&&limit<=max,'返回条数需在 1 至 '+max+' 之间。')
  const find=(db,id)=>db?.items.find(t=>t.id===id)
  const sameOpen=(t,f)=>t.status==='open'&&t.project===f.project&&normal(t.text)===normal(f.text)

  // 同一件事再说一遍不新建条目：返回已有的未完成待办，hits 加一，
  // 并按这次明确给出的备注、截止日期、优先级更新（没给的不动）。
  function add(input,{source='AI 提议'}={}){
    guard(isObject(input),'待办内容格式不正确。')
    const who=str(source,40,'来源')||'AI 提议'
    return withLock(dir,()=>{
      const db=read(dir)||{version:1,items:[]}
      const f=fields(input)
      const now=new Date().toISOString()
      const old=db.items.find(t=>sameOpen(t,f))
      let out
      if(old){
        old.hits++
        for(const k of ['note','due','priority'])if(input[k]!==undefined)old[k]=f[k]
        old.updated=now
        out=old
      }else{
        guard(db.items.length<MAX_ITEMS,'待办条目已达上限，请先清理已完成的待办。')
        out={id:randomUUID(),...f,status:'open',hits:1,source:who,created:now,updated:now,closedAt:''}
        db.items.unshift(out)
      }
      write(dir,db)
      return out
    })
  }

  // 只读，不创建目录。
  function get(id){
    return typeof id==='string'&&id?find(read(dir),id)||null:null
  }

  function list(options){
    const {status='open',project,dueBefore,limit=50}=opt(options)
    guard([...TODO_STATES,'all'].includes(status),'待办状态需为 open、done、cancelled 或 all。')
    guard(project===undefined||typeof project==='string','项目目录需为文字。')
    guard(dueBefore===undefined||validDay(dueBefore),'截止日期需为 YYYY-MM-DD。')
    limitOf(limit,500)
    return all().filter(t=>(status==='all'||t.status===status)&&(project===undefined||t.project===project)&&
      (dueBefore===undefined||(t.due!==''&&t.due<=dueBefore))).sort(byState).slice(0,limit)
  }

  function move(id,status){
    return withLock(dir,()=>{
      const db=read(dir)
      const t=find(db,id)
      guard(t,'没有这条待办。')
      const now=new Date().toISOString()
      if(status==='open'){
        guard(t.status!=='open','这条待办尚未完成或取消。')
        t.status='open'
        t.closedAt=''
      }else{
        guard(t.status==='open',t.status==='done'?'这条待办已经完成。':'这条待办已取消，请先恢复。')
        t.status=status
        t.closedAt=now
      }
      t.updated=now
      write(dir,db)
      return t
    })
  }
  const done=id=>move(id,'done')
  const cancel=id=>move(id,'cancelled')
  const reopen=id=>move(id,'open')

  function edit(id,patch){
    guard(isObject(patch),'待办内容格式不正确。')
    return withLock(dir,()=>{
      const db=read(dir)
      const t=find(db,id)
      guard(t,'没有这条待办。')
      const f=fields({...t,...defined(patch)})
      guard(!db.items.some(x=>x!==t&&sameOpen(x,f)),'已有相同的未完成待办。')
      Object.assign(t,f,{updated:new Date().toISOString()})
      write(dir,db)
      return t
    })
  }

  function remove(id){
    return withLock(dir,()=>{
      const db=read(dir)
      const t=find(db,id)
      guard(t,'没有这条待办。')
      db.items.splice(db.items.indexOf(t),1)
      write(dir,db)
      return t
    })
  }

  // 清理某一天之前关闭的待办；未完成的一条都不动。必须给出日期，避免手滑清空。
  function prune(options){
    const {closedBefore}=opt(options)
    guard(validDay(closedBefore),'请提供 YYYY-MM-DD 格式的清理日期。')
    return withLock(dir,()=>{
      const db=read(dir)
      if(!db)return {removed:0}
      const keep=db.items.filter(t=>t.status==='open'||t.closedAt.slice(0,10)>=closedBefore)
      const removed=db.items.length-keep.length
      if(removed){db.items=keep;write(dir,db)}
      return {removed}
    })
  }

  // today 省略时取当前 UTC 日期；overdue 是已过期未完成，dueToday 是今天到期未完成。
  function stats(options){
    const {project,today}=opt(options)
    guard(project===undefined||typeof project==='string','项目目录需为文字。')
    const day=today===undefined?new Date().toISOString().slice(0,10):today
    guard(validDay(day),'日期需为 YYYY-MM-DD。')
    const out={open:0,done:0,cancelled:0,overdue:0,dueToday:0}
    for(const t of all()){
      if(project!==undefined&&t.project!==project)continue
      out[t.status]++
      if(t.status==='open'&&t.due){
        if(t.due<day)out.overdue++
        else if(t.due===day)out.dueToday++
      }
    }
    return out
  }

  return {add,get,list,done,cancel,reopen,edit,remove,prune,stats}
}
