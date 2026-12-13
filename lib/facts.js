// 事实键与替代关系。
//
// 记忆不该只是越堆越多：同一个事实被写两次时，后写的应当顶掉先写的，否则
// 提示词里会同时出现「默认关闭」和「默认开启」，模型只能瞎猜。
//
// 规则刻意保守：
//   · 只有显式写了 key 的条目参与替代，避免误删用户没声明关系的记忆。
//   · 作用域 = track + branch（session 再带 session、daily 再带创建日期），与 disk.js
//     的 identity() 同口径：同一 key 落在不同作用域就是不同事实，不同作用域互不遮蔽。
//   · 只替代仍是 active 且未过期的旧条目；已归档、已过期的不参与，也不会去顶掉有效条目。
//     历史仍可显式读取（history=true 原样返回全部）。
//   · 已核实的结论优先：未核实或存疑的推断再新，也顶不掉已核实的事实。
//   · 同档位再比 updated、rev，最后用 id 兜底，同一批数据无论传入顺序如何结果都一致。

const normKey=r=>String(r?.key??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
const asText=v=>(v===undefined||v===null)?'':String(v)

// 过期判定：优先用行上已经算好的 expired；调用方给原始行时按 expires 现场判，避免漏装饰。
export const isExpired=r=>{
  if(r?.expired===true)return true
  const d=typeof r?.expires==='string'?r.expires:''
  return /^\d{4}-\d\d-\d\d$/.test(d)&&d<new Date().toISOString().slice(0,10)
}

// 事实作用域：同一作用域里的同 key 才是同一条事实的不同修订。
const scopeOf=r=>{
  const track=asText(r?.track)||'project'
  const branch=asText(r?.branch)
  const inner=track==='session'?asText(r?.session):track==='daily'?asText(r?.created).slice(0,10):''
  return track+'\u0000'+branch+'\u0000'+inner
}

// 核实档位：verified 已核对 2 > unverified 未核对 1 > doubted 存疑 0。
const verifyRank=r=>r?.verified==='verified'?2:r?.verified==='doubted'?0:1

// 胜者排序：核实档位 → 修订时间 → 修订号 → id。最后一级让平局也稳定，不依赖传入顺序。
const better=(a,b)=>
  verifyRank(b)-verifyRank(a)||
  asText(b.updated).localeCompare(asText(a.updated))||
  (Number(b.rev)||0)-(Number(a.rev)||0)||
  asText(a.id).localeCompare(asText(b.id))

/** 被更新修订顶替的条目 id 集合。 */
export function supersededIds(rows){
  const groups=new Map()
  for(const r of rows||[]){
    if(!r||typeof r.id!=='string'||!r.id)continue
    const k=normKey(r)
    if(!k||r.state!=='active'||isExpired(r))continue
    const slot=scopeOf(r)+'\u0000'+k
    if(!groups.has(slot))groups.set(slot,[])
    groups.get(slot).push(r)
  }
  const out=new Set()
  for(const list of groups.values()){
    if(list.length<2)continue
    const sorted=[...list].sort(better)
    for(const r of sorted.slice(1))out.add(r.id)
  }
  return out
}

/** 以最新修订为准的条目视图；history=true 时原样返回。 */
export function live(rows,{history=false}={}){
  if(history)return [...(rows||[])]
  const dead=supersededIds(rows)
  return (rows||[]).filter(r=>!dead.has(r.id))
}
