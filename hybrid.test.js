import test from 'node:test'
import assert from 'node:assert/strict'
import {fuse,TUNING} from './lib/hybrid.js'

// 合成向量得分：这一组用例不加载 embedding 模型，只喂人工构造的余弦值。
// 好处是融合规则可以被逐条钉住——阈值、放弃线、精确命中优先级、可见行过滤，
// 都能用固定的输入输出验证，不受模型版本与语言漂移影响。

const row=(id,text='正文',extra={})=>({
  id,text,state:'active',track:'project',updated:'2026-12-01T00:00:00Z',...extra,
})
const rows=()=>[
  row('a','知页默认关闭向量检索'),
  row('b','语义检索索引落盘位置'),
]
// recall 结构（auto）：[{row,score,cues,why}]
const rHit=(r,score,cues=[],why='')=>({row:r,score,cues,why})
// search 结构（非 auto）：[{...row,score,reason}]
const sHit=(r,score,reason='')=>({...r,score,reason})
// 语义命中：[{row,score}]，score 是余弦
const sem=(r,score)=>({row:r,score})
const ids=out=>out.map(x=>(x.row?x.row.id:x.id))
const near=(a,b,eps=1e-3)=>assert.ok(Math.abs(a-b)<eps,`${a} ≉ ${b}`)

// 余弦 → 置信度的映射（与实现同一公式，便于算期望值）
const conf=c=>Math.min(1,Math.max(0,(c-TUNING.cosFloor)/(TUNING.cosCeil-TUNING.cosFloor)))

test('空输入与空结果：一律返回空数组，不抛异常',()=>{
  assert.deepEqual(fuse([],[],[],{}),[])
  assert.deepEqual(fuse(undefined,undefined,undefined,{}),[])
  assert.deepEqual(fuse(undefined,undefined,undefined,{auto:true}),[])
  assert.deepEqual(fuse(rows(),[],[],{}),[])
  assert.deepEqual(fuse(rows(),[],[],{auto:true,query:'向量检索'}),[])
  assert.deepEqual(fuse(null,null,null,{auto:true}),[])
})

test('搜索模式：只给词法时按当批最高分归一并保持词法顺序',()=>{
  const [a,b]=rows()
  const out=fuse([a,b],[sHit(a,10),sHit(b,5)],[],{query:''})
  assert.deepEqual(ids(out),['a','b'])
  near(out[0].score,TUNING.search.wl*1)                       // 0.6
  near(out[1].score,TUNING.search.wl*Math.sqrt(0.5))          // 0.4243
  assert.ok(out[0].score>out[1].score)
})

test('精确命中永远置顶：语义满信也压不下去',()=>{
  const a=row('a','知页默认关闭向量检索')
  const b=row('b','语义检索索引落盘位置')
  // 词法给 b 更高分，语义也给 b 满信余弦；只有 a 是逐字命中。
  const out=fuse([a,b],[sHit(b,12),sHit(a,10)],[sem(b,0.95)],{query:'知页默认关闭向量检索'})
  assert.deepEqual(ids(out),['a','b'])
  assert.equal(out[0].score,1)          // 精确命中给满信
  assert.ok(out[1].score<=1)            // b 融合分被压在 1 以内
})

test('精确命中不依赖词法：语义低分也保留',()=>{
  const a=row('a','知页默认关闭向量检索')
  const out=fuse([a],[],[sem(a,0.5)],{query:'知页默认关闭向量检索'})
  assert.equal(out.length,1)
  assert.equal(out[0].score,1)
  const auto=fuse([a],[],[sem(a,0.5)],{query:'知页默认关闭向量检索',auto:true})
  assert.equal(auto.length,1)
  assert.equal(auto[0].score,1)
})

test('搜索模式：语义单独命中过线才收，低于门槛放弃',()=>{
  const a=row('a','生图预算按张计价')
  const b=row('b','端口占用排查')
  const out=fuse([a,b],[],[sem(a,0.88),sem(b,0.5)],{query:'画图花多少钱'})
  assert.deepEqual(ids(out),['a'])
  near(out[0].score,TUNING.search.ws*conf(0.88),1e-3)   // ≈0.366
  // 0.5 的余弦仅 0.106 置信度，低于 0.25 的语义门槛
  assert.ok(conf(0.5)<TUNING.search.semMin)
})

