import {normal} from './disk.js'
import {isExpired} from './facts.js'
import {autoTopic} from './recall.js'
import {has} from './lexicon.js'

// 两路融合：词法（rank.search / recall.recall）负责「字面对得上」，语义
// （lib/semantic.js 的 embedding 余弦）负责「换了说法也认得出」。融合不是取平均，
// 它要守三条纪律：
//   1. 精确命中永远在最上面 —— 语义分再高也不能把逐字对上的条目挤下去；
//   2. 低分一律放弃 —— 语义召回最容易产出「看着像、其实无关」的噪声，
//      宁可少给一条，也不往提示词里灌半对口的内容；
//   3. 自动召回比搜索更严格 —— 注入提示词没有人工复核这一步，阈值更高、条数更少。
//
// 另一个不可省的职责是「按传入的可见行重新过滤」：语义索引是落盘快照，可能含已经
// 归档、过期或当前视图里根本不存在的条目；融合阶段只认 rows 这个可见集合，
// 索引里多出来的 id 一律丢掉。

// 余弦区间：低于 FLOOR 视为无关，达到 CEIL 视为满信。bge-small-zh 上无关句对
// 通常落在 0.35~0.5，同主题改写 0.65~0.85，同义句 0.9 以上。
const COS_FLOOR=0.45
const COS_CEIL=0.92

// wl/ws 是词法与语义的权重。词法权重始终更高：语义只能加分、不能翻盘。
// semMin 是「只有语义证据」时的最低置信度；lexMin 是词法相对分（对当批最高分归一）
// 的下限，用来砍掉陪跑的弱命中；drop 是融合总分的放弃线。
export const TUNING={
  // 纯语义余弦下限：主动搜索约 0.558，自动召回基线约 0.732。
  search:{wl:0.6,ws:0.4,semMin:0.23,drop:0.08,lexMin:0.03,limit:8},
  auto:{wl:0.65,ws:0.35,semMin:0.6,drop:0.1,lexMin:0.1,limit:4},
  cosFloor:COS_FLOOR,
  cosCeil:COS_CEIL,
}

const clamp01=x=>x<0?0:x>1?1:x
const round=x=>+x.toFixed(4)
const cosConf=c=>Number.isFinite(c)?clamp01((c-COS_FLOOR)/(COS_CEIL-COS_FLOOR)):0
// 核实档位：verified 2 > unverified 1 > doubted 0，与 rank.js 同口径。
const verifyRank=r=>r?.verified==='verified'?2:r?.verified==='doubted'?0:1
const textOf=v=>typeof v==='string'?v.trim():''
const bodyOf=r=>normal([r?.text,r?.key,r?.source,...(Array.isArray(r?.tags)?r.tags:[])].filter(Boolean).join(' '))

// 仅放宽有对照、明显领先的首条。缺少对照时维持原门槛。
function clearLeader(sem,topic){
  if(sem.size<2||new Set(topic.match(/\p{Script=Han}/gu)).size<6)return null
  let best=null,second=0
  for(const hit of sem.values()){
    if(!best||hit.score>best.score){second=best?.score??0;best=hit}
    else second=Math.max(second,hit.score)
  }
  return best.score>=0.59&&best.score-second>=0.06-1e-9?best:null
}

/** 可见集合：rows 是唯一权威。auto 额外要求仍是 active 且未过期（自动召回不该翻旧账）。 */
function visibleOf(rows,auto){
  const map=new Map()
  if(!Array.isArray(rows))return map
  for(const r of rows){
    if(!r||r.id===undefined||r.id===null)continue
    const id=String(r.id)
    if(auto&&(r.state!=='active'||isExpired(r)))continue
    map.set(id,r)
  }
  return map
}

/** 精确命中：查询（归一化后）逐字出现在正文/键/来源/标签里。单字没有区分度，不算。 */
const isExact=(body,q)=>q.length>=2&&has(body,q)

/**
 * 融合词法结果与语义命中。
 *
 * @param {object[]} rows      当前可见行（唯一权威集合）
 * @param {object[]} lexical   auto=true 传 recall 结构 [{row,score,cues,why}]；
 *                             否则传 search 结构 [{...row,score,reason}]
 * @param {object[]} hits      语义命中 [{row,score}]，score 是余弦，已按降序
 * @param {object}   opts      {limit, auto, query}
 * @returns 与 lexical 同构：auto 为 [{row,score,cues,why}]，否则 [{...row,score,reason}]
 */
