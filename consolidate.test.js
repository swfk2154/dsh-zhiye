import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {plan,applyPlan} from './lib/consolidate.js'
import {Notice} from './lib/disk.js'

// 保险：万一有代码路径漏了显式根目录，也只会落到临时目录，绝不碰 ~/.dsh/zhiye。
const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'zhiye-consolidate-'))
process.env.DSH_HOME=sandbox
test.after(()=>{
  assert.equal(path.dirname(sandbox),path.resolve(os.tmpdir()))
  fs.rmSync(sandbox,{recursive:true,force:true})
})

const NOW=Date.parse('2026-06-01T00:00:00.000Z'),DAY=86400000
const at=days=>new Date(NOW-days*DAY).toISOString()
const row=(id,over={})=>({id,track:'project',branch:'',session:'s1',key:'',text:'记忆 '+id,state:'active',pin:false,rev:1,created:at(1),updated:at(1),expires:'',tags:[],...over})

// 假 store：只记录 change 调用，不碰磁盘；fail 里按 id 指定要抛出的错误。
function fakeStore(fail={}){
  const calls=[]
  return {calls,change(cwd,input,source,sid){
    calls.push({cwd,input,source,sid})
    if(Object.hasOwn(fail,input.id))throw fail[input.id]
    return {...input,state:'archived'}
  }}
}
const CWD='/tmp/zhiye-project'

test('同范围同 key 的多条已确认合并，keep 取 updated 最新',()=>{
  const rows=[
    row('a',{key:'server.port',text:'8080',updated:at(3)}),
    row('b',{key:'server.port',text:'8080',updated:at(1)}),
    row('c',{key:'server.port',text:'8080',updated:at(2)}),
    row('p',{key:'server.port',text:'8080',state:'pending'}),
    row('z',{key:'server.port',text:'8080',state:'archived'})
  ]
  const p=plan(rows,{now:NOW})
  assert.deepEqual(p.merges,[{keep:'b',drop:['c','a'],reason:'同范围同 key「server.port」有 3 条已确认，建议归档其中 2 条。',revs:{c:1,a:1}}])
  assert.deepEqual(p.stale,[])
  assert.deepEqual(p.conflicts,[])
  assert.deepEqual(p.stats,{scanned:5,duplicates:2,stale:0})
})

test('规范化正文相同合并，跨范围不合并',()=>{
  const rows=[
    row('x',{key:'deploy.port',text:'Port 8080',updated:at(2)}),
    row('y',{text:'  port  8080 ',updated:at(1)}),
    row('u',{track:'user',text:'port 8080',updated:at(0)}),
    row('w',{branch:'dev',text:'port 8080',updated:at(0)}),
    row('v',{text:'port 8081',updated:at(1)})
  ]
  const p=plan(rows,{now:NOW})
  assert.deepEqual(p.merges,[{keep:'y',drop:['x'],reason:'有 2 条规范化正文相同，建议归档其中 1 条。',revs:{x:1}}])
  assert.deepEqual(p.conflicts,[])
  assert.deepEqual(p.stats,{scanned:5,duplicates:1,stale:0})
})

test('keep 取最新；updated 相同比 rev、id，结果与输入顺序无关',()=>{
  const rows=[
    row('n3',{text:'同一条',updated:at(3),rev:2}),
    row('n1',{text:'同一条',updated:at(2)}),
    row('n5',{text:'同一条',updated:at(4)}),
    row('n2',{text:'同一条',updated:at(3),rev:5}),
    row('n4',{text:'同一条',updated:at(4)})
  ]
  const p=plan(rows,{now:NOW})
  assert.deepEqual(p.merges,[{keep:'n1',drop:['n2','n3','n4','n5'],reason:'有 5 条规范化正文相同，建议归档其中 4 条。',revs:{n2:5,n3:2,n4:1,n5:1}}])
  assert.deepEqual(plan(rows.slice().reverse(),{now:NOW}),p)
  assert.deepEqual(plan([rows[3],rows[0],rows[4],rows[2],rows[1]],{now:NOW}),p)
})

