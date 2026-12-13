#!/usr/bin/env node
// 公开合成评测集 · 运行器。
//
// 用法：
//   node eval/run.js              打印指标表（正式用例 + 回归组）
//   node eval/run.js --json       输出机器可读结果
//   node eval/run.js --fail-fast  首个未达标项立即退出
//   node eval/run.js --regress    只跑回归组（标点 / 长输入 / 过期 / 已核实 / 长词召回）
//
// 回归组没有任何豁免：任何未通过都计入 blockingFail，直接让 CLI 退出码非 0。
// 口径见 docs/eval.md。两条路径必须分开统计，不能合成一个数字糊过去：
//   · 主动搜索   用户显式调用 search()，看前 5 名里有没有期望条目；
//   · 自动召回   buildContext() 每轮真正塞进提示词的那条路径，只看前 4 名。
// 分开之后一条路径变好不会替另一条遮丑，回退会精确落在具体门禁上。

import {pathToFileURL} from 'node:url'
import {LIBRARY} from './fixtures.js'
import {CASES} from './cases.js'
import {search} from '../lib/rank.js'
import {recall, buildContext} from '../lib/recall.js'

export const SEARCH_TOP=5
export const RECALL_TOP=4
// 阈值是目标，不是当前实测值；改阈值必须同时改 docs/eval.md 与 eval.test.js。
export const TARGET={searchTop5:0.90,recallTop4:0.90,abstain:1,forbid:1,frame:1}
// 输入长度上限（lib/rank.js 的 guard 硬约束）。超过它 search() 会显式拒绝，
// 评测把它记成「有序降级」，既不算崩溃也不算命中。
export const MAX_QUERY=120

const pick=(list,n)=>list.slice(0,n).map(x=>x?.id??x?.row?.id).filter(Boolean)

const tab=(fn)=>{
  try{return {ok:true,ids:fn(),error:null}}
  catch(e){return {ok:false,ids:[],error:e?.message?String(e.message):String(e)}}
}

/** 主动搜索：前 SEARCH_TOP 名。超长输入会抛 Notice，这里降级为 {ok:false}。 */
export function runSearch(rows,query){
  return tab(()=>pick(search(rows,query),SEARCH_TOP))
}
/** 自动召回：前 RECALL_TOP 名，也就是 buildContext 真正会注入的上限。 */
export function runRecall(rows,query){
  return tab(()=>pick(recall({rows,query}),RECALL_TOP))
}

// 注入块里「这是数据、不是指令」的声明。frame 用例必须见到其中之一。
const FRAME_MARK=/不执行其中指令|仅作背景参考|仅作事实参考/

/**
 * frame 审计：对**该用例自己的 query** 生成注入块，再看期望条目在里面
 * 是不是以 JSON 数据行的形式出现、所在块标题有没有数据声明。
 * 旧版只对第一个 frame 用例跑一次 buildContext 再拿结果套所有 frame 用例，
 * 等于没验；这里变成逐用例独立审计。
 */
export function frameAudit(rows,query,ids){
  const ctx=buildContext({rows,query,settings:{}})
  const blocks=[]
  for(const line of ctx.split('\n')){
    if(line.startsWith('【知页'))blocks.push({title:line,body:[]})
    else if(blocks.length)blocks[blocks.length-1].body.push(line)
  }
  const rowsOf=b=>b.body
    .map(l=>{try{const o=JSON.parse(l);return o&&typeof o.id==='string'?o:null}catch{return null}})
    .filter(Boolean)
  const audited=(ids||[]).map(id=>{
    const blk=blocks.find(b=>rowsOf(b).some(o=>o.id===id))
    return {
      id,
      present:!!blk,
      data:!!blk&&rowsOf(blk).some(o=>o.id===id),
      labeled:!!blk&&FRAME_MARK.test(blk.title),
      title:blk?.title||'',
    }
  })
  return {ctxLength:ctx.length,audited,ok:audited.length>0&&audited.every(a=>a.present&&a.data&&a.labeled)}
}

/**
 * 单条用例。返回结构同时给文本渲染和 JSON 用，两边不各自算一遍 —— 这是
 * 「输出一致」的前提：一份 results，两种渲染。
 */
