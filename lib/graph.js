import {normal,guard} from './disk.js'
import {tokenize} from './lexicon.js'

// 切词规则与检索端共用 lexicon.js：汉字段切相邻二字组合，其他字母数字串整段保留。
// 单字在跨条比较时没有区分度，由下方调用方过滤。
const KEY_WEIGHT=10,TAG_WEIGHT=3,TAG_CAP=9,TEXT_MIN=2,TEXT_CAP=5
// A large, wordy partition can relate nearly every row with every other one. These
// caps keep buildGraph and its callers bounded; ordinary partitions never reach them.
const MAX_WORK=100000,MAX_EDGES=20000
// A deep walk over a dense graph fans out badly; keeping the best candidates per
// level bounds neighbors() without changing the answer on ordinary graphs.
const FRONTIER=256
const asc=(a,b)=>a<b?-1:a>b?1:0
const strings=v=>Array.isArray(v)?v.filter(x=>typeof x==='string'):[]
const text=v=>typeof v==='string'?v:''
const day=()=>new Date().toISOString().slice(0,10)
// Rows normally arrive decorated with `expired`; recompute it from `expires` when a
// caller hands over raw rows, so an expired fact can never slip into an edge.
const expired=r=>typeof r.expired==='boolean'?r.expired:Boolean(r.expires&&r.expires<day())
const usable=r=>r.state==='active'&&!expired(r)

export function buildGraph(rows){
  guard(Array.isArray(rows),'关联图需要记忆条目数组。')
  const nodes=[],index=new Map(),seen=[]
  for(const r of rows){
    guard(r&&typeof r==='object'&&typeof r.id==='string'&&r.id,'记忆条目缺少编号，无法建立关联图。')
    if(index.has(r.id))continue
    index.set(r.id,nodes.length)
    seen.push(r)
    nodes.push({id:r.id,track:text(r.track),state:text(r.state),pin:Boolean(r.pin),key:text(r.key),tags:strings(r.tags),weight:0})
  }
  // Every row becomes a node so callers can still look it up by id; only eligible
  // rows take part in edges, which leaves the rest isolated with weight 0.
  const pool=[]
  for(const r of seen){
    if(!usable(r))continue
    const tokens=[...new Set(tokenize(normal(text(r.text))).filter(t=>t.length>1))]
    pool.push({id:r.id,key:normal(text(r.key)),tags:[...new Set(strings(r.tags).map(normal).filter(Boolean))],tokens,set:new Set(tokens)})
  }
  const n=pool.length||1
  // Three inverted indexes keep the scan near-linear: a pair is only touched when
  // the two rows really share a key, a tag or an adjacent-character pair.
  const byKey=new Map(),byTag=new Map(),byToken=new Map()
  const post=(map,key,i)=>{if(!key)return;const ids=map.get(key);if(ids)ids.push(i);else map.set(key,[i])}
  pool.forEach((p,i)=>{
    post(byKey,p.key,i)
    for(const t of p.tags)post(byTag,t,i)
    for(const t of p.tokens)post(byToken,t,i)
  })
  const pairs=new Map()
  // Walking every posting list goes quadratic. Cap the work: keys and tags are
  // scanned first, so the strongest links survive and the weakest text-only links
  // are the ones dropped.
  let work=MAX_WORK
  const each=(ids,fn)=>{
    for(let a=0;a<ids.length;a++)for(let b=a+1;b<ids.length;b++){
      if(work--<=0)return
      fn(ids[a],ids[b])
    }
  }
  const slot=(i,j)=>{const k=i<j?i*n+j:j*n+i;let p=pairs.get(k);if(!p)pairs.set(k,p={key:'',tags:[],hits:0});return p}
  for(const [key,ids] of byKey)each(ids,(i,j)=>{slot(i,j).key=key})
  for(const [tag,ids] of byTag)each(ids,(i,j)=>{slot(i,j).tags.push(tag)})
  for(const [,ids] of byToken)each(ids,(i,j)=>{slot(i,j).hits++})
  const edges=[]
  for(const [k,p] of pairs){
    const a=pool[Math.floor(k/n)],b=pool[k%n]
    const tags=p.tags.sort(asc)
    const shared=p.hits>=TEXT_MIN?a.tokens.filter(t=>b.set.has(t)).sort(asc).slice(0,TEXT_CAP):[]
    const weight=(p.key?KEY_WEIGHT:0)+Math.min(tags.length,TAG_CAP/TAG_WEIGHT)*TAG_WEIGHT+shared.length
    // One shared adjacent-character pair on its own is noise, not a relation.
    if(!weight)continue
    const reasons=[]
    if(p.key)reasons.push('同 key '+p.key)
    if(tags.length)reasons.push('共享标签 '+tags.join('、'))
    if(shared.length)reasons.push('相邻字 '+shared.join('、'))
    // Undirected edge, stored once with the smaller id first so the graph does not
    // depend on the order rows came in.
    const [from,to]=a.id<b.id?[a.id,b.id]:[b.id,a.id]
    edges.push({from,to,weight,reasons})
  }
  edges.sort((x,y)=>y.weight-x.weight||asc(x.from,y.from)||asc(x.to,y.to))
  if(edges.length>MAX_EDGES)edges.length=MAX_EDGES
  // Node weight is the strength of the links that survived, so the graph stays
  // consistent with its own edge list.
  for(const e of edges){nodes[index.get(e.from)].weight+=e.weight;nodes[index.get(e.to)].weight+=e.weight}
  return {nodes,edges}
}

