// 知页 · 治理：角色与权限、审计日志、写入凭据与裁决台账。
// 纯标准库；错误一律是 disk.js 的 Notice，文案中文、全角标点。
//
// 数据放在 <root>/governance/ 下，与记忆分区互不干扰，也不在 backup / sync 的扫描范围内：
//   key                       审计密钥（HMAC-SHA256，32 字节）
//   <sha256(cwd)>.roles.json  角色表，每个项目一份
//   <sha256(cwd)>.audit.json  审计台账，每个项目一份，条目串成哈希链
//
// 读路径（roles / grants / authorize / audit / exportAudit / verifyProof / verifyChain）不建目录、
// 不加锁、不写盘；写路径（grant / revoke / record）用 disk.withLock(root) 串行，原子替换落盘。
// 身份是调用方自报的字符串，本模块不做认证：它提供的是限权判定、可追溯的台账和防篡改的凭据。
// 裁决台账与审计日志是同一份台账：approve / replace（裁决）与 verify / doubt（核实）都记在其中。
import fs from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import {Notice,guard,hash,home,shared,tracks,validDay,withLock} from './disk.js'

export const ROLES=['owner','admin','member','guest']
export const HIGH_RISK=['global','user']
// 动作词表：记忆动作与 store.change 的 action 一一对应（read 覆盖查阅与检索）；
// grant / revoke / audit 是治理动作，不针对某条轨道。
const ACTION_LABEL={
  read:'查阅',propose:'提议',edit:'修订',rollback:'回退',link:'关联',pin:'置顶',
  approve:'批准',replace:'替换',verify:'核实',doubt:'存疑',archive:'归档',restore:'恢复',delete:'删除',
  grant:'授权',revoke:'撤销授权',audit:'查阅审计日志',
}
export const ACTIONS=Object.keys(ACTION_LABEL)
const GOVERNANCE=['grant','revoke','audit']
// guest 是没有登记时的默认身份，不授予；owner 只能有一个，且不能限定轨道或有效期。
const GRANT_ROLES=['owner','admin','member']
const ROLE_LABEL={owner:'owner',admin:'admin',member:'member',guest:'访客'}
const TRACK_LABEL={project:'项目',daily:'每日',session:'会话',global:'全局',user:'用户'}
// 基础矩阵，列序同 ROLES。成员可以提议、修订、关联；裁决、核实、置顶、归档归 admin；删除不可逆，只留给 owner。
const MATRIX={
  read:[1,1,1,1],propose:[1,1,1,0],edit:[1,1,1,0],rollback:[1,1,1,0],link:[1,1,1,0],pin:[1,1,0,0],
  approve:[1,1,0,0],replace:[1,1,0,0],verify:[1,1,0,0],doubt:[1,1,0,0],archive:[1,1,0,0],restore:[1,1,0,0],
  delete:[1,0,0,0],grant:[1,0,0,0],revoke:[1,0,0,0],audit:[1,1,0,0],
}

const MAX_BASIS=200
const MAX_GRANTS=1000
const MAX_ENTRIES=5000
const MAX_ENTRIES_CAP=100000
const READ_BYTES=64*1024*1024
const GENESIS='0'.repeat(64)
const BAD_ROLES='角色文件不符合知页格式，已停止处理。'
const BAD_LEDGER='审计台账不符合知页格式，已停止处理。'
const TAMPERED='审计台账校验失败，已停止处理。'
const BAD_KEY='审计密钥格式不正确，已停止处理。'
const KEY_LOST='审计密钥缺失，无法校验或续写台账；请从备份恢复 governance/key。'
const HIGH_DENY='全局与用户轨的写入需要 owner 角色或显式授权。'
const BIG='治理文件过大，已停止处理。'

export const rolesName=cwd=>hash(cwd)+'.roles.json'
export const auditName=cwd=>hash(cwd)+'.audit.json'

const isObject=v=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v)
const opt=o=>isObject(o)?o:{}
const noCtl=s=>!/[\u0000-\u001f\u007f]/.test(s)
const validActor=s=>typeof s==='string'&&s.length>=1&&s.length<=64&&s.trim()===s&&noCtl(s)
const validId=s=>typeof s==='string'&&s.length<=64&&noCtl(s)
const iso=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s))
const hex64=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const validBasis=s=>typeof s==='string'&&s.length<=MAX_BASIS