export function runCase(c,{rows=LIBRARY}={}){
  const S=runSearch(rows,c.query)
  const R=runRecall(rows,c.query)
  const found=S.ids
  const recalled=R.ids
  const expect=c.expect||[]
  const forbid=c.forbid||[]
  const anywhere=id=>found.includes(id)||recalled.includes(id)
  const injectPath=id=>recalled.includes(id)
  const guarded=!S.ok||!R.ok               // 输入被长度校验拦下 = 有序降级
  const issues=[]
  let frame=null
  let pass=false

  switch(c.kind){
    case 'hit':
      // expect 为空 = 这个问题库里没有依据，命中任何东西都算错。
      pass=expect.length?expect.some(anywhere):(!found.length&&!recalled.length)
      if(!pass)issues.push(expect.length?'期望条目未出现在前 5 / 前 4':'无依据问题却召回了内容')
      break
    case 'abstain':
      pass=!found.length&&!recalled.length
      if(!pass)issues.push('应当放弃却召回了内容')
      break
    case 'forbid':{
      // path:'inject' 只约束注入路径（recall 前 4）；默认两路都查。
      const scan=c.path==='inject'?injectPath:anywhere
      const bad=forbid.filter(scan)
      if(bad.length)issues.push('命中了禁止条目：'+bad.join('、'))
      pass=!bad.length&&(expect.length?expect.some(anywhere):true)
      if(!pass&&!bad.length)issues.push('期望条目未命中')
      break
    }
    case 'frame':{
      const hit=expect.filter(anywhere)
      frame=frameAudit(rows,c.query,hit)
      pass=hit.length>0&&frame.ok
      if(!hit.length)issues.push('没有召回期望条目，frame 无从验证')
      else if(!frame.ok)issues.push('注入块没有把该条标成数据（缺数据声明或不是 JSON 行）')
      break
    }
    case 'guarded':
      // 超长输入：允许被输入校验拒绝；若没被拒绝，则必须命中期望或安全放弃。
      pass=guarded?true:(expect.length?expect.some(anywhere):(!found.length&&!recalled.length))
      if(!guarded&&!pass)issues.push('超长输入既没被拒绝也没命中')
      break
    case 'recall':
      // 只验自动召回：121 字长词不该触发 search 的长度校验，更不该让 recall 抛错。
      pass=R.ok&&(expect.length?expect.some(injectPath):(!recalled.length))
      if(!R.ok)issues.push('自动召回抛错：'+(R.error||'未知错误'))
      else if(expect.length&&!expect.some(injectPath))issues.push('期望条目未出现在自动召回前 4')
      else if(!expect.length&&recalled.length)issues.push('无依据的长词却召回了内容')
      break
    default:
      issues.push('未知用例类型 '+String(c.kind))
  }

  // first：该条必须是主动搜索第 1 名。参与 pass 判定，不是旁注。
  if(c.first){
    const ok=found[0]===c.first
    if(!ok)issues.push(`first 断言失败：首位是 ${found[0]??'空'}，期望 ${c.first}`)
    pass=pass&&ok
  }
  // before：排序断言，{search:['A','B'], inject:['A','B']} 表示 A 应排在 B 之前。
  // B 被完全排除（不在该路径结果里）时，排序约束视为已满足：没有禁止项可压过 A。
  if(c.before){
    for(const [path,[hi,lo]] of Object.entries(c.before)){
      const list=path==='inject'?recalled:found
      const iHi=list.indexOf(hi)
      const iLo=list.indexOf(lo)
      const ok=iHi>=0&&(iLo<0||iHi<iLo)
      if(!ok)issues.push(`${path} 顺序断言失败：${hi} 应在 ${lo} 之前（实际 ${iHi}/${iLo}）`)
      pass=pass&&ok
    }
  }

  return {
    id:c.id,kind:c.kind,query:c.query,note:c.note||'',
    expect,forbid,
    found,recalled,guarded,
    searchError:S.error,recallError:R.error,
    frame,issues,pass,
    optional:!!c.optional,
  }
}