test('自动召回比搜索更严格：同一余弦，搜索收、自动弃',()=>{
  const a=row('a','生图预算按张计价')
  const cosine=0.7
  const search=fuse([a],[],[sem(a,cosine)],{query:'画图花多少钱'})
  const auto=fuse([a],[],[sem(a,cosine)],{query:'画图花多少钱',auto:true})
  assert.equal(search.length,1)
  assert.equal(auto.length,0)
  assert.ok(conf(cosine)>=TUNING.search.semMin)
  assert.ok(conf(cosine)<TUNING.auto.semMin)
  // 抬到 0.9 之后自动召回才接受
  const strong=fuse([a],[],[sem(a,0.9)],{query:'画图花多少钱',auto:true})
  assert.equal(strong.length,1)
  near(strong[0].score,TUNING.auto.ws*conf(0.9),1e-3)
})

test('自动召回结构：保留 cues/why，并标出语义分',()=>{
  const [a]=rows()
  const out=fuse([a],[rHit(a,2.5,['端口'],'线索：端口')],[sem(a,0.9)],{auto:true,query:'端口'})
  assert.equal(out.length,1)
  assert.equal(out[0].row,a)                  // recall 结构：row 原样
  assert.deepEqual(out[0].cues,['端口'])
  assert.match(out[0].why,/线索：端口/)
  assert.match(out[0].why,/语义 0\.90/)
  near(out[0].score,TUNING.auto.wl+TUNING.auto.ws*conf(0.9),1e-3)
})

test('搜索结构：保留行字段，reason 记录语义分',()=>{
  const a=row('a','生图预算按张计价',{verified:'verified'})
  const out=fuse([a],[sHit(a,4,'命中 生图预算')],[sem(a,0.9)],{query:'画图花多少钱'})
  assert.equal(out.length,1)
  assert.equal(out[0].id,'a')
  assert.equal(out[0].track,'project')
  assert.equal(out[0].verified,'verified')
  assert.match(out[0].reason,/命中 生图预算/)
  assert.match(out[0].reason,/语义 0\.90/)
})

test('按传入可见行过滤：不在 rows 里的语义命中一律丢弃',()=>{
  const [a]=rows()
  const out=fuse([a],[],[sem(a,0.9),sem({id:'ghost'},0.99)],{query:'向量检索'})
  assert.deepEqual(ids(out),['a'])
  // 词法里混进不可见行的 id 同样丢弃
  const lex=fuse([a],[sHit({id:'ghost',text:'x'},99)],[],{query:'向量检索'})
  assert.deepEqual(ids(lex),[])
})

test('自动召回不翻旧账：归档与过期行即便在 rows 里也不进结果',()=>{
  const live=row('a','端口占用排查')
  const archived=row('b','端口占用排查（已归档）',{state:'archived'})
  const expired=row('c','端口占用排查（旧）',{expires:'2000-01-01'})
  const list=[live,archived,expired]
  const lexical=[rHit(live,2),rHit(archived,2),rHit(expired,2)]
  const out=fuse(list,lexical,[],{auto:true,query:'端口'})
  assert.deepEqual(ids(out),['a'])
  // 搜索模式由调用方决定可见性：只要在 rows 里就保留
  const s=fuse(list,lexical.map(x=>sHit(x.row,x.score)),[],{query:'端口'})
  assert.deepEqual(ids(s).sort(),['a','b','c'])
})

test('limit 生效，默认条数按模式区分',()=>{
  const list=Array.from({length:10},(_,i)=>row('r'+i,'端口 '+i))
  const lexical=list.map((r,i)=>sHit(r,10-i))
  assert.equal(fuse(list,lexical,[],{query:'串口怎么排查',limit:2}).length,2)
  assert.equal(fuse(list,lexical,[],{query:'串口怎么排查'}).length,TUNING.search.limit) // 8
  assert.equal(fuse(list,lexical.map(x=>({row:list.find(r=>r.id===x.id),score:x.score})),[],{auto:true,query:'串口怎么排查'}).length,TUNING.auto.limit) // 4
})

test('同一 id 两路命中合成一条，分数高于任一路单独',()=>{
  const a=row('a','生图预算按张计价')
  const lexOnly=fuse([a],[sHit(a,10)],[],{query:'画图花多少钱'})
  const both=fuse([a],[sHit(a,10)],[sem(a,0.9)],{query:'画图花多少钱'})
  assert.equal(lexOnly.length,1)
  assert.equal(both.length,1)
  assert.ok(both[0].score>lexOnly[0].score)
  near(both[0].score,TUNING.search.wl+TUNING.search.ws*conf(0.9),1e-3)
})

test('平局按置顶 → 核实 → 修订时间 → id 决出，结果确定',()=>{
  const a=row('a','端口占用',{updated:'2026-01-01T00:00:00Z'})
  const b=row('b','端口占用',{pin:true,updated:'2025-01-01T00:00:00Z'})
  const c=row('c','端口占用',{verified:'verified',updated:'2025-06-01T00:00:00Z'})
  const out=fuse([a,b,c],[sHit(a,5),sHit(b,5),sHit(c,5)],[],{query:''})
  assert.deepEqual(ids(out),['b','c','a'])
  // 输入顺序无关
  const rev=fuse([c,b,a],[sHit(c,5),sHit(b,5),sHit(a,5)],[],{query:''})
  assert.deepEqual(ids(rev),['b','c','a'])
})

