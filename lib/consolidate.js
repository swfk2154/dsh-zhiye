import {Notice,guard,labels,normal,domain} from './disk.js'

// 整理（睡眠）。plan 只读入参、不碰磁盘，产出「建议归档」的方案，永不产生删除动作；
// applyPlan 只通过传入的 store.change 逐条归档 merges[].drop，stale 与 conflicts 只返回、不处理。
// 返回结构遵循 ARCHITECTURE-v2.md 第 3 节；merges[] 额外带 revs（{id: rev}），
// 供 applyPlan 做乐观并发校验：方案生成之后条目若已变化，store.change 会拒绝并记入 failed。

const DAY=86400000
const MAX_CONFLICTS=200   // 冲突报告上限，避免异常输入把结果撑爆
const MAX_PAIRS=200000    // 相似度比较的预算上限
const MAX_KEY=80

const stamp=v=>{
  const t=v instanceof Date?v.getTime():typeof v==='number'?v:typeof v==='string'?Date.parse(v):NaN
  return Number.isFinite(t)?t:NaN
}
const validRev=r=>Number.isSafeInteger(r.rev)&&r.rev>0
const reasonOf=(e)=>e instanceof Notice?e.message:'记忆库不可用，请检查目录、格式或备份。'

// 入参保持原样：每条都规范化成内部副本；缺 id、正文或时间无法解析的行直接跳过，重复 id 只认第一条。
function prepare(rows,today){
  const items=[],seen=new Set()
  for(const r of rows){
    if(!r||typeof r!=='object'||typeof r.id!=='string'||!r.id||seen.has(r.id))continue
    if(typeof r.text!=='string'||(r.track==='daily'&&typeof r.created!=='string'))continue
    const updated=stamp(r.updated),created=stamp(r.created)
    if(!Number.isFinite(updated)||!Number.isFinite(created))continue
    seen.add(r.id)
    const key=typeof r.key==='string'?r.key:''
    items.push({
      id:r.id,state:r.state,pin:r.pin===true,rev:Number.isSafeInteger(r.rev)?r.rev:0,updated,created,
      expired:r.expired===true||(typeof r.expires==='string'&&/^\d{4}-\d\d-\d\d$/.test(r.expires)&&r.expires<today),
      // 同范围与 store 的去重口径一致：track、branch、session、daily 的创建日。
      scope:domain({track:r.track,branch:typeof r.branch==='string'?r.branch:'',session:r.session,created:typeof r.created==='string'?r.created:''}),
      key:key.trim().slice(0,MAX_KEY),keyId:normal(key),text:normal(r.text)
    })
  }
  return items
}

// 保留顺序：未过期优先，其次 updated 最新，再比 rev、created，最后按 id，保证结果与输入顺序无关。
const better=(a,b)=>a.expired!==b.expired?Number(a.expired)-Number(b.expired)
  :a.updated!==b.updated?b.updated-a.updated
  :a.rev!==b.rev?b.rev-a.rev
  :a.created!==b.created?b.created-a.created
  :a.id<b.id?-1:a.id>b.id?1:0

// 同范围同 key 但规范化正文不同：只报告。涉及的条目同时冻结，不进入 merges。
function keyConflicts(items){
  const groups=new Map(),frozen=new Set(),clashing=[],pairs=[]
  for(const r of items){
    if(!r.keyId||(r.state!=='active'&&r.state!=='pending'))continue
    const k=r.scope+':'+r.keyId
    if(!groups.has(k))groups.set(k,[])
    groups.get(k).push(r)
  }
  for(const group of groups.values()){
    group.sort(better)
    if(new Set(group.map(r=>r.text)).size<2)continue
    // 冻结不设上限：即使报告被截断，冲突涉及的条目也不会被建议归档。
    for(const r of group)frozen.add(r.id)
    clashing.push(group)
  }
  // 报告按「组内最新者」排序后生成，截断结果同样与输入顺序无关。
  clashing.sort((x,y)=>better(x[0],y[0]))
  for(const group of clashing){
    for(let i=0;i<group.length&&pairs.length<MAX_CONFLICTS;i++)for(let j=i+1;j<group.length&&pairs.length<MAX_CONFLICTS;j++){
      if(group[i].text!==group[j].text)pairs.push({a:group[i],b:group[j]})
    }
  }
  return {frozen,pairs}
}

// 合并只发生在「同范围且规范化正文完全相同」的已确认条目之间（已覆盖同范围同 key 的多条已确认）；
// keep 取 updated 最新者。置顶条目不进 drop：整理不会悄悄取消任何置顶。
function mergeGroups(items,frozen){
  const groups=new Map(),out=[]
  for(const r of items){
    if(r.state!=='active'||!r.text||frozen.has(r.id)||!validRev(r))continue
    const k=r.scope+'\n'+r.text
    if(!groups.has(k))groups.set(k,[])
    groups.get(k).push(r)
  }
  for(const group of groups.values()){
    if(group.length<2)continue
    group.sort(better)
    const keep=group[0],drop=group.filter(r=>r!==keep&&!r.pin)
    if(!drop.length)continue
    const keyed=Boolean(keep.keyId)&&group.every(r=>r.keyId===keep.keyId)
    out.push({keep,drop,reason:keyed
      ?`同范围同 key「${keep.key}」有 ${group.length} 条已确认，建议归档其中 ${drop.length} 条。`
      :`有 ${group.length} 条规范化正文相同，建议归档其中 ${drop.length} 条。`})
  }
  return out.sort((x,y)=>better(x.keep,y.keep))
}