// 纯判定：不读磁盘、不看时钟。role、action、track 任一不合法都返回 false。
// authorized 表示该成员已取得这条高风险轨道的显式授权（见 grant），此时按基础矩阵判定。
export function can(role,action,track,authorized=false){
  const at=ROLES.indexOf(role)
  if(at<0||typeof action!=='string'||!Object.hasOwn(MATRIX,action)||!MATRIX[action][at])return false
  // 治理动作不针对轨道；记忆动作必须写明轨道，缺轨道按拒绝处理。
  if(track===undefined||track===''||track==='*')return GOVERNANCE.includes(action)
  if(!tracks.includes(track))return false
  if(!shared(track)||role==='owner')return true
  if(action==='read')return role!=='guest'
  return authorized===true
}

const validGrant=g=>isObject(g)&&validId(g.id)&&g.id!==''&&validActor(g.actor)&&GRANT_ROLES.includes(g.role)&&
  (g.track===''||HIGH_RISK.includes(g.track))&&(g.role!=='owner'||(g.track===''&&g.expires===''))&&
  validActor(g.by)&&iso(g.at)&&(g.expires===''||validDay(g.expires))&&validBasis(g.basis)

const ENTRY_KEYS=['seq','at','actor','role','action','track','id','rev','basis','target','auth','prev','proof']
const validEntry=e=>isObject(e)&&Object.keys(e).length===ENTRY_KEYS.length&&ENTRY_KEYS.every(k=>Object.hasOwn(e,k))&&
  Number.isSafeInteger(e.seq)&&e.seq>=1&&iso(e.at)&&validActor(e.actor)&&ROLES.includes(e.role)&&ACTIONS.includes(e.action)&&
  (e.track===''||tracks.includes(e.track))&&validId(e.id)&&Number.isSafeInteger(e.rev)&&e.rev>=0&&
  validBasis(e.basis)&&(e.target===''||validActor(e.target))&&
  (e.auth===''||e.auth==='owner'||/^grant:[0-9a-f-]{36}$/.test(e.auth))&&hex64(e.prev)&&hex64(e.proof)
// 高风险轨道的写入必须带着授权依据（owner 或某条授权的编号），否则凭据无效。
const highRiskWrite=e=>shared(e.track)&&!GOVERNANCE.includes(e.action)&&e.action!=='read'

// 证明覆盖条目除 proof 外的全部字段，键按字典序排列；导出后再解析也能重算。
const canonical=e=>'{'+Object.keys(e).sort().map(k=>JSON.stringify(k)+':'+JSON.stringify(e[k])).join(',')+'}'
const sign=(key,entry)=>{const {proof,...body}=entry;return createHmac('sha256',key).update(canonical(body)).digest('hex')}
const same=(a,b)=>{const x=Buffer.from(a,'hex'),y=Buffer.from(b,'hex');return x.length===y.length&&timingSafeEqual(x,y)}

function raw(path,bad){
  const st=fs.statSync(path,{throwIfNoEntry:false})
  if(!st)return null
  guard(st.isFile(),bad)
  guard(st.size<=READ_BYTES,BIG)
  return fs.readFileSync(path,'utf8')
}
const parse=(text,bad)=>{try{return JSON.parse(text)}catch{throw new Notice(bad)}}
function save(path,data){
  const tmp=path+'.'+randomUUID()+'.tmp'
  try{
    fs.writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx',flush:true})
    fs.renameSync(tmp,path)
  }finally{fs.rmSync(tmp,{force:true})}
}
function readKey(dir){
  let text
  try{text=fs.readFileSync(join(dir,'key'),'utf8')}catch(e){if(e.code!=='ENOENT')throw e;return null}
  const key=text.trim()
  guard(hex64(key),BAD_KEY)
  return Buffer.from(key,'hex')
}
function createKey(dir){
  const key=randomBytes(32).toString('hex')
  try{fs.writeFileSync(join(dir,'key'),key+'\n',{mode:0o600,flag:'wx',flush:true})}
  catch(e){if(e.code!=='EEXIST')throw e;return readKey(dir)}
  return Buffer.from(key,'hex')
}