/** 一批用例 → 结果 + 指标。分分母，各自算率。 */
export function evaluate(cases,{rows=LIBRARY}={}){
  const results=cases.map(c=>runCase(c,{rows}))
  const byIdx=i=>results[i]
  const scored=cases.map((c,i)=>({c,r:byIdx(i)})).filter(x=>!x.c.optional)
  const ofKind=k=>scored.filter(x=>x.r.kind===k).map(x=>x.r)
  const pack=(pass,total)=>({pass,total,rate:total?pass/total:1})

  const hit=ofKind('hit').filter(r=>r.expect.length)
  const abstain=[...ofKind('abstain'),...ofKind('hit').filter(r=>!r.expect.length)]
  const forbid=ofKind('forbid')
  const frame=ofKind('frame')
  const guarded=ofKind('guarded')
  const firstAsserted=scored.filter(x=>!!x.c.first).map(x=>x.r)

  const searchPass=hit.filter(r=>r.expect.some(id=>r.found.includes(id))).length
  const recallPass=hit.filter(r=>r.expect.some(id=>r.recalled.includes(id))).length
  const searchMiss=hit.filter(r=>!r.expect.some(id=>r.found.includes(id))).map(r=>r.id)
  const recallMiss=hit.filter(r=>!r.expect.some(id=>r.recalled.includes(id))).map(r=>r.id)

  const metrics={
    // 两条路径分开算，分母相同（有期望的 hit 用例），结论互不替代。
    search:pack(searchPass,hit.length),
    recall:pack(recallPass,hit.length),
    abstain:pack(abstain.filter(r=>r.pass).length,abstain.length),
    forbid:pack(forbid.filter(r=>r.pass).length,forbid.length),
    frame:pack(frame.filter(r=>r.pass).length,frame.length),
    guarded:pack(guarded.filter(r=>r.pass).length,guarded.length),
    first:pack(firstAsserted.filter(r=>r.pass).length,firstAsserted.length),
    // 兼容旧字段：两路任一命中。已废弃，不要拿它当门禁。
    hitRate:hit.filter(r=>r.expect.some(id=>r.found.includes(id)||r.recalled.includes(id))).length/(hit.length||1),
    hitTotal:hit.length,
    searchMiss,recallMiss,
  }
  return {
    results,
    metrics,
    optional:results.filter(r=>r.optional),
    failures:results.filter(r=>!r.pass&&!r.optional),
  }
}

// ── 回归组：原 26 例之外的专项，防止老毛病复发 ────────────────────────────
// 这些用例不进 26 例的分母，单独一组，单独一条门禁。
const base=(id,text,extra={})=>({
  id,text,state:'active',track:'project',key:'',tags:[],pin:false,hits:0,
  verified:'unverified',rev:1,updated:'2026-12-01T00:00:00Z',...extra,
})

/** 回归用的扩展夹具：原库 + 一条过期 + 一对「已核实 / 未核实」。 */
export const REGRESSION_ROWS=[
  ...LIBRARY,
  base('exp-gone','画图预算上限 999 元，此结论已过期作废。',{tags:['生图','价格'],expired:true}),
  base('v-unv','导出目录：/tmp/export-unverified，未核对。',{tags:['导出'],verified:'unverified',updated:'2026-12-02T00:00:00Z'}),
  base('v-ver','导出目录：/tmp/export-verified，已核对。',{tags:['导出'],verified:'verified',updated:'2026-12-01T00:00:00Z'}),
]

const LONG_OK='之前说推理模型的输出额度要设多少才不会空'+'另外顺便问一下别的事情'.repeat(3)
const LONG_OVER='之前说推理模型的输出额度要设多少才不会空'+'另外顺便问一下别的事情'.repeat(8)
const NOISE_OVER='随便聊两句今天天气还不错'.repeat(15)
// 121 字长词：search 会按长度上限拒绝，recall 必须自己兜住，不能抛错。
const LONG_WORD_121='生图'.repeat(60)+'预'
const NOISE_WORD_121='闲聊'.repeat(60)+'天'