test('非法或不存在的语义分被忽略，不污染排序',()=>{
  const list=rows()
  const [a,b]=list
  const lexical=[sHit(a,3)]
  const out=fuse(list,lexical,[sem(a,NaN),sem(b,-0.2),{row:b,score:'high'},{score:0.9}],{query:'向量检索'})
  assert.deepEqual(ids(out),['a'])
  // hits 不是数组时只走词法
  const fallback=fuse(list,lexical,undefined,{query:'向量检索'})
  assert.deepEqual(ids(fallback),['a'])
})

test('单字查询不算精确命中',()=>{
  const a=row('a','图')
  const out=fuse([a],[sHit(a,10)],[],{query:'图'})
  assert.ok(out[0].score<0.8)     // 精确命中会给 1
  near(out[0].score,TUNING.search.wl)
})

test('自动召回砍掉陪跑的弱词法命中，搜索保留',()=>{
  const a=row('a','端口表格'),b=row('b','端口备注一行')
  const recallLex=[rHit(a,2),rHit(b,0.1)]
  const auto=fuse([a,b],recallLex,[],{auto:true,query:'串口怎么排查'})
  assert.deepEqual(ids(auto),['a'])
  const search=fuse([a,b],[sHit(a,2),sHit(b,0.1)],[],{query:'串口怎么排查'})
  assert.deepEqual(ids(search),['a','b'])
})

test('低分放弃：词法陪跑与语义半信都被放弃',()=>{
  const a=row('a','端口备注一行'),b=row('b','端口别名一列'),c=row('c','端口占用排查')
  // c 的词法分只有最高分的 2%，低于自动召回的词法下限；b 的余弦 0.5 低于语义门槛。
  const out=fuse([a,b,c],[rHit(a,10),rHit(c,0.2)],[sem(b,0.5)],{auto:true,query:'别名方案'})
  assert.deepEqual(out.map(x=>x.row.id),['a'])
  // 只剩半信语义、且没有逐字命中时，整批放弃
  assert.deepEqual(fuse([b],[],[sem(b,0.5)],{auto:true,query:'别名方案'}),[])
  assert.deepEqual(fuse([b],[],[sem(b,0.5)],{query:'别名方案'}),[])
})

test('不改写入参',()=>{
  const list=rows()
  const [a,b]=list
  const lexical=[sHit(a,3),sHit(b,1)]
  const hits=[sem(a,0.9)]
  const before=JSON.stringify([list,lexical,hits])
  fuse(list,lexical,hits,{query:'向量检索'})
  fuse(list,lexical.map(x=>({row:list.find(r=>r.id===x.id),score:x.score})),hits,{auto:true,query:'向量检索'})
  assert.equal(JSON.stringify([list,lexical,hits]),before)
})

import {recall,semanticRecall,fuseRecall} from './lib/recall.js'

test('自动语义仅对信息充分且明显领先的首条放宽',()=>{
  const [a,b]=rows()
  const run=(top,next,query='本地相似度数据存在哪里')=>ids(fuse([a,b],[],[sem(a,next),sem(b,top)],{auto:true,query}))
  assert.deepEqual(run(.59,.51),['b'])
  assert.deepEqual(run(.589,.3),[])
  assert.deepEqual(run(.68,.66),[])
  assert.deepEqual(run(.65,.4,'地址'),[])
})

test('泛动作即使逐字或高分也不触发自动召回，主动搜索仍可用',async()=>{
  const a=row('a','继续 来吧 验证 请继续验证一下！')
  const list=[a,...rows()]
  for(const query of ['继续','来吧','验证','请继续验证一下！']){
    const hits=[sem(a,.99)]
    assert.deepEqual(recall({rows:list,query,spread:()=>assert.fail()}),[])
    assert.deepEqual(await semanticRecall({rows:list,query}),[])
    assert.deepEqual(fuseRecall(list,[rHit(a,2)],hits,{query}),[])
    assert.deepEqual(fuse(list,[rHit(a,2)],hits,{query,auto:true}),[])
    assert.deepEqual(ids(fuse(list,[],hits,{query})),['a'])
  }
})

test('带主题的跟进保留直接命中，图谱不带入无关邻居',()=>{
  const list=[row('s','redis 配置'),...rows()]
  let calls=0
  const spread=()=>{calls++;return [{id:'b',score:10}]}
  assert.deepEqual(ids(recall({rows:list,query:'继续验证 redis',spread})),['s'])
  assert.equal(calls,1)
})
