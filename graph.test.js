import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Notice} from './lib/disk.js'
import {buildGraph,neighbors,spread,clusters} from './lib/graph.js'

const row=over=>({id:'x',track:'project',branch:'',text:'',key:'',tags:[],expires:'',state:'active',pin:false,rev:1,
  created:'2026-01-01T00:00:00.000Z',updated:'2026-01-01T00:00:00.000Z',history:[],verified:'unverified',expired:false,...over})
const edge=(from,to,weight,reasons)=>({from,to,weight,reasons})
const weights=g=>Object.fromEntries(g.nodes.map(n=>[n.id,n.weight]))
// a — b — c — d：同 key（10）、共享标签（3）、同 key（10），正文均为单字不产生相邻字重合
const chain=()=>[
  row({id:'a',key:'ka',text:'甲'}),
  row({id:'b',key:'ka',tags:['t'],text:'乙'}),
  row({id:'c',key:'kd',tags:['t'],text:'丙'}),
  row({id:'d',key:'kd',text:'丁'}),
]

test('同 key 建边：权重 10，键名规范化后比较，空 key 不算',()=>{
  const g=buildGraph([
    row({id:'a',key:'server.port',text:'服务器端口是 9000'}),
    row({id:'b',key:' Server.Port ',text:'接口文档在这里'}),
    row({id:'c',key:'',text:'甲乙丙'}),
    row({id:'d',key:'',text:'丁戊己'}),
    row({id:'e',key:'other',text:'庚辛壬'}),
  ])
  assert.deepEqual(g.edges,[edge('a','b',10,['同 key server.port'])])
  assert.deepEqual(weights(g),{a:10,b:10,c:0,d:0,e:0})
  assert.deepEqual(g.nodes[0],{id:'a',track:'project',state:'active',pin:false,key:'server.port',tags:[],weight:10})
})

test('共享标签：每个 3 分，上限 9 分，理由列出全部共享标签',()=>{
  const g=buildGraph([
    row({id:'a',tags:['部署','服务器','端口','备份'],text:'甲'}),
    row({id:'b',tags:['部署','服务器','端口','备份'],text:'乙'}),
    row({id:'c',tags:['部署'],text:'丙'}),
  ])
  assert.deepEqual(g.edges,[
    edge('a','b',9,['共享标签 备份、服务器、端口、部署']),
    edge('a','c',3,['共享标签 部署']),
    edge('b','c',3,['共享标签 部署']),
  ])
  assert.deepEqual(weights(g),{a:12,b:12,c:6})
})

test('正文相邻字重合：满 2 处才建边，每处 1 分，上限 5 分',()=>{
  const g=buildGraph([
    row({id:'a',text:'服务器端口是 9000'}),
    row({id:'b',text:'端口配置在服务器'}),
    row({id:'c',text:'端口'}),
    row({id:'d',text:'服务'}),
  ])
  // a∩b=端口、服务、务器（3 处）；c、d 各只与别人重合 1 处，不建边
  assert.deepEqual(g.edges,[edge('a','b',3,['相邻字 务器、服务、端口'])])
  assert.deepEqual(weights(g),{a:3,b:3,c:0,d:0})

  const capped=buildGraph([
    row({id:'e',text:'记忆关联图谱构建方案'}),
    row({id:'f',text:'记忆关联图谱构建方案'}),
  ])
  assert.deepEqual(capped.edges,[edge('e','f',5,['相邻字 关联、图谱、建方、忆关、方案'])])

  const latin=buildGraph([
    row({id:'g',text:'server port 8080'}),
    row({id:'h',text:'port 8080 is open'}),
  ])
  assert.deepEqual(latin.edges,[edge('g','h',2,['相邻字 8080、port'])])
})

test('三种来源叠加：同 key 10 + 标签 3 + 相邻字 3',()=>{
  const g=buildGraph([
    row({id:'a',key:'port',tags:['部署'],text:'服务器端口是 9000'}),
    row({id:'b',key:'port',tags:['部署'],text:'端口配置在服务器'}),
  ])
  assert.deepEqual(g.edges,[edge('a','b',16,['同 key port','共享标签 部署','相邻字 务器、服务、端口'])])
})

