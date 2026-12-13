import fs from 'node:fs'
import {join} from 'node:path'
import {guard,labels,normal} from './disk.js'
import {buildContext} from './recall.js'

// 体检只读：读传入的行、设置、日志统计和锁目录，不写任何文件，也不改动传入的对象。
// 过期、置顶占用都按 now 重新计算，不依赖行上已有的 expired 字段。

export const LIMITS=Object.freeze({
  pendingWarn:20,           // 待确认超过 20 条提醒
  pinBase:60,               // 与 store.js 的置顶预算算法一致：抬头 60 字符，每条另加一行
  pinBudget:2400,
  pinWarnRatio:0.8,
  duplicateSimilarity:0.85, // 词元 Dice 相似度，按百分数取整比较
  duplicateCompareMax:2000, // 超过这个条数只比对最近更新的 2000 条
  staleDays:90,
  journalWarnBytes:6*1024*1024,
  journalHardBytes:8*1024*1024,
})

const DAY=86400000
const SWITCHES=[['autoAccept','AI 自主入库'],['autoRecall','自动召回'],['capture','自动采集']]
const pct=(n,d)=>(100*n/d).toFixed(1)
const mb=bytes=>(bytes/1048576).toFixed(2)
const whole=ms=>Math.floor(ms/DAY)
const parse=v=>typeof v==='string'?Date.parse(v):NaN
const clip=(s,n=24)=>{const t=String(s).replace(/\s+/g,' ').trim();return t.length>n?t.slice(0,n)+'…':t}
const shown=v=>v===undefined?'undefined':v===null?'null':typeof v==='string'?'「'+clip(v,20)+'」':typeof v
const check=(id,level,title,detail)=>({id,level,title,detail})

// 与 disk.js 的 identity 相同，但行缺字段时不抛错。
const slotOf=r=>JSON.stringify([r.track??'',r.branch??'',r.track==='session'?r.session??'':r.track==='daily'?String(r.created??'').slice(0,10):''])+':'+normal(String(r.key))
// 与 store.js 的 serialize 相同：置顶预算按这行 JSON 的长度计。
const pinLine=r=>JSON.stringify({id:r.id,track:r.track,text:r.text,verify:r.verified||'unverified'})

// 与 rank.js 的分词一致：汉字取相邻两字，西文和数字取整词。
function tokens(s){
  const out=[]
  for(const seq of s.match(/\p{Script=Han}+|[\p{Letter}\p{Number}]+/gu)||[]){
    if(!/\p{Script=Han}/u.test(seq)||seq.length===1)out.push(seq)
    else for(let i=1;i<seq.length;i++)out.push(seq.slice(i-1,i+1))
  }
  return out
}

// 两条记忆的词元重合度；到不了阈值就提前返回 0。
function overlap(a,b,need){
  const [small,large]=a.size<=b.size?[a,b]:[b,a]
  const size=a.size+b.size
  const target=Math.ceil(need*size/200)
  let c=0,k=0
  for(const t of small){
    if(large.has(t))c++
    if(c+small.size-++k<target)return 0
  }
  return 2*c*100>=need*size?2*c/size:0
}

function findDuplicates(rows){
  const items=[]
  for(const r of rows){
    if(r.state==='archived'||typeof r.text!=='string')continue
    const set=new Set(tokens(normal(r.text)))
    if(set.size)items.push({r,set,digits:new Set([...set].filter(t=>/[0-9]/.test(t)))})
  }
  items.sort((a,b)=>(parse(b.r.updated)||0)-(parse(a.r.updated)||0))
  const pool=items.slice(0,LIMITS.duplicateCompareMax)
  const need=Math.round(LIMITS.duplicateSimilarity*100)
  const pairs=[]
  for(let i=0;i<pool.length;i++){
    for(let j=i+1;j<pool.length;j++){
      const a=pool[i].set,b=pool[j].set
      // 相似度到不了阈值的，先按词元数量排除，再逐对比较。
      if((200-need)*Math.min(a.size,b.size)<need*Math.max(a.size,b.size))continue
      // 数字不同就是不同的取值（端口、版本、日期），不是重复。
      const da=pool[i].digits,db=pool[j].digits
      if(da.size&&db.size&&(da.size!==db.size||[...da].some(t=>!db.has(t))))continue
      const sim=overlap(a,b,need)
      if(sim)pairs.push({i,j,sim})
    }
  }
  const parent=pool.map((_,i)=>i)
  const root=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i]}return i}
  for(const {i,j} of pairs){const a=root(i),b=root(j);if(a!==b)parent[Math.max(a,b)]=Math.min(a,b)}
  const groups=new Set(),touched=new Set()
  for(const {i,j} of pairs){groups.add(root(i));touched.add(i);touched.add(j)}
  const examples=[...pairs].sort((x,y)=>y.sim-x.sim).slice(0,3).map(e=>({sim:e.sim,a:pool[e.i].r.text,b:pool[e.j].r.text}))
  return {total:items.length,compared:pool.length,groups:groups.size,rows:touched.size,examples}
}