export function fuse(rows,lexical,hits,{limit,auto=false,query=''}={}){
  const topic=auto?autoTopic(query):null
  if(auto&&!topic)return []
  const mode=auto?TUNING.auto:TUNING.search
  const visible=visibleOf(rows,auto)
  if(!visible.size)return []
  const q=normal(String(query??''))

  // ── 词法候选 ────────────────────────────────────────────────────────────
  const bodies=new Map()
  const body=id=>{
    if(!bodies.has(id))bodies.set(id,bodyOf(visible.get(id)))
    return bodies.get(id)
  }
  const lex=new Map()
  for(const item of Array.isArray(lexical)?lexical:[]){
    const raw=auto?item?.row:item
    if(!raw||raw.id===undefined||raw.id===null)continue
    const id=String(raw.id)
    if(!visible.has(id))continue
    const score=Number(item?.score)
    if(!Number.isFinite(score))continue
    const prev=lex.get(id)
    // 同一条被词法重复给出时保留高分，但线索要并起来（不去重会把 why 丢掉）。
    if(prev){
      if(score>prev.score)prev.score=score
      for(const c of (Array.isArray(item?.cues)?item.cues:[]))if(!prev.cues.includes(c))prev.cues.push(c)
      prev.why=prev.why||textOf(item?.why??item?.reason)
      continue
    }
    lex.set(id,{
      score,
      cues:Array.isArray(item?.cues)?[...item.cues]:[],
      why:textOf(item?.why??item?.reason),
    })
  }
  let maxLex=0
  for(const l of lex.values())if(l.score>maxLex)maxLex=l.score

  // ── 语义候选：只认可见行，同 id 取最高余弦，非法分数丢弃 ────────────────
  const sem=new Map()
  for(const h of Array.isArray(hits)?hits:[]){
    const src=h?.row??h
    if(!src||src.id===undefined||src.id===null)continue
    const id=String(src.id)
    if(!visible.has(id))continue
    const score=Number(h?.score)
    if(!Number.isFinite(score)||score<=0)continue
    const prev=sem.get(id)
    if(!prev||score>prev.score)sem.set(id,{score,conf:cosConf(score)})
  }

  // ── 合并打分 ────────────────────────────────────────────────────────────
  const leader=auto?clearLeader(sem,topic):null
  const cands=[]
  for(const id of new Set([...lex.keys(),...sem.keys()])){
    const row=visible.get(id)
    const l=lex.get(id),s=sem.get(id)
    const exact=isExact(body(id),q)
    const ratio=l&&maxLex>0?clamp01(l.score/maxLex):0
    // 自动召回要求词法证据也够硬：占比太低的陪跑命中（多半是联想扩出来的）直接放弃。
    if(l&&!exact&&ratio<mode.lexMin)continue
    const lexConf=!l?0:(exact?1:Math.sqrt(ratio))
    const c=s?s.conf:0
    // 纯语义候选即使排第一，也必须达到当前模式的绝对门槛。
    if(!l&&!exact&&c<mode.semMin&&s!==leader)continue
    let score=mode.wl*lexConf+mode.ws*c
    // 精确命中给满信：任何语义组合都压不到它下面。
    if(exact)score=Math.max(1,score)
    if(!exact&&score<mode.drop)continue
    const why=[l?.why,s?`语义 ${s.score.toFixed(2)}`:''].filter(Boolean).join(' · ')
    cands.push({row,score,tier:exact?1:0,cues:l?.cues||[],why})
  }

  // ── 排序：精确优先 → 融合分 → 置顶 → 核实 → 修订时间 → id（末级保证确定性）──
  cands.sort((a,b)=>
    b.tier-a.tier||
    b.score-a.score||
    Number(!!b.row.pin)-Number(!!a.row.pin)||
    verifyRank(b.row)-verifyRank(a.row)||
    String(b.row.updated||'').localeCompare(String(a.row.updated||''))||
    String(a.row.id).localeCompare(String(b.row.id)))

  const cap=Number.isFinite(limit)?Math.min(50,Math.max(1,Math.trunc(limit))):mode.limit
  const out=cands.slice(0,cap)
  return auto
    ?out.map(c=>({row:c.row,score:round(c.score),cues:[...c.cues],why:c.why}))
    :out.map(c=>({...c.row,score:round(c.score),reason:c.why}))
}