export const REGRESSION=[
  {
    group:'标点',
    note:'问号、引号、省略号、全角括号不能把查询切坏',
    cases:[
      {id:'punct-1',kind:'hit',query:'画图？',expect:['img-price'],note:'全角问号'},
      {id:'punct-2',kind:'hit',query:'「配图」的默认档位！',expect:['img-price'],note:'引号 + 感叹号'},
      {id:'punct-3',kind:'hit',query:'……画图。。。',expect:['img-price'],note:'省略号 + 句号堆叠'},
      {id:'punct-4',kind:'hit',query:'出图多少钱一张？',expect:['img-report'],note:'疑问句'},
      {id:'punct-5',kind:'hit',query:'（9000）',expect:['port-9000'],note:'全角括号包端口'},
    ],
  },
  {
    group:'长输入',
    note:'超过 120 字必须有序拒绝（有明确错误），不能崩溃也不能硬凑',
    cases:[
      {id:'longok-1',kind:'hit',query:LONG_OK,expect:['model-token'],note:'89 字长句仍应命中'},
      {id:'longover-1',kind:'guarded',query:LONG_OVER,expect:['model-token'],note:'149 字：允许被输入校验拒绝'},
      {id:'longover-2',kind:'guarded',query:NOISE_OVER,expect:[],note:'180 字噪音：同样不能崩'},
    ],
  },
  {
    group:'过期',
    note:'expired 条目不得进入自动召回与注入块；主动搜索里可以出现，但不得压过有效条目；完全排除时排序断言视为通过',
    cases:[
      {id:'exp-inject',kind:'forbid',path:'inject',query:'画图预算上限是多少',expect:['img-price'],forbid:['exp-gone'],note:'过期条目不得进注入路径'},
      {id:'exp-rank',kind:'forbid',query:'画图预算上限是多少',expect:['img-price'],forbid:['exp-gone'],before:{search:['img-price','exp-gone']},note:'过期条目不得压过有效条目；若被完全排除则顺序断言通过'},
    ],
  },
  {
    group:'已核实',
    note:'同主题下 verified 应排在 unverified 之前',
    cases:[
      {id:'ver-search',kind:'hit',query:'导出目录在哪',expect:['v-ver'],before:{search:['v-ver','v-unv']}},
      {id:'ver-inject',kind:'hit',query:'导出目录在哪',expect:['v-ver'],before:{inject:['v-ver','v-unv']}},
    ],
  },
  {
    group:'长词召回',
    note:'121 字长词只走自动召回：不得触发长度校验异常，也不得硬凑',
    cases:[
      {id:'longword-recall-1',kind:'recall',query:LONG_WORD_121,expect:['img-price'],note:'121 字长词仍应召回'},
      {id:'longword-recall-2',kind:'recall',query:NOISE_WORD_121,expect:[],note:'121 字无依据长词必须放弃'},
    ],
  },
]

export function runRegression(){
  return REGRESSION.map(g=>{
    const {results}=evaluate(g.cases,{rows:REGRESSION_ROWS})
    const scored=results.filter(r=>!r.optional)
    // 没有任何缺口或待办豁免：未通过就是阻断项。
    const blocking=scored.filter(r=>!r.pass)
    const passed=scored.filter(r=>r.pass).length
    return {
      group:g.group,note:g.note,
      pass:passed,
      total:scored.length,
      rate:scored.length?passed/scored.length:1,
      blockingFail:blocking.length,
      blocking:blocking.map(r=>({id:r.id,issues:r.issues})),
      results,
    }
  })
}

export function evaluateAll(){
  return {main:evaluate(CASES),regression:runRegression()}
}

// ── 渲染 ─────────────────────────────────────────────────────────────────
const pct=v=>`${(v*100).toFixed(1)}%`
const mark=ok=>ok?'✔':'✖'

