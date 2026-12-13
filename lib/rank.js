import {normal,guard} from './disk.js'
import {tokenize,has,groupsOf,aliasesOf,contentOf} from './lexicon.js'
import {live} from './facts.js'

// Explicit synonyms stay inspectable. Never expand a query into unrelated recent entries.
// 词族数据集中在 lexicon.js，这里只负责检索打分。
const body=r=>normal([r.text,r.key,r.source,...(r.tags||[])].filter(Boolean).join(' '))
// 过期判定：优先用行上已算好的 expired；拿到原始行时按 expires 现场判，与 facts.js 同口径。
const isExpired=r=>{
  if(r?.expired===true)return true
  const d=typeof r?.expires==='string'?r.expires:''
  return /^\d{4}-\d\d-\d\d$/.test(d)&&d<new Date().toISOString().slice(0,10)
}
// 核实档位：verified 已核对 2 > unverified 1 > doubted 存疑 0。
const verifyRank=r=>r?.verified==='verified'?2:r?.verified==='doubted'?0:1
// 同等相关时已核实的结论优先：只挪动分数贴得很近的名次，不跨主题抢位。
const VERIFY_BONUS=0.3
const byRank=(a,b)=>b.score-a.score||Number(!!b.pin)-Number(!!a.pin)||
  verifyRank(b)-verifyRank(a)||String(b.updated).localeCompare(String(a.updated))