test('置顶不被判 stale，置顶也不进 drop',()=>{
  const rows=[
    row('pin',{text:'置顶旧事实',pin:true,updated:at(200)}),
    row('old',{text:'普通旧事实',updated:at(200)}),
    row('fresh',{text:'新事实',updated:at(1)}),
    row('q1',{text:'重复事实',pin:true,updated:at(3)}),
    row('q2',{text:'重复事实',updated:at(1)}),
    row('q3',{text:'重复事实',updated:at(2)})
  ]
  const p=plan(rows,{now:NOW})
  assert.deepEqual(p.stale,['old'])
  assert.deepEqual(p.merges,[{keep:'q2',drop:['q3'],reason:'有 3 条规范化正文相同，建议归档其中 1 条。',revs:{q3:1}}])
  assert.deepEqual(p.stats,{scanned:6,duplicates:1,stale:1})
  // 置顶且不是最新：keep 仍取最新，但置顶那条留在原地，不建议归档。
  const two=plan([row('q1',{text:'重复事实',pin:true,updated:at(3)}),row('q2',{text:'重复事实',updated:at(1)})],{now:NOW})
  assert.deepEqual(two.merges,[])
})

test('staleDays 边界：早于阈值才算，恰好等于不算',()=>{
  const edge=NOW-90*DAY
  const rows=[
    row('exact',{text:'正好九十天',updated:new Date(edge).toISOString()}),
    row('older',{text:'早一毫秒',updated:new Date(edge-1).toISOString()}),
    row('newer',{text:'晚一毫秒',updated:new Date(edge+1).toISOString()}),
    row('now',{text:'此刻',updated:new Date(NOW).toISOString()}),
    row('before',{text:'刚才',updated:new Date(NOW-1).toISOString()})
  ]
  assert.deepEqual(plan(rows,{now:NOW}).stale,['older'])
  assert.deepEqual(plan(rows,{now:new Date(NOW)}).stale,['older'])
  assert.deepEqual(plan(rows,{now:NOW,staleDays:0}).stale,['older','exact','newer','before'])
  assert.deepEqual(plan(rows,{now:NOW,staleDays:365}).stale,[])
  assert.deepEqual(plan(rows,{now:NOW,staleDays:0}).stats.stale,4)
  for(const staleDays of [-1,NaN,'90',Infinity])assert.throws(()=>plan(rows,{now:NOW,staleDays}),Notice)
})

test('冲突只报告：同范围同 key 正文不同，不合并、不归档',()=>{
  const rows=[
    row('a',{key:'server.port',text:'8080',updated:at(2)}),
    row('p',{key:'server.port',text:'9090',state:'pending',updated:at(1)}),
    row('b',{key:'server.port',text:'7070',updated:at(3)}),
    row('u',{track:'user',key:'server.port',text:'3000',updated:at(1)}),
    row('c',{text:'8080',updated:at(1)})
  ]
  const p=plan(rows,{now:NOW})
  assert.deepEqual(p.merges,[])
  assert.deepEqual(p.conflicts,[
    {a:'p',b:'a',reason:'同 key「server.port」正文不同（待确认与已确认），请人工核对。'},
    {a:'p',b:'b',reason:'同 key「server.port」正文不同（待确认与已确认），请人工核对。'},
    {a:'a',b:'b',reason:'同 key「server.port」正文不同（已确认与已确认），请人工核对。'}
  ])
  assert.deepEqual(p.stale,[])
  assert.deepEqual(p.stats,{scanned:5,duplicates:0,stale:0})
  const store=fakeStore()
  assert.deepEqual(applyPlan(store,CWD,p,{source:'测试整理',sid:'sid-1'}),{archived:[],failed:[]})
  assert.deepEqual(store.calls,[])
})