function lockCheck(lockPath,t){
  const path=String(lockPath)
  const say=(level,detail,status)=>({check:check('lock',level,'锁目录残留',detail),status})
  if(!lockPath)return say('warn','未提供锁路径（收到 '+shown(lockPath)+'），本次检查了 0 个锁路径。','unchecked')
  let st
  try{st=fs.lstatSync(lockPath)}catch(e){
    if(e.code==='ENOENT')return say('ok','锁目录不存在，残留 0 处（检查路径：'+path+'）。','none')
    return say('warn','锁路径无法读取（'+(e.code||'未知错误')+'），锁残留未确认，本次检查了 0 个锁路径：'+path+'。','unchecked')
  }
  const age=Math.max(0,t-st.mtimeMs)/1000
  if(!st.isDirectory())return say('bad','锁路径存在但不是目录（'+(st.isFile()?'普通文件，'+st.size+' 字节':'其他类型')+'），写入会被阻塞，请删除该路径：'+path+'。','blocked')
  let files
  try{files=fs.readdirSync(lockPath)}catch(e){
    return say('warn','锁目录无法列出（'+(e.code||'未知错误')+'），锁残留未确认：'+path+'。','unchecked')
  }
  if(!files.length)return say('warn','锁目录残留：目录已存在 '+age.toFixed(1)+' 秒且没有 owner 标记（0 个文件），路径：'+path+'。','residual')
  if(files.length>1)return say('bad','锁目录里有 '+files.length+' 个文件（'+files.slice(0,3).map(f=>clip(f,40)).join('、')+(files.length>3?' 等':'')+'），写入会被阻塞，请手动删除整个锁目录：'+path+'。','blocked')
  const [marker]=files
  let pid=NaN
  if(marker==='owner'){
    // 旧版锁用一个固定文件记录进程号和时间。
    try{pid=Number(fs.readFileSync(join(lockPath,marker),'utf8').trim().split(/\s+/)[0])}catch{}
  }else{
    const match=/^owner-(\d+)-[a-f0-9-]{36}$/.exec(marker)
    if(!match)return say('bad','锁目录里的标记「'+clip(marker,40)+'」不是 owner 格式（共 1 个文件），写入会被一直阻塞，请手动删除锁目录：'+path+'。','blocked')
    pid=Number(match[1])
  }
  if(Number.isInteger(pid)&&pid>0&&pid<=0x7fffffff){
    let dead=false
    try{process.kill(pid,0)}catch(e){dead=e.code==='ESRCH'}
    if(!dead)return say('ok','锁目录有 owner：进程 '+pid+' 正在运行，属于正常写入（锁已存在 '+age.toFixed(1)+' 秒）。','active')
    return say('warn','锁目录残留：owner 进程 '+pid+' 已不存在，锁已存在 '+age.toFixed(1)+' 秒，下次写入会自动清理（路径：'+path+'）。','residual')
  }
  return say('warn','锁目录残留：owner 标记里的进程号无效，锁已存在 '+age.toFixed(1)+' 秒，超过 2 秒后下次写入会自动清理（路径：'+path+'）。','residual')
}