test('过期、归档、待确认的条目不参与建边',()=>{
  const rows=[
    row({id:'a',key:'k',tags:['t'],text:'甲乙丙'}),
    row({id:'b',key:'k',tags:['t'],text:'丁戊己'}),
    row({id:'x',key:'k',tags:['t'],text:'甲乙丙',expired:true}),
    row({id:'y',key:'k',tags:['t'],text:'甲乙丙',state:'archived'}),
    row({id:'z',key:'k',tags:['t'],text:'甲乙丙',state:'pending'}),
  ]
  const g=buildGraph(rows)
  assert.deepEqual(g.edges,[edge('a','b',13,['同 key k','共享标签 t'])])
  assert.deepEqual(g.nodes.map(n=>n.id),['a','b','x','y','z'])
  assert.deepEqual(g.nodes.map(n=>n.state),['active','active','active','archived','pending'])
  assert.deepEqual(weights(g),{a:13,b:13,x:0,y:0,z:0})
  for(const n of g.nodes)assert.deepEqual(Object.keys(n).sort(),['id','key','pin','state','tags','track','weight'])
  assert.ok(g.edges.every(e=>!['x','y','z'].includes(e.from)&&!['x','y','z'].includes(e.to)))
})

test('缺少 expired 字段时按 expires 回算，过期同样不建边',()=>{
  const past=new Date(Date.now()-86400000).toISOString().slice(0,10)
  const future=new Date(Date.now()+86400000).toISOString().slice(0,10)
  const raw=over=>{const r=row(over);delete r.expired;return r}
  const g=buildGraph([
    raw({id:'a',key:'k',expires:past}),
    raw({id:'b',key:'k',expires:future}),
    raw({id:'c',key:'k'}),
  ])
  assert.deepEqual(g.edges,[edge('b','c',10,['同 key k'])])
  assert.deepEqual(weights(g),{a:0,b:10,c:10})
})

test('neighbors：深度逐跳扩展、上限截断、路径从起点算起',()=>{
  const g=buildGraph(chain())
  assert.deepEqual(g.edges,[edge('a','b',10,['同 key ka']),edge('c','d',10,['同 key kd']),edge('b','c',3,['共享标签 t'])])
  assert.deepEqual(neighbors(g,'a'),[{id:'b',weight:10,path:['a','b']}])
  assert.deepEqual(neighbors(g,'a',{depth:1}),[{id:'b',weight:10,path:['a','b']}])
  assert.deepEqual(neighbors(g,'a',{depth:2}),[{id:'c',weight:13,path:['a','b','c']},{id:'b',weight:10,path:['a','b']}])
  assert.deepEqual(neighbors(g,'a',{depth:3}),[
    {id:'d',weight:23,path:['a','b','c','d']},
    {id:'c',weight:13,path:['a','b','c']},
    {id:'b',weight:10,path:['a','b']},
  ])
  assert.deepEqual(neighbors(g,'a',{depth:3,limit:2}),[
    {id:'d',weight:23,path:['a','b','c','d']},
    {id:'c',weight:13,path:['a','b','c']},
  ])
  // 边是无向的，从另一端查得到同一权重
  assert.deepEqual(neighbors(g,'d'),[{id:'c',weight:10,path:['d','c']}])
  assert.deepEqual(neighbors(g,'b'),[{id:'a',weight:10,path:['b','a']},{id:'c',weight:3,path:['b','c']}])
  assert.deepEqual(neighbors(g,'a',{depth:0}),[])
  assert.deepEqual(neighbors(g,'a',{limit:0}),[])
  assert.deepEqual(neighbors(g,'不存在'),[])
})

test('neighbors：更深的路线更重时覆盖浅层结果',()=>{
  const g=buildGraph([
    row({id:'p',key:'kp',text:'服务器端口是 9000'}),
    row({id:'m',key:'kp',tags:['t'],text:'甲'}),
    row({id:'t',tags:['t'],text:'服务器部署'}),
  ])
  assert.deepEqual(g.edges,[edge('m','p',10,['同 key kp']),edge('m','t',3,['共享标签 t']),edge('p','t',2,['相邻字 务器、服务'])])
  assert.deepEqual(neighbors(g,'p',{depth:1}),[{id:'m',weight:10,path:['p','m']},{id:'t',weight:2,path:['p','t']}])
  assert.deepEqual(neighbors(g,'p',{depth:2}),[{id:'t',weight:13,path:['p','m','t']},{id:'m',weight:10,path:['p','m']}])
})