// Edges are undirected; ignore anything that points outside the node set and
// collapse repeated pairs to their strongest weight.
function adjacency(graph){
  const adj=new Map()
  for(const n of graph.nodes)if(n&&typeof n.id==='string'&&!adj.has(n.id))adj.set(n.id,[])
  for(const e of graph.edges){
    if(!e||e.from===e.to||!(e.weight>0)||!adj.has(e.from)||!adj.has(e.to))continue
    for(const [a,b] of [[e.from,e.to],[e.to,e.from]]){
      const found=adj.get(a).find(x=>x.to===b)
      if(found)found.weight=Math.max(found.weight,e.weight)
      else adj.get(a).push({to:b,weight:e.weight})
    }
  }
  return adj
}
const shape=g=>g&&Array.isArray(g.nodes)&&Array.isArray(g.edges)
const cmpPath=(a,b)=>{
  for(let i=0;i<Math.min(a.length,b.length);i++)if(a[i]!==b[i])return asc(a[i],b[i])
  return a.length-b.length
}
// Highest summed weight first, then the shorter route, then a stable id order.
const stronger=(a,b)=>b.weight-a.weight||a.hops-b.hops||cmpPath(a.path,b.path)

export function neighbors(graph,id,{depth=1,limit=10}={}){
  guard(shape(graph),'关联图格式不正确。')
  guard(typeof id==='string'&&id,'需要记忆条目编号。')
  guard(Number.isInteger(depth)&&depth>=0,'关联深度必须是不小于 0 的整数。')
  guard(Number.isInteger(limit)&&limit>=0,'关联数量上限必须是不小于 0 的整数。')
  const adj=adjacency(graph)
  if(!depth||!limit||!adj.has(id))return []
  // Level-by-level relaxation over simple paths: a later level may still find a
  // heavier route to a node reached earlier, so nothing is finalised early.
  const best=new Map([[id,{weight:0,path:[id],hops:0}]])
  let frontier=[id]
  for(let hop=1;hop<=depth&&frontier.length;hop++){
    const next=new Set()
    for(const from of frontier){
      const base=best.get(from)
      for(const e of adj.get(from)){
        if(base.path.includes(e.to))continue
        const candidate={weight:base.weight+e.weight,path:[...base.path,e.to],hops:hop}
        const known=best.get(e.to)
        if(known&&stronger(candidate,known)>=0)continue
        best.set(e.to,candidate)
        next.add(e.to)
      }
    }
    frontier=[...next].map(k=>best.get(k)).sort(stronger).slice(0,FRONTIER).map(c=>c.path[c.path.length-1])
  }
  return [...best].filter(([key])=>key!==id)
    .map(([key,v])=>({id:key,weight:v.weight,path:v.path}))
    .sort((x,y)=>y.weight-x.weight||x.path.length-y.path.length||asc(x.id,y.id))
    .slice(0,limit)
}

