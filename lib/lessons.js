import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {isAbsolute,resolve} from 'node:path'
import {Notice,guard,home,normal,withLock} from './disk.js'
import {cues,has} from './lexicon.js'

// 经验教训：跨会话记住「出过什么问题、为什么、怎么修、下次怎么做」。
// 与记忆（事实）和技能（做法）分开存：教训是从错误里长出来的，被命中就变暖，
// 反复命中且已核实的教训可以固化成技能（见 evolve promote）。
export const LESSON_STATES=['active','archived']
export const LESSON_VERIFY=['unverified','verified']
export const lessonsFile='lessons.json'

const MAX_LESSONS=2000
const MAX_BYTES=4*1024*1024
const MAX_READ=MAX_BYTES*8
const MAX_CUES=16
const MAX_TAGS=12
const MAX_HISTORY=10
const MAX_PATH=4096
const MAX_TEXT=2000
const BAD='经验教训文件不符合知页格式，已停止处理。'
const BIG='经验教训文件过大，已停止处理。'

const isObject=v=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
const opt=o=>o&&typeof o==='object'?o:{}
const iso=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))
const defined=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!==undefined))
const clip=(s,n)=>{s=String(s??'');return s.length>n?s.slice(0,n):s}

function str(v,max,label){
  if(v===undefined||v===null)return ''
  guard(typeof v==='string',label+'需为文字。')
  const s=v.trim()
  guard(s.length<=max,label+'最长 '+max+' 字。')
  return s
}
function list(v,max,len,label,min=1){
  if(v===undefined||v===null)return []
  guard(Array.isArray(v)&&v.length<=max,label+'最多 '+max+' 项。')
  const out=[]
  for(const x of v){
    guard(typeof x==='string',label+'需为文字。')
    const s=x.trim()
    guard(s.length>=min&&s.length<=len,label+'每项需为 '+min+' 至 '+len+' 字。')
    if(!out.includes(s))out.push(s)
  }
  return out
}

// 入参校验与文件校验共用同一组上限。
function fields(src){
  const symptom=str(src.symptom??src.text,200,'教训场景')
  guard(symptom,'教训场景不能为空：用一句话描述出了什么问题。')
  const cause=str(src.cause,600,'原因')
  const fix=str(src.fix,1200,'修法')
  const rule=str(src.rule,400,'规则')
  guard(fix||rule,'至少给出修法或下次遵守的规则。')
  const givenCues=list(src.cues,MAX_CUES,32,'线索')
  const asked=src.tags===undefined?[]:list(src.tags,MAX_TAGS,32,'标签')
  const tags=asked
  // 没有显式线索时从正文抽：只留 2 字以上、去重，最多 MAX_CUES 条。
  const cuesOut=givenCues.length?givenCues:cues([symptom,cause,fix,rule].join(' '),24).filter(t=>t.length>=2&&t.length<=32).slice(0,MAX_CUES)
  const rawProject=str(src.project,MAX_PATH,'项目目录')
  guard(rawProject===''||(isAbsolute(rawProject)&&rawProject.length<=MAX_PATH),'项目目录需为绝对路径。')
  const scope=src.scope===undefined?null:src.scope
  guard(scope===null||scope==='project'||scope==='global','作用域需为 project 或 global。')
  const project=(scope==='global')?'':rawProject
  const effective=project?'project':'global'
  guard(scope!=='project'||project!=='','project 作用域需要项目目录。')
  return {symptom,cause,fix,rule,cues:cuesOut,tags,project,scope:effective}
}

const okLesson=l=>isObject(l)&&typeof l.id==='string'&&l.id.length>0&&l.id.length<=64&&
  typeof l.symptom==='string'&&l.symptom.trim()!==''&&l.symptom.length<=200&&
  typeof l.cause==='string'&&l.cause.length<=600&&
  typeof l.fix==='string'&&l.fix.length<=1200&&
  typeof l.rule==='string'&&l.rule.length<=400&&
  Array.isArray(l.cues)&&l.cues.length<=MAX_CUES&&l.cues.every(c=>typeof c==='string'&&c.length>=2&&c.length<=32)&&
  Array.isArray(l.tags)&&l.tags.length<=MAX_TAGS&&l.tags.every(t=>typeof t==='string'&&t.trim()!==''&&t.length<=32)&&
  typeof l.project==='string'&&l.project.length<=MAX_PATH&&(l.project===''||isAbsolute(l.project))&&
  (l.scope==='project'||l.scope==='global')&&(l.scope==='project')===(l.project!=='')&&
  typeof l.source==='string'&&l.source.length<=40&&typeof l.session==='string'&&l.session.length<=128&&
  LESSON_VERIFY.includes(l.verified)&&LESSON_STATES.includes(l.state)&&
  Number.isSafeInteger(l.hits)&&l.hits>=1&&Number.isSafeInteger(l.uses)&&l.uses>=0&&
  iso(l.created)&&iso(l.updated)&&(l.lastUsed===''||iso(l.lastUsed))&&
  Number.isSafeInteger(l.rev)&&l.rev>0&&Array.isArray(l.history)&&l.history.length<=MAX_HISTORY&&
  l.history.every(h=>isObject(h)&&Number.isSafeInteger(h.rev)&&typeof h.action==='string'&&iso(h.at)&&typeof h.symptom==='string'&&h.symptom.length<=200)