test('applyPlan 逐条归档 drop 并收集失败；stale 与 conflicts 不处理',()=>{
  const rows=[
    row('k',{key:'fact',text:'同一条事实',updated:at(1)}),
    row('d1',{key:'fact',text:'同一条事实',updated:at(2),rev:3}),
    row('d2',{key:'fact',text:'同一条事实',updated:at(3),rev:4}),
    row('d3',{key:'fact',text:'同一条事实',updated:at(4),rev:5}),
    row('s',{text:'很久没更新的事实',updated:at(200)}),
    row('c1',{key:'other',text:'旧值',updated:at(2)}),
    row('c2',{key:'other',text:'新值',state:'pending',updated:at(1)})
  ]
  const p=plan(rows,{now:NOW})
  assert.deepEqual(p.merges,[{keep:'k',drop:['d1','d2','d3'],reason:'同范围同 key「fact」有 4 条已确认，建议归档其中 3 条。',revs:{d1:3,d2:4,d3:5}}])
  assert.deepEqual(p.stale,['s'])
  assert.deepEqual(p.conflicts.map(c=>[c.a,c.b]),[['c2','c1']])

  // 一条被并发修改（Notice），一条是普通错误：都记入 failed，后面的条目继续尝试。
  const store=fakeStore({d2:new Notice('条目已变化，请刷新。'),d3:new Error('磁盘已满')})
  const result=applyPlan(store,CWD,p,{source:'测试整理',sid:'sid-1'})
  assert.deepEqual(result.archived,['d1'])
  assert.deepEqual(result.failed,[
    {id:'d2',error:'条目已变化，请刷新。'},
    {id:'d3',error:'记忆库不可用，请检查目录、格式或备份。'}
  ])
  assert.deepEqual(store.calls,[
    {cwd:CWD,input:{action:'archive',id:'d1',rev:3},source:'测试整理',sid:'sid-1'},
    {cwd:CWD,input:{action:'archive',id:'d2',rev:4},source:'测试整理',sid:'sid-1'},
    {cwd:CWD,input:{action:'archive',id:'d3',rev:5},source:'测试整理',sid:'sid-1'}
  ])
  assert.ok(store.calls.every(c=>c.input.action==='archive'))

  // 全部成功时 archived 按方案顺序返回；source 缺省为「睡眠整理」。
  const ok=fakeStore()
  assert.deepEqual(applyPlan(ok,CWD,p),{archived:['d1','d2','d3'],failed:[]})
  assert.deepEqual(ok.calls.map(c=>[c.source,c.sid]),[['睡眠整理',undefined],['睡眠整理',undefined],['睡眠整理',undefined]])
})

test('applyPlan 拒绝缺版本号、重复 id 与非法参数',()=>{
  const store=fakeStore()
  const hand={merges:[{keep:'k',drop:['d1'],reason:'手工方案'},{keep:'k2',drop:['d1','d2'],reason:'手工方案',revs:{d2:2}}]}
  assert.deepEqual(applyPlan(store,CWD,hand),{archived:['d2'],failed:[{id:'d1',error:'缺少条目版本号，请重新生成整理方案。'}]})
  assert.deepEqual(store.calls,[{cwd:CWD,input:{action:'archive',id:'d2',rev:2},source:'睡眠整理',sid:undefined}])
  assert.throws(()=>applyPlan(null,CWD,hand),Notice)
  assert.throws(()=>applyPlan({},CWD,hand),Notice)
  assert.throws(()=>applyPlan(store,CWD,null),Notice)
  assert.throws(()=>applyPlan(store,CWD,{merges:[{keep:'k'}]}),Notice)
  assert.throws(()=>applyPlan(store,CWD,{merges:'x'}),Notice)
  assert.deepEqual(store.calls.length,1)
})