test('spread：沿边扩散并逐跳衰减',()=>{
  const rows=chain()
  assert.deepEqual(spread(rows,['a'],{depth:2}),[{id:'b',score:0.3,via:'a'},{id:'c',score:0.0415,via:'b'}])
  const deep=spread(rows,['a'],{depth:3})
  assert.deepEqual(deep,[
    {id:'b',score:0.3,via:'a'},
    {id:'c',score:0.0415,via:'b'},
    {id:'d',score:0.0125,via:'c'},
  ])
  assert.ok(deep[0].score>deep[1].score&&deep[1].score>deep[2].score)
  // 起点本身不返回；多条起点各自扩散
  assert.deepEqual(spread(rows,['b'],{depth:1}),[{id:'a',score:0.3,via:'b'},{id:'c',score:0.1385,via:'b'}])
  assert.deepEqual(spread(rows,['b'],{depth:1,limit:1}),[{id:'a',score:0.3,via:'b'}])
  assert.deepEqual(spread(rows,['a','b'],{depth:1}),[{id:'c',score:0.1385,via:'b'}])
  // 衰减系数可调：不衰减时同 key 的边传导一半
  assert.deepEqual(spread(rows,['a'],{depth:2,decay:1}),[{id:'b',score:0.5,via:'a'},{id:'c',score:0.1154,via:'b'}])
  assert.deepEqual(spread(rows,['a'],{depth:0}),[])
  assert.deepEqual(spread(rows,[]),[])
  assert.deepEqual(spread(rows,['不存在']),[])
})

test('spread：过期与归档的条目不会被扩散出来',()=>{
  const rows=[
    row({id:'a',key:'k',text:'甲乙丙'}),
    row({id:'x',key:'k',text:'丁戊己',expired:true}),
    row({id:'y',key:'k',text:'庚辛壬',state:'archived'}),
  ]
  assert.deepEqual(spread(rows,['a']),[])
  assert.deepEqual(spread(rows,['y']),[])
})

test('clusters：连通分量按大小倒序，孤立点自成一份',()=>{
  const graph={
    nodes:[{id:'a'},{id:'b'},{id:'c'},{id:'d'},{id:'e'},{id:'f'}],
    edges:[{from:'a',to:'b',weight:1},{from:'c',to:'b',weight:1},{from:'e',to:'d',weight:1},{from:'x',to:'y',weight:1}],
  }
  assert.deepEqual(clusters(graph),[['a','b','c'],['d','e'],['f']])

  const rows=[
    row({id:'a',key:'ka',text:'甲'}),
    row({id:'b',key:'ka',text:'乙'}),
    row({id:'c',tags:['t'],text:'丙'}),
    row({id:'d',tags:['t'],text:'丁'}),
    row({id:'e',key:'ke',text:'戊'}),
    row({id:'f',state:'archived',key:'ka',text:'己'}),
  ]
  assert.deepEqual(clusters(buildGraph(rows)),[['a','b'],['c','d'],['e'],['f']])
})

test('成环、自环、重复边、零权重边都不会让遍历死循环',()=>{
  const graph={
    nodes:[{id:'a'},{id:'b'},{id:'c'},{id:'d'}],
    edges:[
      edge('a','b',10,['同 key k']),
      edge('b','c',3,['共享标签 t']),
      edge('c','a',5,['相邻字 端口、服务']),   // a→b→c→a 成环
      edge('a','a',10,['自环']),
      edge('a','b',4,['重复边，权重更低']),
      edge('b','a',10,['反向重复边']),
      edge('c','d',0,[]),
      edge('x','y',10,['指向不存在的节点']),
    ],
  }
  assert.deepEqual(clusters(graph),[['a','b','c'],['d']])
  // 重复边取最强权重，自环与零权重边不参与遍历
  assert.deepEqual(neighbors(graph,'a',{depth:1}),[{id:'b',weight:10,path:['a','b']},{id:'c',weight:5,path:['a','c']}])
  assert.deepEqual(neighbors(graph,'a',{depth:3}),[{id:'c',weight:13,path:['a','b','c']},{id:'b',weight:10,path:['a','b']}])
  assert.deepEqual(neighbors(graph,'d',{depth:3}),[])

  // 真实行构成的三元环：a—b 同 key、b—c 共享标签、a—c 正文重合
  const rows=[
    row({id:'a',key:'k',text:'服务器端口是 9000'}),
    row({id:'b',key:'k',tags:['t'],text:'甲'}),
    row({id:'c',tags:['t'],text:'服务器部署'}),
  ]
  const g=buildGraph(rows)
  assert.deepEqual(g.edges,[edge('a','b',10,['同 key k']),edge('b','c',3,['共享标签 t']),edge('a','c',2,['相邻字 务器、服务'])])
  assert.deepEqual(clusters(g),[['a','b','c']])
  assert.deepEqual(neighbors(g,'a',{depth:3}),[{id:'c',weight:13,path:['a','b','c']},{id:'b',weight:10,path:['a','b']}])
  assert.deepEqual(spread(rows,['a'],{depth:3}),[{id:'b',score:0.3,via:'a'},{id:'c',score:0.1,via:'a'}])
  assert.deepEqual(spread(rows,['a','b','c'],{depth:3}),[])
})