function validate(db){
  guard(isObject(db)&&db.version===1&&Array.isArray(db.lessons)&&db.lessons.length<=MAX_LESSONS,BAD)
  const ids=new Set()
  for(const l of db.lessons){
    guard(okLesson(l)&&!ids.has(l.id),BAD)
    ids.add(l.id)
  }
  return db
}

function read(dir){
  const path=resolve(dir,lessonsFile)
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
  const path=resolve(dir,lessonsFile),tmp=path+'.'+randomUUID()+'.tmp'
  const text=JSON.stringify(db)
  guard(Buffer.byteLength(text)<=MAX_READ,BIG)
  try{
    fs.writeFileSync(tmp,text,{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true})}
}

const shareable=(l,project)=>l.scope==='global'||!project||l.project===project
const strong=t=>/^[a-z0-9][a-z0-9._-]{2,}$/.test(t)||t.length>=4

export function createLessons(root=home()){
  guard(typeof root==='string'&&root,'经验教训目录无效。')
  const dir=resolve(root)
  const all=()=>read(dir)?.lessons||[]
  const limitOf=(limit,max)=>guard(Number.isSafeInteger(limit)&&limit>=1&&limit<=max,'返回条数需在 1 至 '+max+' 之间。')
  const find=(db,id)=>db?.lessons.find(l=>l.id===id)

  // 同一场景再学一次是强化：命中加一；内容有变才升版本并退回未核实。
  function learn(input,{source='AI 反思',session=''}={}){
    guard(isObject(input),'教训内容格式不正确。')
    const who=str(source,40,'来源')||'AI 反思'
    const sid=str(session,128,'会话标识')
    return withLock(dir,()=>{
      const db=read(dir)||{version:1,lessons:[]}
      const f=fields(input)
      const now=new Date().toISOString()
      const old=db.lessons.find(l=>normal(l.symptom)===normal(f.symptom))
      let out
      if(old){
        guard(old.state==='active','同名教训已归档，请先恢复或换一个场景描述。')
        const changed=['cause','fix','rule','cues','tags','project','scope'].some(k=>JSON.stringify(old[k])!==JSON.stringify(f[k]))
        if(changed){
          old.history=[...old.history,{rev:old.rev,action:'edit',at:now,symptom:old.symptom}].slice(-MAX_HISTORY)
          old.rev++
          old.verified='unverified'
        }
        Object.assign(old,f,{hits:old.hits+1,source:who,session:sid||old.session,updated:now})
        out=old
      }else{
        guard(db.lessons.length<MAX_LESSONS,'教训条目已达上限，请先清理已归档的教训。')
        out={id:randomUUID(),...f,verified:'unverified',state:'active',hits:1,uses:0,lastUsed:'',source:who,session:sid,created:now,updated:now,rev:1,history:[]}
        db.lessons.unshift(out)
      }
      write(dir,db)
      return out
    })
  }

  function list(options){
    const {state='active',limit=50}=opt(options)
    guard([...LESSON_STATES,'all'].includes(state),'教训状态需为 active、archived 或 all。')
    limitOf(limit,500)
    return all().filter(l=>state==='all'||l.state===state)
      .sort((a,b)=>b.updated.localeCompare(a.updated)).slice(0,limit)
  }

  function get(id){
    if(typeof id!=='string'||!id)return null
    return all().find(l=>l.id===id)||null
  }

  // 线索唤起：教训自己声明的线索出现在问题里就算命中；没有显式线索时靠正文里的词，
  // 至少两个弱线索或一个足够长的词才算。命中了要说清楚命中了什么。
  function match(text,options){
    guard(typeof text==='string'&&text.length<=MAX_TEXT,'线索文本需为不超过 '+MAX_TEXT+' 字的文字。')
    const {limit=5,project=''}=opt(options)
    limitOf(limit,50)
    const body=normal(text)
    if(!body)return []
    const terms=cues(text,24)
    const found=[]
    for(const l of all()){
      if(l.state!=='active'||!shareable(l,project))continue
      const direct=[],keys=[]
      for(const c of l.cues){
        const t=normal(c)
        if(t&&has(body,t)&&!keys.includes(t)){direct.push(c);keys.push(t)}
      }
      const lb=normal([l.symptom,l.cause,l.fix,l.rule,...l.cues,...l.tags].join(' '))
      const fuzzy=terms.filter(t=>!keys.includes(t)&&has(lb,t))
      if(!direct.length&&fuzzy.length<2&&!fuzzy.some(strong))continue
      found.push({...l,score:2*direct.length+fuzzy.length+(l.verified==='verified'?0.5:0),
        why:'线索：'+[...direct,...fuzzy].slice(0,4).join('、')})
    }
    return found.sort((a,b)=>b.score-a.score||b.uses-a.uses||b.updated.localeCompare(a.updated)).slice(0,limit)
  }

  function use(id){
    return withLock(dir,()=>{
      const db=read(dir),l=find(db,id)
      guard(l,'没有这条教训。')
      guard(l.state==='active','这条教训已归档。')
      l.uses++
      l.lastUsed=new Date().toISOString()
      write(dir,db)
      return l
    })
  }

  function verify(id){
    return withLock(dir,()=>{
      const db=read(dir),l=find(db,id)
      guard(l,'没有这条教训。')
      guard(l.state==='active','这条教训已归档。')
      l.verified='verified'
      l.updated=new Date().toISOString()
      write(dir,db)
      return l
    })
  }
  function doubt(id){
    return withLock(dir,()=>{
      const db=read(dir),l=find(db,id)
      guard(l,'没有这条教训。')
      l.verified='unverified'
      l.updated=new Date().toISOString()
      write(dir,db)
      return l
    })
  }

  function edit(id,patch){
    guard(isObject(patch),'教训内容格式不正确。')
    return withLock(dir,()=>{
      const db=read(dir),l=find(db,id)
      guard(l,'没有这条教训。')
      const f=fields({...l,...defined(patch)})
      const changed=['symptom','cause','fix','rule','cues','tags','project','scope'].some(k=>JSON.stringify(l[k])!==JSON.stringify(f[k]))
      if(changed){
        l.history=[...l.history,{rev:l.rev,action:'edit',at:new Date().toISOString(),symptom:l.symptom}].slice(-MAX_HISTORY)
        l.rev++
        l.verified='unverified'
      }
      Object.assign(l,f,{updated:new Date().toISOString()})
      write(dir,db)
      return l
    })
  }

  function setState(id,state){
    return withLock(dir,()=>{
      const db=read(dir),l=find(db,id)
      guard(l,'没有这条教训。')
      if(state==='archived')guard(l.state!=='archived','这条教训已归档。')
      else guard(l.state==='archived','这条教训未归档。')
      l.state=state
      l.updated=new Date().toISOString()
      write(dir,db)
      return l
    })
  }
  const archive=id=>setState(id,'archived')
  const restore=id=>setState(id,'active')

  function remove(id){
    return withLock(dir,()=>{
      const db=read(dir),l=find(db,id)
      guard(l,'没有这条教训。')
      guard(l.state==='archived','请先归档再删除。')
      db.lessons.splice(db.lessons.indexOf(l),1)
      write(dir,db)
      return l
    })
  }

  function stats(){
    const lessons=all()
    return {
      total:lessons.length,
      active:lessons.filter(l=>l.state==='active').length,
      archived:lessons.filter(l=>l.state==='archived').length,
      verified:lessons.filter(l=>l.state==='active'&&l.verified==='verified').length,
      uses:lessons.reduce((n,l)=>n+l.uses,0)
    }
  }

  // 反复命中且已核实的教训才建议固化，避免把一次性的猜测写进做法。
  function suggestPromotions({minUses=2}={}){
    return all().filter(l=>l.state==='active'&&l.verified==='verified'&&l.uses>=minUses)
      .sort((a,b)=>b.uses-a.uses||b.updated.localeCompare(a.updated))
  }

  return {learn,list,get,match,use,verify,doubt,edit,archive,restore,remove,stats,suggestPromotions}
}
