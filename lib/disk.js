import fs from 'node:fs'
import {join,resolve} from 'node:path'
import {homedir} from 'node:os'
import {createHash,randomUUID} from 'node:crypto'

export const home=()=>resolve(process.env.DSH_HOME || join(homedir(),'.dsh'),'zhiye')
export const hash=s=>createHash('sha256').update(s).digest('hex')
export const tracks=['project','daily','session','global','user']
export const shared=t=>t==='global'||t==='user'
export const labels={pending:'待确认',active:'已确认',archived:'已归档'}
export class Notice extends Error {}
export function guard(ok,message){ if(!ok)throw new Notice(message) }
export const validDay=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d
export const validName=f=>/^(?:[a-f0-9]{64}|shared)\.json$/.test(f)
export const normal=s=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
export const domain=r=>JSON.stringify([r.track,r.branch,r.track==='session'?r.session:r.track==='daily'?r.created.slice(0,10):''])
export const identity=r=>domain(r)+':'+normal(r.key)
export const SETTING_KEYS=['autoRecall','capture','autoAccept','journal','index','pinInject','governance','autoDigest']
export function validate(db,common){
  const invalid='文件不符合知页格式，已停止处理。'
  guard(db && [1,2].includes(db.version) && Array.isArray(db.rows) && db.rows.length<=10000,invalid)
  if(db.version===1){
    guard(!common,invalid)
    db.rows=db.rows.map(r=>({...r,track:'project',branch:'',key:'',tags:[],expires:'',history:[]}))
    db.version=2
    db.settings={}
  }
  const ids=new Set(),keys=new Set()
  const {settings}=db
  guard(settings && typeof settings==='object' && Object.getPrototypeOf(settings)===Object.prototype &&
    Object.entries(settings).every(([k,v])=>SETTING_KEYS.includes(k)&&typeof v==='boolean'),invalid)
  for(const r of db.rows){
    guard(r && typeof r.id==='string' && r.id.length>0 && !ids.has(r.id) &&
      typeof r.text==='string' && r.text.trim() && r.text.length<=1500 && Object.hasOwn(labels,r.state) &&
      typeof r.pin==='boolean' && (!r.pin || r.state==='active') && Number.isSafeInteger(r.rev) && r.rev>0 &&
      ['updated','created'].every(k=>typeof r[k]==='string' && Number.isFinite(Date.parse(r[k]))) &&
      tracks.includes(r.track) && shared(r.track)===common && (r.track!=='session'||!!r.session) &&
      typeof r.branch==='string' && (!r.branch||r.track==='project') && typeof r.key==='string' &&
      (!r.expires ? r.expires==='' : validDay(r.expires)) && Array.isArray(r.tags) && r.tags.every(t=>typeof t==='string') &&
      (r.verified===undefined || ['unverified','verified','doubted'].includes(r.verified)) &&
      (r.basis===undefined || (typeof r.basis==='string' && r.basis.length<=200)) &&
      (r.hits===undefined || (Number.isSafeInteger(r.hits) && r.hits>=0)) &&
      (r.lastSeen===undefined || (typeof r.lastSeen==='string' && Number.isFinite(Date.parse(r.lastSeen)))) &&
      (r.gist===undefined || (typeof r.gist==='string' && r.gist.length<=120)) &&
      (r.links===undefined || (Array.isArray(r.links) && r.links.length<=20 && r.links.every(x=>typeof x==='string' && x.length<=64))) &&
      Array.isArray(r.history) && r.history.length<=12 && r.history.every(h=>typeof h.text==='string' && Number.isSafeInteger(h.rev)),invalid)
    ids.add(r.id)
    if(r.key && r.state==='active'){
      guard(!keys.has(identity(r)),invalid)
      keys.add(identity(r))
    }
  }
  return db
}
// The snapshot hook runs on every prompt render, so parsing the whole partition
// each time is wasted work. Keep the validated copy keyed by stat identity and
// hand out clones: callers do mutate what they read.
const cache=new Map()
const clone=v=>typeof structuredClone==='function'?structuredClone(v):JSON.parse(JSON.stringify(v))
function drop(path){cache.delete(path)}
export function readDB(root,name,{copy=true}={}){
  guard(validName(name),'未知记忆分区。')
  const path=resolve(root,name)
  let fd
  try{fd=fs.openSync(path,'r')}catch(e){
    if(e.code!=='ENOENT')throw e
    drop(path)
    return {version:2,settings:{},rows:[]}
  }
  try{
    // Stat and read the same open file even if another process replaces the path.
    const {dev,ino,ctimeNs,mtimeNs,size}=fs.fstatSync(fd,{bigint:true})
    const key=[dev,ino,ctimeNs,mtimeNs,size].join(':')
    let hit=cache.get(path)
    if(hit?.key!==key){
      hit={key,db:validate(JSON.parse(fs.readFileSync(fd,'utf8')),name==='shared.json')}
      cache.set(path,hit)
      if(cache.size>64)drop(cache.keys().next().value)
    }
    return copy?clone(hit.db):hit.db
  }finally{fs.closeSync(fd)}
}
const busy='记忆库正在写入，请稍后刷新。'
function release(lock,marker){
  // Only unlink this generation. A successor is always nonempty, so even a
  // delayed rmdir cannot remove it after another contender has taken over.
  try{
    if(marker)fs.unlinkSync(join(lock,marker))
    fs.rmdirSync(lock)
  }catch(e){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code))throw e}
}
function reap(lock){
  const st=fs.lstatSync(lock,{throwIfNoEntry:false})
  if(!st)return
  guard(st.isDirectory(),busy)
  try{
    const files=fs.readdirSync(lock)
    guard(files.length<=1,busy)
    const [marker]=files
    let pid
    if(marker==='owner'){
      // Previous versions used a fixed file containing PID and timestamp.
      pid=Number(fs.readFileSync(join(lock,marker),'utf8').trim().split(/\s+/)[0])
    }else if(marker){
      const match=/^owner-(\d+)-[a-f0-9-]{36}$/.exec(marker)
      guard(match,busy)
      pid=Number(match[1])
    }
    if(Number.isInteger(pid)&&pid>0&&pid<=0x7fffffff){
      let dead=false
      try{process.kill(pid,0)}catch(e){dead=e.code==='ESRCH'}
      guard(dead,busy)
    }else guard(Date.now()-st.mtimeMs>2000,busy)
    release(lock,marker)
  }catch(e){if(e.code!=='ENOENT')throw e}
}
// Synchronous store callers must not park the event loop waiting for a writer.
export function withLock(root,fn){
  fs.mkdirSync(root,{recursive:true,mode:0o700})
  const lock=join(root,'.writing')
  reap(lock)
  const temp=fs.mkdtempSync(lock+'-')
  const marker='owner-'+process.pid+'-'+randomUUID()
  try{
    fs.writeFileSync(join(temp,marker),'',{mode:0o600,flag:'wx'})
    // Publish the already populated directory in one operation.
    fs.renameSync(temp,lock)
  }catch(e){
    fs.rmSync(temp,{recursive:true,force:true})
    if(['ENOTEMPTY','EEXIST','EPERM','EACCES'].includes(e.code)&&fs.existsSync(lock))throw new Notice(busy)
    throw e
  }
  try{return fn()}finally{release(lock,marker)}
}
export function commit(root,name,db){
  guard(validName(name),'未知记忆分区。')
  validate(db,name==='shared.json')
  const path=resolve(root,name),tmp=path+'.'+randomUUID()+'.tmp'
  try{
    fs.writeFileSync(tmp,JSON.stringify(db),{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true});drop(path)}
}