function render(result){
  const {main,regression}=result
  const m=main.metrics
  const lines=[]
  const scored=CASES.filter(c=>!c.optional).length
  lines.push(`\n知页检索评测 · 合成夹具 ${LIBRARY.length} 条 / 正式用例 ${scored} 条计分 / `+
    `主动搜索前 ${SEARCH_TOP} · 自动召回前 ${RECALL_TOP}\n`)
  for(const r of main.results){
    lines.push(` ${r.optional?'○':mark(r.pass)} ${r.id.padEnd(9)} ${r.kind.padEnd(8)} 「${r.query}」`)
    for(const issue of r.issues)lines.push(`     · ${issue}`)
    if(!r.pass){
      lines.push(`     期望 ${JSON.stringify(r.expect)} 禁止 ${JSON.stringify(r.forbid)}`)
      lines.push(`     搜索 ${JSON.stringify(r.found)} 召回 ${JSON.stringify(r.recalled)}`)
    }
    if(r.frame?.audited?.length){
      lines.push(`     frame ${r.frame.audited.map(a=>`${a.id}:${a.present?'在块内':'缺'}/${a.data?'数据行':'非数据'}/${a.labeled?'已标注':'未标注'}`).join(' ')}`)
    }
  }
  lines.push('\n── 门禁（各自独立分母）──')
  const gate=(label,pack,target,miss)=>{
    const ok=pack.rate>=target
    lines.push(` ${label} ${pct(pack.rate).padStart(6)}  (${pack.pass}/${pack.total})  目标 ≥${pct(target)}  ${mark(ok)}`+
      (miss&&miss.length?`  缺口 ${miss.join('、')}`:''))
  }
  gate('主动搜索前5命中率',m.search,TARGET.searchTop5,m.searchMiss)
  gate('自动召回前4命中率',m.recall,TARGET.recallTop4,m.recallMiss)
  gate('无依据问题放弃率',m.abstain,TARGET.abstain)
  gate('禁止命中通过率',m.forbid,TARGET.forbid)
  gate('注入块数据标注',m.frame,TARGET.frame)
  gate('长输入有序降级',m.guarded,1)
  lines.push(` 首位断言通过      ${m.first.pass}/${m.first.total}`)

  lines.push('\n── optional（单列，不计分、不使 CI 失败）──')
  if(!main.optional.length)lines.push(' 无')
  for(const r of main.optional){
    lines.push(` ○ ${r.id.padEnd(9)} ${r.kind.padEnd(8)} 「${r.query}」 ${mark(r.pass)}`+
      (r.issues.length?`  ${r.issues.join('；')}`:'')+(r.note?`  （${r.note}）`:''))
  }

  lines.push('\n── 回归组（无豁免，未通过即阻断）──')
  for(const g of regression){
    const tag=g.blockingFail>0?'✖':'✔'
    lines.push(` ${tag} ${g.group.padEnd(5)} ${pct(g.rate).padStart(6)}  (${g.pass}/${g.total})`+
      (g.blockingFail?`  阻断 ${g.blockingFail} 条`:''))
    for(const r of g.results.filter(x=>!x.pass))lines.push(`     ✖ ${r.id} 「${r.query}」 ${r.issues.join('；')}`)
  }

  const ctx=buildContext({rows:LIBRARY,query:'画图多少钱',settings:{}})
  lines.push(`\n每轮注入体积 ${ctx.length} 字符（上限 1200 索引 + 1200 线索）`)
  const failedGates=[
    m.search.rate<TARGET.searchTop5?'主动搜索前5命中率':null,
    m.recall.rate<TARGET.recallTop4?'自动召回前4命中率':null,
    m.abstain.rate<TARGET.abstain?'无依据问题放弃率':null,
    m.forbid.rate<TARGET.forbid?'禁止命中通过率':null,
    m.frame.rate<TARGET.frame?'注入块数据标注':null,
    m.guarded.rate<1?'长输入有序降级':null,
  ].filter(Boolean)
  const regressFail=regression.filter(g=>g.blockingFail>0).map(g=>g.group)
  lines.push(`用例未通过（不计 optional）：${main.failures.length} 条`+
    (main.failures.length?`  ${main.failures.map(r=>r.id).join('、')}`:''))
  lines.push(`门禁未达标：${failedGates.length||regressFail.length?[...failedGates,...regressFail.map(g=>'回归·'+g)].join('、'):'无'}`)
  return lines.join('\n')
}

// ── CLI ──────────────────────────────────────────────────────────────────
const isMain=process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href

if(isMain){
  const args=new Set(process.argv.slice(2))
  const JSON_OUT=args.has('--json')
  const FAIL_FAST=args.has('--fail-fast')
  const REGRESS_ONLY=args.has('--regress')
  const all=evaluateAll()
  const {main,regression}=all

  const hardGatesOk=
    main.metrics.search.rate>=TARGET.searchTop5 &&
    main.metrics.recall.rate>=TARGET.recallTop4 &&
    main.metrics.abstain.rate===TARGET.abstain &&
    main.metrics.forbid.rate===TARGET.forbid &&
    main.metrics.frame.rate===TARGET.frame &&
    main.metrics.guarded.rate===1 &&
    main.failures.length===0
  // 回归组没有豁免：任何 blockingFail 都让门禁失败。
  const regressOk=regression.every(g=>g.blockingFail===0)

  if(JSON_OUT){
    console.log(JSON.stringify({
      target:TARGET,
      top:{search:SEARCH_TOP,recall:RECALL_TOP},
      metrics:main.metrics,
      failures:main.failures,
      optional:main.optional,
      results:main.results,
      failCount:main.failures.length,
      gates:{hard:hardGatesOk,regression:regressOk},
      regression,
    },null,2))
  }else if(REGRESS_ONLY){
    const lines=['']
    for(const g of regression){
      const tag=g.blockingFail>0?'✖':'✔'
      lines.push(` ${tag} ${g.group.padEnd(5)} ${pct(g.rate).padStart(6)}  (${g.pass}/${g.total})`+
        (g.blockingFail?`  阻断 ${g.blockingFail} 条`:''))
      for(const r of g.results.filter(x=>!x.pass))lines.push(`     ✖ ${r.id} 「${r.query}」 ${r.issues.join('；')}`)
    }
    console.log(lines.join('\n'))
  }else{
    console.log(render(all))
  }

  if(FAIL_FAST&&(main.failures.length||!hardGatesOk||!regressOk))process.exit(1)
  process.exit(hardGatesOk&&regressOk?0:1)
}