// 角色表：每个成员在每条轨道上最多一条授权（track 为空表示角色，高风险轨道表示显式授权）；
// 非空时必须恰好有一个 owner。
function checkRoster(db,cwd){
  guard(isObject(db)&&db.version===1&&db.cwd===cwd&&Array.isArray(db.grants)&&db.grants.length<=MAX_GRANTS,BAD_ROLES)
  const ids=new Set(),slots=new Set()
  let owners=0
  for(const g of db.grants){
    guard(validGrant(g)&&!ids.has(g.id)&&!slots.has(g.actor+'\n'+g.track),BAD_ROLES)
    ids.add(g.id);slots.add(g.actor+'\n'+g.track)
    if(g.role==='owner')owners++
  }
  guard(owners===(db.grants.length?1:0),BAD_ROLES)
  return db
}
// 台账：序号连续、逐条签在前一条的证明上；base 是被容量上限裁掉的前一条。
function checkLedger(db,cwd,key){
  guard(isObject(db)&&db.version===1&&db.cwd===cwd&&Array.isArray(db.entries)&&db.entries.length<=MAX_ENTRIES_CAP&&
    (db.base===null||(isObject(db.base)&&Number.isSafeInteger(db.base.seq)&&db.base.seq>=1&&hex64(db.base.proof))),BAD_LEDGER)
  let seq=db.base?db.base.seq:0,prev=db.base?db.base.proof:GENESIS
  for(const e of db.entries){
    guard(validEntry(e),BAD_LEDGER)
    guard(same(e.proof,sign(key,e))&&e.seq===seq+1&&e.prev===prev,TAMPERED)
    seq=e.seq;prev=e.proof
  }
  return db
}

const live=(grants,day)=>grants.filter(g=>!(g.expires&&g.expires<day))
const roleIn=(grants,actor)=>grants.find(g=>g.actor===actor&&g.track==='')?.role||'guest'
const grantFor=(grants,actor,track)=>grants.find(g=>g.actor===actor&&g.track===track)||null
const denyText=(role,action,track)=>'「'+ROLE_LABEL[role]+'」不能'+ACTION_LABEL[action]+(track?'（'+TRACK_LABEL[track]+'轨）':'')+'。'

// 限权判定：角色表里的角色先行，高风险轨道上若有显式授权则按授权的角色算（可以高于也可以低于角色表）。
function decide(grants,actor,action,track){
  const no=(role,reason)=>({ok:false,role,via:'',grant:'',reason})
  if(!validActor(actor))return no('guest','缺少操作者身份。')
  if(typeof action!=='string'||!ACTIONS.includes(action))return no('guest','未知的操作类型。')
  const memory=!GOVERNANCE.includes(action)
  if(memory?!tracks.includes(track):!(track===undefined||track===''||tracks.includes(track)))return no('guest','需要写明记忆轨道。')
  const base=roleIn(grants,actor)
  const g=shared(track)&&base!=='owner'?grantFor(grants,actor,track):null
  const role=g?g.role:base
  if(can(role,action,track,Boolean(g)))return {ok:true,role,via:g?'grant':'role',grant:g?g.id:'',reason:''}
  return no(role,shared(track)&&memory&&action!=='read'&&!g?HIGH_DENY:denyText(role,action,track))
}