export function inspect({rows,journalStats,settings,lockPath,now,version}={}){
  guard(Array.isArray(rows),'体检需要记忆列表。')
  const t=now===undefined?Date.now():now instanceof Date?now.getTime():typeof now==='number'?now:typeof now==='string'?Date.parse(now):NaN
  guard(Number.isFinite(t)&&Math.abs(t)<=8.64e15,'体检时间无效。')
  guard(settings==null||(typeof settings==='object'&&!Array.isArray(settings)),'设置格式不正确。')
  guard(journalStats==null||(typeof journalStats==='object'&&Number.isFinite(journalStats.bytes)&&journalStats.bytes>=0),'日志统计需要非负的字节数。')
  guard(lockPath==null||(typeof lockPath==='string'&&lockPath.length>0),'锁路径无效。')

  const today=new Date(t).toISOString().slice(0,10)
  const gone=r=>Boolean(r.expires)&&String(r.expires)<today
  const count={pending:0,active:0,archived:0}
  const expired={pending:0,active:0}
  let expiredSince='',overdue=0,overdueKnown=false
  let pinCost=LIMITS.pinBase,pinned=0,pinnedExpired=0
  let keyed=0,oldestPending=Infinity
  const slots=new Map()
  for(const r of rows){
    guard(r&&typeof r==='object'&&Object.hasOwn(labels,r.state),'记忆条目格式不正确。')
    count[r.state]++
    const isGone=gone(r)
    if(isGone&&r.state!=='archived'){
      expired[r.state]++
      if(!expiredSince||String(r.expires)<expiredSince)expiredSince=String(r.expires)
      const due=parse(r.expires)
      if(Number.isFinite(due)&&(!overdueKnown||t-due>overdue)){overdue=t-due;overdueKnown=true}
    }
    if(r.state==='active'&&r.pin){
      if(isGone)pinnedExpired++
      else{pinned++;pinCost+=pinLine(r).length+1}
    }
    if(r.state==='pending'){
      const created=parse(r.created)
      if(Number.isFinite(created))oldestPending=Math.min(oldestPending,created)
    }
    if(r.state!=='archived'&&typeof r.key==='string'&&r.key.trim()){
      keyed++
      const slot=slotOf(r),group=slots.get(slot)
      if(group)group.rows.push(r)
      else slots.set(slot,{key:r.key.trim(),rows:[r]})
    }
  }
  const multi=[...slots.values()].filter(g=>g.rows.length>1).sort((a,b)=>b.rows.length-a.rows.length)

  let stale=0,unpinned=0,oldest=0
  for(const r of rows){
    if(r.state!=='active'||r.pin)continue
    const updated=parse(r.updated)
    if(!Number.isFinite(updated))continue
    unpinned++
    if(t-updated>oldest)oldest=t-updated
    if(t-updated>LIMITS.staleDays*DAY)stale++
  }

  const live=count.pending+count.active
  const all=rows.length
  const share=n=>all?pct(n,all)+'%':'0.0%'
  const waited=Number.isFinite(oldestPending)?'，最早一条已等待 '+whole(Math.max(0,t-oldestPending))+' 天':''

  const pending=count.pending>LIMITS.pendingWarn
    ?check('pending','warn','待确认积压','待确认 '+count.pending+' 条，超过提醒线 '+LIMITS.pendingWarn+' 条（占全部 '+all+' 条的 '+share(count.pending)+'）'+waited+'。')
    :check('pending','ok','待确认积压','待确认 '+count.pending+' 条，未超过提醒线 '+LIMITS.pendingWarn+' 条（占全部 '+all+' 条的 '+share(count.pending)+'）'+waited+'。')

  const expiredTotal=expired.pending+expired.active
  const expiredCheck=expiredTotal
    ?check('expired','warn','过期未处理','过期未处理 '+expiredTotal+' 条：已确认 '+expired.active+' 条、待确认 '+expired.pending+' 条（最早到期 '+clip(expiredSince,10)+(overdueKnown?'，最久已过期 '+whole(overdue)+' 天':'')+'）。')
    :check('expired','ok','过期未处理','过期未处理 0 条（未归档 '+live+' 条：已确认 '+count.active+' 条、待确认 '+count.pending+' 条）。')

  const pinHead='置顶 '+pinned+' 条，占用 '+pinCost+'／'+LIMITS.pinBudget+' 字符（'+pct(pinCost,LIMITS.pinBudget)+'%）'+(pinnedExpired?'，另有 '+pinnedExpired+' 条置顶已过期不计入':'')
  const pin=pinCost>LIMITS.pinBudget
    ?check('pin','bad','置顶预算',pinHead+'，已超出预算 '+(pinCost-LIMITS.pinBudget)+' 字符，新置顶会被拒绝，请先取消部分置顶。')
    :pinCost/LIMITS.pinBudget>LIMITS.pinWarnRatio
      ?check('pin','warn','置顶预算',pinHead+'，超过提醒线 '+pct(LIMITS.pinWarnRatio,1)+'%，剩余 '+(LIMITS.pinBudget-pinCost)+' 字符。')
      :check('pin','ok','置顶预算',pinHead+'，提醒线 '+pct(LIMITS.pinWarnRatio,1)+'%，剩余 '+(LIMITS.pinBudget-pinCost)+' 字符。')

  const multiRows=multi.reduce((n,g)=>n+g.rows.length,0)
  const multiKey=multi.length
    ?check('multi-key','warn','同 key 多值','同 key 多值 '+multi.length+' 组，涉及 '+multiRows+' 条记忆：'+multi.slice(0,3).map(g=>'「'+clip(g.key,40)+'」（'+g.rows.length+' 条：已确认 '+g.rows.filter(r=>r.state==='active').length+'、待确认 '+g.rows.filter(r=>r.state==='pending').length+'）').join('、')+(multi.length>3?' 等':'')+'。')
    :check('multi-key','ok','同 key 多值','同 key 多值 0 组（带 key 的未归档记忆 '+keyed+' 条，事实键 '+slots.size+' 个）。')

  const dup=findDuplicates(rows)
  const dupScope='相似度阈值 '+Math.round(LIMITS.duplicateSimilarity*100)+'%，已比对'+(dup.total>dup.compared?'最近更新的 '+dup.compared+'／'+dup.total+' 条':' '+dup.compared+' 条')+'未归档记忆'
  const duplicates=dup.groups
    ?check('duplicates','warn','疑似重复','疑似重复 '+dup.groups+' 组，涉及 '+dup.rows+' 条记忆（'+dupScope+'）：'+dup.examples.map(e=>'「'+clip(e.a)+'」与「'+clip(e.b)+'」（'+Math.round(e.sim*100)+'%）').join('；')+'。')
    :check('duplicates','ok','疑似重复','疑似重复 0 组（'+dupScope+'）。')

  const staleCheck=stale
    ?check('stale','warn','长期未更新','长期未更新 '+stale+' 条：已确认且未置顶的记忆超过 '+LIMITS.staleDays+' 天未更新（占未置顶已确认 '+unpinned+' 条的 '+(unpinned?pct(stale,unpinned):'0.0')+'%），最久 '+whole(oldest)+' 天。')
    :check('stale','ok','长期未更新','长期未更新 0 条（未置顶的已确认记忆 '+unpinned+' 条'+(unpinned?'，最久未更新 '+whole(oldest)+' 天':'')+'，提醒线 '+LIMITS.staleDays+' 天）。')

  let journal
  if(journalStats==null){
    journal=check('journal','warn','日志体积','未提供日志统计（收到 '+shown(journalStats)+'），日志体积未检查，本次按 0 字节计。')
  }else{
    const bytes=journalStats.bytes
    const sessions=Number.isFinite(journalStats.sessions)?journalStats.sessions:0
    const turns=Number.isFinite(journalStats.turns)?journalStats.turns:0
    const tail='，共 '+sessions+' 个会话、'+turns+' 轮对话。'
    journal=bytes>LIMITS.journalHardBytes
      ?check('journal','bad','日志体积','对话日志 '+mb(bytes)+' MB，已超过硬上限 '+mb(LIMITS.journalHardBytes)+' MB（提醒线 '+mb(LIMITS.journalWarnBytes)+' MB）'+tail)
      :bytes>LIMITS.journalWarnBytes
        ?check('journal','warn','日志体积','对话日志 '+mb(bytes)+' MB，超过提醒线 '+mb(LIMITS.journalWarnBytes)+' MB（硬上限 '+mb(LIMITS.journalHardBytes)+' MB）'+tail)
        :check('journal','ok','日志体积','对话日志 '+mb(bytes)+' MB，未超过提醒线 '+mb(LIMITS.journalWarnBytes)+' MB'+tail)
  }

  const lock=lockCheck(lockPath,t)

  let switches
  const off=SWITCHES.filter(([k])=>settings?.[k]===false)
  if(settings==null){
    switches=check('switches','warn','自动开关','未提供设置（收到 '+shown(settings)+'），自动开关未检查，本次按 '+SWITCHES.length+' 项默认全开计。')
  }else{
    const list=SWITCHES.map(([k,name])=>name+' '+(settings[k]===false?'关':'开')).join('、')
    // 注入体检：用与真实提示相同的构造器算一遍本轮会带多少字，方便定位「回答里复述记忆」这类问题。
    let injectNote=''
    try {
      // 体检拿到的行可能缺可选字段，补默认值后再估，避免把「字段缺失」误报成「无法估算」。
      const safe=rows.map(r=>({expires:'',tags:[],updated:'',state:'pending',...r}))
      const injected=buildContext({rows:safe,query:'',settings})
      const mode='（index '+(settings.index===false?'关':'开')+'、pinInject '+(settings.pinInject===true?'开':'关')+'）'
      injectNote=injected
        ? (settings.index===false&&settings.pinInject!==true
            ? '｜本轮仅注入约 '+injected.length+' 字符的使用约束'+mode+'，不含任何记忆条目；模型只在调用 zhiye 时读取记忆。'
            : '｜本轮注入约 '+injected.length+' 字符'+mode+'，模型每次回答都会看到这部分；若回答里复述记忆原文，把 index 关掉即可。')
        : '｜当前不注入任何记忆块，模型只在调用 zhiye 时读取。'
    } catch (e) { injectNote='｜注入量无法估算（'+String(e&&e.message?e.message:e).slice(0,80)+'）。' }
    switches=settings.autoAccept===false&&settings.autoRecall===false
      ?check('switches','warn','自动开关','自动入库与自动召回同时关闭：'+list+'（'+SWITCHES.length+' 项设置中关闭 '+off.length+' 项），记忆不会自动写入，也不会自动引用。'+injectNote)
      :check('switches','ok','自动开关','自动入库与自动召回未同时关闭：'+list+'（'+SWITCHES.length+' 项设置中关闭 '+off.length+' 项）。'+injectNote)
  }

  const ver=typeof version==='string'?version.trim():''
  const versionCheck=(ver||(typeof version==='number'&&Number.isFinite(version)))
    ?check('version','ok','版本号','版本号 '+String(version).trim()+' 已记录（'+String(version).trim().length+' 个字符）。')
    :check('version','warn','版本号','版本号缺失（收到 '+shown(version)+'，有效字符 '+ver.length+' 个），无法判断记忆库版本。')

  const checks=[pending,expiredCheck,pin,multiKey,duplicates,staleCheck,journal,lock.check,switches,versionCheck]
  const warn=checks.filter(c=>c.level==='warn').length
  const bad=checks.filter(c=>c.level==='bad').length
  return {
    ok:warn+bad===0,
    checks,
    stats:{
      at:new Date(t).toISOString(),
      rows:all,pending:count.pending,active:count.active,archived:count.archived,
      expired:expiredTotal,pinned,pinCost,pinBudget:LIMITS.pinBudget,
      keyed,keys:slots.size,multiKeyGroups:multi.length,multiKeyRows:multiRows,
      compared:dup.compared,duplicateGroups:dup.groups,duplicateRows:dup.rows,
      stale,staleDays:LIMITS.staleDays,
      journalBytes:journalStats?journalStats.bytes:null,
      journalSessions:journalStats&&Number.isFinite(journalStats.sessions)?journalStats.sessions:null,
      journalTurns:journalStats&&Number.isFinite(journalStats.turns)?journalStats.turns:null,
      lock:lock.status,
      autoOff:off.length,
      version:ver||(typeof version==='number'&&Number.isFinite(version)?String(version):null),
      warn,bad,
    },
  }
}