// 同义词若出现在超过这个比例的条目里，就不再是有效区分，不能单凭它命中。
const SYN_MAX_SHARE=0.3
// 去掉首尾标点再比字面：带问号、引号、括号的整句不该因为多一个符号就匹配不上。
const EDGE=/^[\s。，、；：？！…—·?!.,;:"'“”‘’（）【】《》「」〈〉]+|[\s。，、；：？！…—·?!.,;:"'“”‘’（）【】《》「」〈〉]+$/gu
const clean=s=>String(s||'').replace(EDGE,'')
// 疑问/请求句式：多出来的字是提问脚手架，不是主题，因此单个主题词也说明得了问题。
const ASK=/什么|怎么|如何|多少|哪个|哪些|哪|是否|有没有|吗|呢|请问|帮我|能不能|可不可以/
// 命中的二字组在查询里连续出现几段：连续 3 段等于 4 个汉字连成片段。
const longestRun=(sequence,hits)=>{
  const set=new Set(hits)
  let best=0,cur=0
  for(const t of sequence){
    if(set.has(t)){cur++;if(cur>best)best=cur}
    else cur=0
  }
  return best
}
export function search(rows,query='',state='all',{history=false,expired=false}={}){
  const q=normal(typeof query==='string'?query:'')
  guard(q.length<=120,'检索词最长 120 字。')
  const scoped=live(rows,{history}).filter(r=>state==='all'||r.state===state)
  // 过期条目不参与默认检索：带检索词时先从候选池拿掉，免得作废结论压过现行结论。
  // 例外（仍保留可见）：history=true 查历史；显式 {expired:true}；无检索词的管理列表浏览；
  // 以及这一批本来就是「已过期」视图（全是过期条目时照常列出，不能被清空）。
  const showExpired=history||expired===true
  const fresh=scoped.filter(r=>!isExpired(r))
  const pool=!q||showExpired?scoped:(fresh.length?fresh:scoped)
  if(!q)return pool.map(r=>({...r,score:0,reason:''})).sort(byRank)
  const parts=q.split(' ').map(p=>clean(p.replace(/^(请问|帮我查一下|你还记得)/,''))).filter(Boolean)
  if(!parts.length)return []
  const phrases=parts.map(p=>{
    const sequence=tokenize(p)
    const terms=[...new Set(sequence)]
    return {p,sequence,terms,content:contentOf(terms),groups:groupsOf(p),aliases:aliasesOf(p)}
  })
  const words=new Set(phrases.flatMap(x=>x.terms))
  const bodies=pool.map(body)
  // 同义词的区分度：出现在越少的条目里越可信。缓存避免重复扫库。
  const shareCache=new Map()
  const shareOf=t=>{
    if(shareCache.has(t))return shareCache.get(t)
    let n=0
    for(const s of bodies)if(has(s,t))n++
    const v=n/(pool.length||1)
    shareCache.set(t,v)
    return v
  }
  const freq=new Map(), candidates=[]
  let total=0
  for(let i=0;i<pool.length;i++){
    const r=pool[i], s=bodies[i], tokens=tokenize(s), counts=new Map()
    total+=tokens.length
    for(const t of tokens)if(words.has(t))counts.set(t,(counts.get(t)||0)+1)
    for(const t of counts.keys())freq.set(t,(freq.get(t)||0)+1)
    const reasons=[]
    let bonus=0
    const match=phrases.every(({p,sequence,content,groups,aliases})=>{
      if(has(s,p)){bonus+=5;reasons.push('命中 '+p);return true}
      // 同义改写只补「查询里没有的写法」：查询自己的词交给字面与覆盖度，
      // 否则「模型火车」会因为查询自己带着「模型」而命中任何提到模型的条目。
      const exact=groups.some(g=>g.includes(p))
      const synonym=aliases.find(x=>has(s,x))
      // 具体说法单独成立（「绘图花销」→「生图价格」）；整句本身就是词族成员时更可以直接换。
      if(synonym && (exact || shareOf(synonym)<=SYN_MAX_SHARE)){
        bonus+=2;reasons.push('关联词 '+synonym);return true
      }
      const hits=content.filter(t=>counts.has(t))
      const ratio=content.length?hits.length/content.length:0
      // 只剩一个内容线索：查询本身就是这个词，或是疑问句里唯一具体的主题词
      // （「依赖管理用什么包管理器」「画图用什么模型」）。陈述句里单个常见词
      // 不足以支撑命中——那正是「模型火车」误命中 AI 模型的原因。
      if(hits.length===1 && (content.length===1 || (ASK.test(p) && shareOf(hits[0])<=SYN_MAX_SHARE))){
        bonus+=1;reasons.push('线索 '+hits[0]);return true
      }
      // 至少两个内容线索对得上，才按词组命中；单字重合不再算数。
      if(hits.length>=2 && ratio>=.35){
        reasons.push('词组 '+hits.slice(0,4).join('、'));return true
      }
      // 连续命中的二字组拼成四字以上片段（「推理模型」「的通道端口」），比零散命中可信。
      if(hits.length>=2 && longestRun(sequence,hits)>=3){
        reasons.push('长词组 '+hits.slice(0,4).join('、'));return true
      }
      // 半句对得上：命中占比过半，仍保留一点分，但排在完整命中之后。
      if(hits.length>=1 && ratio>=.5){
        bonus+=1;reasons.push('部分匹配 '+hits.slice(0,3).join('、'));return true
      }
      return false
    })
    if(match)candidates.push({r,counts,len:tokens.length,bonus,reason:reasons.join(' · ')})
  }
  const avg=total/(pool.length||1)||1
  return candidates.map(({r,counts,len,bonus,reason})=>{
    let score=bonus
    for(const [t,n] of counts){
      const df=freq.get(t),idf=Math.log(1+(pool.length-df+.5)/(df+.5))
      score+=idf*2.2*n/(n+1.2*(.25+.75*len/avg))
    }
    if(r.verified==='verified')score+=VERIFY_BONUS
    if(isExpired(r))score*=.5
    return {...r,score:+score.toFixed(4),reason:reason.slice(0,140)}
  }).sort(byRank)
}
export function related(row,rows,limit=3){
  const tags=new Set(row.tags||[]), terms=new Set(tokenize(normal(row.text)).filter(t=>t.length>1).slice(0,100))
  const found=[]
  for(const r of rows){
    if(r.id===row.id||isExpired(r)||r.state!=='active')continue
    const sameKey=row.key&&r.key===row.key, sameTag=r.tags?.some(t=>tags.has(t))
    const hits=new Set(tokenize(normal(r.text)).filter(t=>terms.has(t))).size
    // 相关度接近时已核实的结论排前面；权重只够翻盘同分附近，不跨主题抢位。
    if(sameTag||sameKey||hits>=2)found.push({id:r.id,text:r.text.slice(0,120),
      score:(sameKey?10:0)+(sameTag?5:0)+hits+(r.verified==='verified'?1:0)})
  }
  return found.sort(byRank).slice(0,limit).map(({id,text})=>({id,text}))
}