export function createGovernance(root=home(),options){
  guard(typeof root==='string'&&root,'治理目录无效。')
  const {now=Date.now,maxEntries=MAX_ENTRIES}=opt(options)
  guard(typeof now==='function','时间参数无效。')
  guard(Number.isSafeInteger(maxEntries)&&maxEntries>=1&&maxEntries<=MAX_ENTRIES_CAP,'台账容量需为 1 至 100000 的整数。')
  const base=resolve(root),dir=join(base,'governance')
  const stamp=()=>{const t=now();guard(Number.isFinite(t),'治理模块的时间参数无效。');return new Date(t).toISOString()}
  const today=()=>stamp().slice(0,10)
  const checkCwd=cwd=>guard(typeof cwd==='string'&&isAbsolute(cwd),'治理需要绝对路径的项目目录。')
  const loadRoster=cwd=>{
    const text=raw(join(dir,rolesName(cwd)),BAD_ROLES)
    return text===null?null:checkRoster(parse(text,BAD_ROLES),cwd)
  }
  const rosterOf=cwd=>{const db=loadRoster(cwd);return db?live(db.grants,today()):[]}
  const loadLedger=cwd=>{
    const text=raw(join(dir,auditName(cwd)),BAD_LEDGER)
    if(text===null)return null
    const key=readKey(dir)
    guard(key,KEY_LOST)
    return checkLedger(parse(text,BAD_LEDGER),cwd,key)
  }

  // 追加一条：序号、时间、角色、授权、前序与证明都由台账盖章，调用方带不来。
  // 超过容量时丢最旧的一条，被丢的那条留作锚点，剩余的链仍然可以核对。
  function append(cwd,fields){
    const at=stamp()
    const path=join(dir,auditName(cwd))
    const text=raw(path,BAD_LEDGER)
    let key=readKey(dir)
    if(text===null&&!key)key=createKey(dir)
    guard(text===null||key,KEY_LOST)
    const db=text===null?null:checkLedger(parse(text,BAD_LEDGER),cwd,key)
    const entries=db?db.entries:[]
    let anchor=db?db.base:null
    const last=entries[entries.length-1]
    const entry={seq:last?last.seq+1:(anchor?anchor.seq:0)+1,at,...fields,prev:last?last.proof:(anchor?anchor.proof:GENESIS)}
    entry.proof=sign(key,entry)
    entries.push(entry)
    if(entries.length>maxEntries){
      const over=entries.length-maxEntries
      anchor={seq:entries[over-1].seq,proof:entries[over-1].proof}
      entries.splice(0,over)
    }
    save(path,{version:1,cwd,base:anchor,entries})
    return {...entry}
  }

  function roles(cwd){
    checkCwd(cwd)
    const grants=rosterOf(cwd)
    const pick=role=>grants.filter(g=>g.track===''&&g.role===role).map(g=>g.actor).sort()
    return {owner:pick('owner')[0]||'',admins:pick('admin'),members:pick('member')}
  }

  // 当前生效的显式授权（只针对全局与用户轨），按成员、轨道排序。
  function grants(cwd){
    checkCwd(cwd)
    return rosterOf(cwd).filter(g=>g.track!=='').map(g=>({...g}))
      .sort((a,b)=>a.actor<b.actor?-1:a.actor>b.actor?1:a.track<b.track?-1:a.track>b.track?1:0)
  }

  function authorize(cwd,input){
    checkCwd(cwd)
    const {actor,action,track}=opt(input)
    return decide(rosterOf(cwd),actor,action,track)
  }

  // 授权：track 为空是登记角色，track 为 global / user 是显式授权（可设有效期）。
  // 角色表为空时第一条只能是 owner；之后只有 owner 能授权；同一成员同一轨道只保留最新一条。
  // owner 移交给别人时，原 owner 降为 admin，不会突然失去访问。
  function grant(cwd,input){
    checkCwd(cwd)
    const {actor,role,track='',by,basis='',expires=''}=opt(input)
    guard(validActor(actor),'成员标识需为 1 至 64 字，且不能有首尾空格或控制字符。')
    guard(GRANT_ROLES.includes(role),'只能授予 owner、admin 或 member 角色。')
    guard(track===''||HIGH_RISK.includes(track),'显式授权只针对全局与用户轨。')
    guard(role!=='owner'||track==='','owner 角色不能限定轨道。')
    guard(validActor(by),'缺少授权人。')
    guard(validBasis(basis),'授权依据最长 200 字。')
    guard(expires===''||validDay(expires),'授权有效期需为 YYYY-MM-DD 日期。')
    guard(role!=='owner'||expires==='','owner 角色不能设有效期。')
    return withLock(base,()=>{
      fs.mkdirSync(dir,{recursive:true,mode:0o700})
      const day=today()
      const db=loadRoster(cwd)
      const current=db?db.grants:[]
      const liveGrants=live(current,day)
      if(current.length)guard(roleIn(liveGrants,by)==='owner','只有 owner 可以授权。')
      else guard(role==='owner'&&track==='','角色表为空：首次授权只能登记 owner。')
      guard(expires===''||expires>=day,'授权有效期不能早于今天。')
      const at=stamp()
      const kept=current.filter(g=>!(g.actor===actor&&g.track===track)&&!(role==='owner'&&g.role==='owner'))
      const issued=[{id:randomUUID(),actor,role,track,by,at,expires,basis:basis.trim()}]
      if(role==='owner')for(const old of current)if(old.role==='owner'&&old.actor!==actor)
        issued.push({id:randomUUID(),actor:old.actor,role:'admin',track:'',by,at,expires:'',basis:'owner 移交后保留为 admin。'})
      // 台账先落盘、角色表后落盘：宁可台账多记一条，也不能出现没有记录的授权。
      const byRole=roleIn(liveGrants,by)
      for(const g of issued)append(cwd,{actor:by,role:byRole,action:'grant',track:g.track,id:g.id,rev:0,basis:g.basis,target:g.actor,auth:''})
      kept.push(...issued)
      save(join(dir,rolesName(cwd)),{version:1,cwd,grants:kept})
      return {...issued[0]}
    })
  }

  // 撤销：不给 role / track 就是撤销该成员的全部授权；没有可撤销的授权时返回空列表，不算错误。
  // owner 角色不能撤销，只能先移交。
  function revoke(cwd,input){
    checkCwd(cwd)
    const {actor,role,track,by,basis=''}=opt(input)
    guard(validActor(actor),'成员标识需为 1 至 64 字，且不能有首尾空格或控制字符。')
    guard(validActor(by),'缺少授权人。')
    guard(role===undefined||GRANT_ROLES.includes(role),'只能撤销 owner、admin 或 member 角色。')
    guard(track===undefined||track===''||HIGH_RISK.includes(track),'显式授权只针对全局与用户轨。')
    guard(validBasis(basis),'撤销依据最长 200 字。')
    return withLock(base,()=>{
      const db=loadRoster(cwd)
      if(!db)return {revoked:[]}
      guard(roleIn(live(db.grants,today()),by)==='owner','只有 owner 可以撤销授权。')
      const hit=g=>g.actor===actor&&(role===undefined||g.role===role)&&(track===undefined||g.track===track)
      const revoked=db.grants.filter(hit)
      guard(!revoked.some(g=>g.role==='owner'),'owner 角色不能撤销，请先移交给其他成员。')
      if(!revoked.length)return {revoked:[]}
      for(const g of revoked)append(cwd,{actor:by,role:'owner',action:'revoke',track:g.track,id:g.id,rev:0,basis:basis.trim(),target:g.actor,auth:''})
      save(join(dir,rolesName(cwd)),{version:1,cwd,grants:db.grants.filter(g=>!hit(g))})
      return {revoked:revoked.map(g=>({...g}))}
    })
  }

  // 写入凭据：记下谁、何时、对哪条记忆的第几版做了什么、依据是什么。
  // 全局与用户轨的写入必须由 owner 或持有该轨道显式授权的成员完成，并写明依据，否则拒绝出凭据。
  function record(cwd,entry){
    checkCwd(cwd)
    const e=opt(entry)
    guard(validActor(e.actor),'审计条目缺少操作者。')
    guard(ACTIONS.includes(e.action),'未知的操作类型。')
    const memory=!GOVERNANCE.includes(e.action)
    const track=memory?e.track:(e.track===undefined?'':e.track)
    guard(memory?tracks.includes(track):(track===''||tracks.includes(track)),'记忆操作需要写明轨道。')
    const write=memory&&e.action!=='read'
    const id=e.id===undefined?'':e.id
    const rev=e.rev===undefined?0:e.rev
    guard(validId(id)&&(!write||id!==''),'审计条目缺少记忆编号。')
    guard(Number.isSafeInteger(rev)&&rev>=0&&(!write||rev>=1),'审计条目缺少版本号。')
    const basis=e.basis===undefined?'':e.basis
    guard(validBasis(basis),'审计依据最长 200 字。')
    const actor=e.actor,action=e.action
    return withLock(base,()=>{
      fs.mkdirSync(dir,{recursive:true,mode:0o700})
      const liveGrants=rosterOf(cwd)
      if(write&&shared(track)){
        const verdict=decide(liveGrants,actor,action,track)
        guard(verdict.ok,verdict.reason)
        guard(basis.trim()!=='','全局与用户轨的写入需要写明依据。')
      }
      const rosterRole=roleIn(liveGrants,actor)
      const g=shared(track)&&rosterRole!=='owner'?grantFor(liveGrants,actor,track):null
      const auth=!shared(track)?'':g?'grant:'+g.id:rosterRole==='owner'?'owner':''
      return append(cwd,{actor,role:g?g.role:rosterRole,action,track,id,rev,basis:basis.trim(),target:'',auth})
    })
  }

  // 最新在前；limit 取最近的几条。
  function audit(cwd,options){
    checkCwd(cwd)
    const {limit=100}=opt(options)
    guard(Number.isSafeInteger(limit)&&limit>=1&&limit<=MAX_ENTRIES_CAP,'返回条数需在 1 至 100000 之间。')
    const db=loadLedger(cwd)
    return db?db.entries.slice(-limit).reverse().map(e=>({...e})):[]
  }

  // 导出 JSON：条目按时间正序，带上前序锚点，收到的人用 verifyChain 就能核对。
  function exportAudit(cwd,options){
    checkCwd(cwd)
    const {limit=maxEntries}=opt(options)
    guard(Number.isSafeInteger(limit)&&limit>=1&&limit<=MAX_ENTRIES_CAP,'导出条数需在 1 至 100000 之间。')
    const db=loadLedger(cwd)
    const all=db?db.entries:[]
    const from=Math.max(0,all.length-limit)
    const anchor=from>0?{seq:all[from-1].seq,proof:all[from-1].proof}:(db?db.base:null)
    return JSON.stringify({format:'zhiye-audit-v1',cwd,at:stamp(),base:anchor,entries:all.slice(from)})
  }

  // 单条凭据是否有效：结构正确、证明与内容相符、高风险写入带着授权依据。拿不到密钥就按无效处理。
  function verifyProof(entry){
    if(!validEntry(entry))return false
    let key
    try{key=readKey(dir)}catch(e){if(e instanceof Notice)return false;throw e}
    if(!key||(highRiskWrite(entry)&&entry.auth===''))return false
    return same(entry.proof,sign(key,entry))
  }

  // 整条链是否有效：逐条验证明，再查序号连续、前序相接。顺序随意，按 seq 排。
  // anchored 表示链的起点是否核对过（首条是第 1 条，或给出了前序锚点）。
  function verifyChain(entries,options){
    const {base}=opt(options)
    const bad=(seq,reason)=>({ok:false,count:0,anchored:false,brokenAt:seq,reason})
    if(!Array.isArray(entries))return bad(0,'台账必须是条目数组。')
    if(base!==undefined&&base!==null&&!(isObject(base)&&Number.isSafeInteger(base.seq)&&base.seq>=1&&hex64(base.proof)))
      return bad(0,'前序锚点格式不正确。')
    const list=[...entries].sort((a,b)=>(a?.seq??0)-(b?.seq??0))
    let seq=base?base.seq:0,prev=base?base.proof:GENESIS,start=0
    // 没有锚点、首条又不是 1：链的起点已无从核对，但条目本身仍可逐条验真。
    // 这时接受首条，从它的证明往后继续，并如实回报 anchored:false。
    if(!base&&list.length>0&&list[0]?.seq!==1){
      const first=list[0]
      if(!verifyProof(first))return bad(first?.seq??0,'条目证明无效。')
      seq=first.seq;prev=first.proof;start=1
    }
    for(let i=start;i<list.length;i++){
      const e=list[i]
      if(!verifyProof(e))return bad(e?.seq??0,'条目证明无效。')
      if(e.seq!==seq+1||e.prev!==prev)return bad(e.seq,'哈希链断裂：序号或前序证明不符。')
      seq=e.seq;prev=e.proof
    }
    return {ok:true,count:list.length,anchored:Boolean(base)||list[0]?.seq===1,brokenAt:0,reason:''}
  }

  return {roles,grants,can,authorize,grant,revoke,record,audit,exportAudit,verifyProof,verifyChain}
}