test('空输入',()=>{
  const g=buildGraph([])
  assert.deepEqual(g,{nodes:[],edges:[]})
  assert.deepEqual(neighbors(g,'a'),[])
  assert.deepEqual(neighbors(g,'a',{depth:3,limit:5}),[])
  assert.deepEqual(spread([],[]),[])
  assert.deepEqual(spread([],['a']),[])
  assert.deepEqual(spread([],['a'],{limit:0,depth:0}),[])
  assert.deepEqual(clusters(g),[])
  assert.deepEqual(clusters({nodes:[],edges:[]}),[])
})

test('非法输入抛 Notice，中文说明',()=>{
  const g=buildGraph(chain())
  assert.throws(()=>buildGraph(null),Notice)
  assert.throws(()=>buildGraph(null),/关联图需要记忆条目数组。/)
  assert.throws(()=>buildGraph([{text:'没有编号'}]),/记忆条目缺少编号/)
  assert.throws(()=>neighbors({},'a'),/关联图格式不正确。/)
  assert.throws(()=>neighbors(g,''),/需要记忆条目编号。/)
  assert.throws(()=>neighbors(g,'a',{depth:-1}),/关联深度/)
  assert.throws(()=>neighbors(g,'a',{depth:1.5}),/关联深度/)
  assert.throws(()=>neighbors(g,'a',{limit:-1}),/关联数量上限/)
  assert.throws(()=>spread([],'a'),/扩散起点/)
  assert.throws(()=>spread([],[],{depth:-1}),/扩散深度/)
  assert.throws(()=>spread([],[],{decay:2}),/衰减系数/)
  assert.throws(()=>clusters(null),/关联图格式不正确。/)
})

test('重复编号只取第一条，结果与行顺序无关',()=>{
  const dup=buildGraph([
    row({id:'a',key:'k',text:'甲'}),
    row({id:'a',key:'other',text:'乙'}),
    row({id:'b',key:'k',text:'丙'}),
  ])
  assert.deepEqual(dup.nodes.map(n=>n.id),['a','b'])
  assert.deepEqual(dup.edges,[edge('a','b',10,['同 key k'])])

  const rows=[
    row({id:'a',key:'k',text:'甲'}),
    row({id:'b',key:'k',tags:['t'],text:'乙'}),
    row({id:'c',tags:['t'],text:'丙'}),
  ]
  const forward=buildGraph(rows),backward=buildGraph([...rows].reverse())
  assert.deepEqual(forward.edges,backward.edges)
  assert.deepEqual(forward.edges,[edge('a','b',10,['同 key k']),edge('b','c',3,['共享标签 t'])])
  assert.deepEqual(weights(forward),weights(backward))
  assert.deepEqual(weights(forward),{a:10,b:13,c:3})
})

test('纯函数：不写磁盘，也不碰正式数据目录',t=>{
  const root=fs.mkdtempSync(join(tmpdir(),'zhiye-graph-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const data=join(root,'home'),before=process.env.DSH_HOME
  process.env.DSH_HOME=data
  try{
    const rows=chain()
    const g=buildGraph(rows)
    neighbors(g,'a',{depth:3})
    spread(rows,['a'],{depth:3})
    clusters(g)
    assert.equal(fs.existsSync(data),false)
    assert.deepEqual(fs.readdirSync(root),[])
  }finally{
    if(before===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=before
  }
})