const tokens=s=>{
  const out=new Set()
  for(const seq of s.match(/\p{Script=Han}+|[\p{Letter}\p{Number}]+/gu)||[]){
    if(!/\p{Script=Han}/u.test(seq)||seq.length===1)out.add(seq)
    else for(let i=1;i<seq.length;i++)out.add(seq.slice(i-1,i+1))
  }
  return out
}
const dice=(a,b)=>{
  let n=0
  for(const t of a)if(b.has(t))n++
  return a.size+b.size?2*n/(a.size+b.size):0
}

// minSimilarity 只用于报告：同范围、规范化正文不同但相似度达标的条目对写进 conflicts，永不合并。
// pool 必须已按 better 排序，所以 i<j 时 i 更新；候选靠倒排索引找，比较次数受预算限制。
function nearDuplicates(pool,minSimilarity,limit){
  const out=[],scopes=new Map()
  let budget=MAX_PAIRS
  for(const r of pool){
    if(!scopes.has(r.scope))scopes.set(r.scope,[])
    scopes.get(r.scope).push(r)
  }
  for(const group of scopes.values()){
    const index=new Map()
    group.forEach((r,i)=>{
      r.tokens=tokens(r.text)
      for(const t of r.tokens){
        if(!index.has(t))index.set(t,[])
        index.get(t).push(i)
      }
    })
    for(let i=0;i<group.length&&budget>0&&out.length<limit;i++){
      const a=group[i],candidates=new Set()
      for(const t of a.tokens)for(const j of index.get(t))if(j>i)candidates.add(j)
      for(const j of [...candidates].sort((x,y)=>x-y)){
        if(budget--<=0||out.length>=limit)break
        const b=group[j]
        if(a.text===b.text||(a.keyId&&a.keyId===b.keyId))continue
        const score=dice(a.tokens,b.tokens)
        if(score>=minSimilarity)out.push({a:a.id,b:b.id,reason:`正文相似度 ${score.toFixed(2)}，疑似重复，请人工核对。`})
      }
    }
  }
  return out
}

export function plan(rows,{now=Date.now(),staleDays=90,minSimilarity}={}){
  guard(Array.isArray(rows),'整理需要条目列表。')
  const at=now instanceof Date?now.getTime():now
  guard(Number.isFinite(at)&&Math.abs(at)<=8.64e15,'时间参数无效。')
  guard(Number.isFinite(staleDays)&&staleDays>=0,'未更新天数需为不小于 0 的数字。')
  guard(minSimilarity===undefined||(Number.isFinite(minSimilarity)&&minSimilarity>0&&minSimilarity<=1),'相似度阈值需在 0 到 1 之间。')
  const items=prepare(rows,new Date(at).toISOString().slice(0,10))
  const {frozen,pairs}=keyConflicts(items)
  const groups=mergeGroups(items,frozen)
  const dropped=new Set(groups.flatMap(g=>g.drop.map(r=>r.id)))
  const conflicts=pairs.slice(0,MAX_CONFLICTS).map(({a,b})=>({
    a:a.id,b:b.id,reason:`同 key「${a.key}」正文不同（${labels[a.state]}与${labels[b.state]}），请人工核对。`
  }))
  if(minSimilarity!==undefined&&conflicts.length<MAX_CONFLICTS){
    const pool=items.filter(r=>(r.state==='active'||r.state==='pending')&&!dropped.has(r.id)).sort(better)
    conflicts.push(...nearDuplicates(pool,minSimilarity,MAX_CONFLICTS-conflicts.length))
  }
  // stale 只看状态、时间和置顶，与 merges、conflicts 无关，可能与 drop 重叠。
  const cutoff=at-staleDays*DAY
  const stale=items.filter(r=>r.state==='active'&&!r.pin&&r.updated<cutoff).sort((a,b)=>a.updated-b.updated||better(a,b))
  return {
    merges:groups.map(({keep,drop,reason})=>({keep:keep.id,drop:drop.map(r=>r.id),reason,revs:Object.fromEntries(drop.map(r=>[r.id,r.rev]))})),
    stale:stale.map(r=>r.id),
    conflicts,
    stats:{scanned:rows.length,duplicates:dropped.size,stale:stale.length}
  }
}

export function applyPlan(store,cwd,plan,options){
  const {source='睡眠整理',sid}=options??{}
  guard(store&&typeof store.change==='function','记忆库不可用，请检查目录、格式或备份。')
  guard(plan&&Array.isArray(plan.merges)&&plan.merges.every(m=>m&&Array.isArray(m.drop)),'整理方案格式不正确，请重新生成。')
  const archived=[],failed=[],done=new Set()
  for(const merge of plan.merges){
    const revs=merge.revs&&typeof merge.revs==='object'?merge.revs:{}
    for(const id of merge.drop){
      if(typeof id!=='string'||!id){failed.push({id:String(id),error:'条目标识无效。'});continue}
      if(done.has(id))continue
      done.add(id)
      const rev=Object.hasOwn(revs,id)?revs[id]:undefined
      if(!Number.isSafeInteger(rev)||rev<=0){failed.push({id,error:'缺少条目版本号，请重新生成整理方案。'});continue}
      try{
        store.change(cwd,{action:'archive',id,rev},source,sid)
        archived.push(id)
      }catch(e){failed.push({id,error:reasonOf(e)})}
    }
  }
  return {archived,failed}
}