test('plan 是纯函数：不改入参、重复调用一致、只建议归档且不写磁盘',()=>{
  const rows=[
    row('a',{key:'server.port',text:'8080',updated:at(120)}),
    row('b',{key:'server.port',text:'8080',updated:at(1),rev:2}),
    row('s',{text:'旧事实',updated:at(200)}),
    row('c1',{key:'other',text:'旧值',updated:at(2)}),
    row('c2',{key:'other',text:'新值',state:'pending',updated:at(1)})
  ]
  const before=structuredClone(rows)
  const p=plan(rows,{now:NOW})
  assert.deepEqual(rows,before)
  assert.deepEqual(plan(rows,{now:NOW}),p)
  assert.deepEqual(Object.keys(p),['merges','stale','conflicts','stats'])
  assert.deepEqual(p.merges,[{keep:'b',drop:['a'],reason:'同范围同 key「server.port」有 2 条已确认，建议归档其中 1 条。',revs:{a:1}}])
  assert.deepEqual(Object.keys(p.merges[0]),['keep','drop','reason','revs'])
  // a 既是重复又长期未更新：两处都会出现，applyPlan 只因合并而归档它。
  assert.deepEqual(p.stale,['s','a'])
  assert.deepEqual(p.conflicts.map(c=>[c.a,c.b]),[['c2','c1']])
  assert.deepEqual(p.stats,{scanned:5,duplicates:1,stale:2})
  assert.ok(!/"action"|delete|删除/.test(JSON.stringify(p)))
  const store=fakeStore()
  applyPlan(store,CWD,p,{source:'测试整理',sid:'sid-1'})
  assert.deepEqual(store.calls.map(c=>c.input.id),['a'])
  assert.deepEqual(fs.readdirSync(sandbox),[])
})

test('minSimilarity 只报告疑似重复，永不合并',()=>{
  const rows=[
    row('s1',{text:'开发服务器端口是 8080',updated:at(2)}),
    row('s2',{text:'开发服务器端口是 8081',updated:at(1)}),
    row('s3',{track:'user',text:'开发服务器端口是 8080',updated:at(1)})
  ]
  assert.deepEqual(plan(rows,{now:NOW}).conflicts,[])
  const p=plan(rows,{now:NOW,minSimilarity:0.7})
  assert.deepEqual(p.conflicts,[{a:'s2',b:'s1',reason:'正文相似度 0.88，疑似重复，请人工核对。'}])
  assert.deepEqual(p.merges,[])
  assert.deepEqual(plan(rows,{now:NOW,minSimilarity:0.95}).conflicts,[])
  for(const minSimilarity of [0,1.5,'0.5',NaN,-0.2])assert.throws(()=>plan(rows,{now:NOW,minSimilarity}),Notice)
})

test('keep 在同组有未过期条目时不会选中已过期条目',()=>{
  const rows=[
    row('e1',{text:'会过期的重复',updated:at(1),expires:'2026-05-01'}),
    row('v1',{text:'会过期的重复',updated:at(2)}),
    row('e2',{text:'都过期',updated:at(1),expires:'2026-05-01'}),
    row('e3',{text:'都过期',updated:at(2),expires:'2026-05-02'})
  ]
  const p=plan(rows,{now:NOW})
  // 第一组有未过期的 v1：保留 v1，归档已过期的 e1（哪怕 e1 更新）。
  // 第二组全部过期：退回「取 updated 最新」，e2（1 天前）比 e3（2 天前）新。
  assert.deepEqual(p.merges.map(m=>[m.keep,m.drop]).sort(),[['e2',['e3']],['v1',['e1']]])
  assert.deepEqual(p.stats.duplicates,2)
})

test('非法参数抛 Notice，残缺条目被跳过',()=>{
  const rows=[row('a',{text:'有效'})]
  assert.throws(()=>plan(null),Notice)
  assert.throws(()=>plan({}),Notice)
  assert.throws(()=>plan(rows,{now:NaN}),Notice)
  assert.throws(()=>plan(rows,{now:'2026-06-01'}),Notice)
  assert.throws(()=>plan(rows,{now:1e16}),Notice)
  const messy=[null,'x',{id:'ok',text:'有效',state:'active',updated:at(1),created:at(1),rev:1},{id:'ok',text:'重复 id',state:'active',updated:at(1),created:at(1),rev:1},{id:'bad',text:'没有时间'},{id:'bad2',text:123,updated:at(1),created:at(1)}]
  const p=plan(messy,{now:NOW})
  assert.deepEqual(p.merges,[])
  assert.deepEqual(p.conflicts,[])
  assert.deepEqual(p.stale,[])
  assert.deepEqual(p.stats,{scanned:6,duplicates:0,stale:0})
})