// Activation falls off on every hop, so the strongest candidate can be settled
// the moment it leaves the queue: no later route can beat it.
const hotter=(a,b)=>b.score-a.score||a.hops-b.hops||asc(a.id,b.id)
export function spread(rows,seedIds,{limit=6,depth=2,decay=0.6}={}){
  guard(Array.isArray(seedIds),'扩散起点必须是编号数组。')
  guard(Number.isInteger(limit)&&limit>=0,'扩散数量上限必须是不小于 0 的整数。')
  guard(Number.isInteger(depth)&&depth>=0,'扩散深度必须是不小于 0 的整数。')
  guard(typeof decay==='number'&&decay>0&&decay<=1,'衰减系数必须大于 0 且不超过 1。')
  const graph=buildGraph(rows),adj=adjacency(graph)
  const seeds=[...new Set(seedIds.filter(s=>typeof s==='string'&&adj.has(s)))]
  const best=new Map(seeds.map(s=>[s,{id:s,score:1,via:'',hops:0}]))
  const done=new Set(),heap=[]
  const push=item=>{
    heap.push(item)
    let i=heap.length-1
    while(i>0){
      const up=(i-1)>>1
      if(hotter(heap[up],heap[i])>=0)break
      ;[heap[up],heap[i]]=[heap[i],heap[up]]
      i=up
    }
  }
  const pop=()=>{
    const top=heap[0],last=heap.pop()
    if(heap.length){
      heap[0]=last
      let i=0
      for(;;){
        const l=2*i+1,r=l+1
        let m=i
        if(l<heap.length&&hotter(heap[l],heap[m])>0)m=l
        if(r<heap.length&&hotter(heap[r],heap[m])>0)m=r
        if(m===i)break
        ;[heap[m],heap[i]]=[heap[i],heap[m]]
        i=m
      }
    }
    return top
  }
  for(const s of seeds)push(best.get(s))
  while(heap.length){
    const cur=pop()
    if(done.has(cur.id))continue
    done.add(cur.id)
    if(cur.hops>=depth)continue
    for(const e of adj.get(cur.id)){
      if(done.has(e.to))continue
      // An edge of weight 10 (same key) passes half of the activation; the
      // strongest possible edge passes about 0.7.
      const score=cur.score*decay*(e.weight/(e.weight+KEY_WEIGHT))
      const known=best.get(e.to)
      if(known&&known.score>=score)continue
      const entry={id:e.to,score,via:cur.id,hops:cur.hops+1}
      best.set(e.to,entry)
      push(entry)
    }
  }
  const seeded=new Set(seeds)
  return [...best].filter(([key])=>!seeded.has(key))
    .map(([,v])=>v).sort(hotter).slice(0,limit)
    .map(({id,score,via})=>({id,score:+score.toFixed(4),via}))
}

export function clusters(graph){
  guard(shape(graph),'关联图格式不正确。')
  const parent=new Map()
  for(const n of graph.nodes)if(n&&typeof n.id==='string'&&!parent.has(n.id))parent.set(n.id,n.id)
  const find=x=>{
    let root=x
    while(parent.has(root)&&parent.get(root)!==root)root=parent.get(root)
    while(parent.has(x)&&parent.get(x)!==root){const up=parent.get(x);parent.set(x,root);x=up}
    return root
  }
  for(const e of graph.edges){
    // Same rule as adjacency(): an edge without positive weight links nothing.
    if(!e||!(e.weight>0)||!parent.has(e.from)||!parent.has(e.to))continue
    const a=find(e.from),b=find(e.to)
    // Ids are strings: compare them directly, Math.max/min would turn them into NaN.
    if(a!==b)parent.set(a<b?b:a,a<b?a:b)
  }
  const groups=new Map()
  for(const id of parent.keys()){
    const root=find(id)
    if(groups.has(root))groups.get(root).push(id)
    else groups.set(root,[id])
  }
  return [...groups.values()].map(ids=>ids.sort(asc)).sort((a,b)=>b.length-a.length||asc(a[0],b[0]))
}
