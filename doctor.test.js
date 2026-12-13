import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {inspect,LIMITS} from './lib/doctor.js'
import {Notice,identity,withLock} from './lib/disk.js'
import {createStore} from './lib/store.js'

const NOW=Date.parse('2026-12-13T00:00:00Z')
const DAY=86400000
const MB=1024*1024
const ORDER=['pending','expired','pin','multi-key','duplicates','stale','journal','lock','switches','version']
const ago=days=>new Date(NOW-days*DAY).toISOString()

function fixture(t){
  const root=fs.mkdtempSync(join(tmpdir(),'zhiye-doctor-'))
  t.after(()=>{
    assert.equal(resolve(dirname(root)),resolve(tmpdir()))
    assert.match(basename(root),/^zhiye-doctor-/)
    fs.rmSync(root,{recursive:true,force:true})
  })
  return root
}

let seq=0
function row(over={}){
  const n=++seq
  return {id:'row-'+n,track:'project',branch:'',key:'',tags:[],text:'记忆条目 '+n,source:'测试',session:'s1',created:ago(0),updated:ago(0),expires:'',state:'active',rev:1,history:[],pin:false,verified:'unverified',checked:'',...over}
}

// 每次体检都核对返回结构：10 项齐全、顺序固定、detail 带数字。
function shape(r){
  assert.deepEqual(r.checks.map(c=>c.id),ORDER)
  assert.equal(r.ok,r.checks.every(c=>c.level==='ok'))
  for(const c of r.checks){
    assert.deepEqual(Object.keys(c),['id','level','title','detail'])
    assert.ok(['ok','warn','bad'].includes(c.level),c.id+' 的 level 不合法')
    assert.ok(c.title.length>0)
    assert.match(c.detail,/\d/,c.id+' 的 detail 没有数字：'+c.detail)
    assert.match(c.detail,/[，。]$/,c.id+' 的 detail 应以全角标点结尾')
    assert.doesNotMatch(c.detail,/[\p{Script=Han}][,;:!?]|[,;:!?][\p{Script=Han}]/u,c.id+' 的 detail 混入了半角标点：'+c.detail)
  }
  assert.equal(r.stats.warn,r.checks.filter(c=>c.level==='warn').length)
  assert.equal(r.stats.bad,r.checks.filter(c=>c.level==='bad').length)
  return r
}

function run(root,over={}){
  return shape(inspect({
    rows:[],
    journalStats:{sessions:0,turns:0,bytes:0,oldest:null,newest:null},
    settings:{autoRecall:true,capture:true,autoAccept:true},
    lockPath:join(root,'.writing'),
    now:NOW,
    version:'1.0.0-rc.11',
    ...over,
  }))
}

const level=(r,id)=>r.checks.find(c=>c.id===id).level
const detail=(r,id)=>r.checks.find(c=>c.id===id).detail
const only=(r,id,expected='warn')=>{
  for(const c of r.checks)assert.equal(c.level,c.id===id?expected:'ok',c.id+'：'+c.detail)
  assert.equal(r.ok,false)
}
const pinCostOf=rows=>60+rows.filter(r=>r.state==='active'&&r.pin).reduce((n,r)=>n+JSON.stringify({id:r.id,track:r.track,text:r.text,verify:r.verified||'unverified'}).length+1,0)

test('全部正常：真实记忆库加完整输入时 10 项全为 ok',t=>{
  const root=fixture(t),s=createStore(root,()=>'')
  const add=(text,extra={})=>s.change(root,{action:'approve',id:s.change(root,{action:'propose',text,...extra},'测试','s1').id,rev:1},'测试','s1')
  const a=add('项目使用 pnpm 作为包管理器',{key:'pkg.manager',tags:['工具']})
  add('部署在 docker compose 上')
  add('提交信息用中文')
  s.change(root,{action:'pin',id:a.id,rev:a.rev},'测试','s1')
  s.change(root,{action:'propose',text:'测试命令是 npm test'},'测试','s1')
  const {rows,settings}=s.view(root,'s1')
  const r=run(root,{rows,settings,now:Date.now(),journalStats:{sessions:2,turns:30,bytes:4096,oldest:ago(3),newest:ago(0)}})
  assert.equal(r.ok,true)
  assert.deepEqual(r.checks.map(c=>c.level),Array(10).fill('ok'))
  assert.equal(r.stats.rows,4)
  assert.equal(r.stats.pending,1)
  assert.equal(r.stats.active,3)
  assert.equal(r.stats.pinned,1)
  assert.equal(r.stats.pinCost,pinCostOf(rows))
  assert.equal(r.stats.keys,1)
  assert.equal(r.stats.lock,'none')
  assert.equal(r.stats.version,'1.0.0-rc.11')
  assert.equal(r.stats.warn+r.stats.bad,0)
  assert.equal(fs.existsSync(join(root,'.writing')),false)
})

test('全部正常：空记忆库也是 10 项 ok',t=>{
  const r=run(fixture(t))
  assert.equal(r.ok,true)
  assert.equal(r.stats.rows,0)
  assert.equal(r.stats.pinCost,60)
  assert.equal(detail(r,'pin'),'置顶 0 条，占用 60／2400 字符（2.5%），提醒线 80.0%，剩余 2340 字符。')
})

test('待确认积压：20 条以内 ok，超过 20 条 warn',t=>{
  const root=fixture(t)
  const at=n=>run(root,{rows:Array.from({length:n},(_,i)=>row({state:'pending',text:'待确认 '+i,created:ago(i)}))})
  assert.equal(level(at(20),'pending'),'ok')
  const r=at(21)
  only(r,'pending')
  assert.equal(r.stats.pending,21)
  assert.match(detail(r,'pending'),/待确认 21 条，超过提醒线 20 条（占全部 21 条的 100.0%），最早一条已等待 20 天。/)
  only(at(200),'pending')
})

test('过期未处理：已确认和待确认都算，归档和当天到期不算',t=>{
  const root=fixture(t)
  assert.equal(level(run(root,{rows:[
    row({expires:'2026-12-13'}),
    row({expires:'2027-01-01'}),
    row({expires:''}),
    row({expires:'2026-01-01',state:'archived'}),
  ]}),'expired'),'ok')
  const r=run(root,{rows:[
    row({expires:'2026-12-12',expired:false}),
    row({expires:'2026-12-01',state:'pending'}),
    row({expires:'2026-12-01',state:'archived'}),
    row({}),
  ]})
  only(r,'expired')
  assert.equal(r.stats.expired,2)
  assert.equal(detail(r,'expired'),'过期未处理 2 条：已确认 1 条、待确认 1 条（最早到期 2026-12-01，最久已过期 12 天）。')
})

test('置顶预算：与 store 的预算校验一致，超 80% warn，超出预算 bad',t=>{
  const root=fixture(t),s=createStore(root,()=>'')
  const rows=[]
  for(let i=0;i<8;i++){
    const p=s.change(root,{action:'propose',text:'条目'+i+' '+'x'.repeat(203)},'测试','s1')
    rows.push(s.change(root,{action:'approve',id:p.id,rev:p.rev},'测试','s1'))
  }
  for(let i=0;i<7;i++)rows[i]=s.change(root,{action:'pin',id:rows[i].id,rev:rows[i].rev},'测试','s1')
  assert.throws(()=>s.change(root,{action:'pin',id:rows[7].id,rev:rows[7].rev},'测试','s1'),/置顶预算不足/)
  const view=s.view(root,'s1').rows
  assert.equal(pinCostOf(view),60+7*303)
  const r=run(root,{rows:view})
  only(r,'pin')
  assert.equal(r.stats.pinned,7)
  assert.equal(r.stats.pinCost,2181)
  assert.match(detail(r,'pin'),/置顶 7 条，占用 2181／2400 字符（90.9%），超过提醒线 80.0%，剩余 219 字符。/)
  const over=run(root,{rows:[...view,{...view[7],pin:true}]})
  assert.equal(level(over,'pin'),'bad')
  assert.equal(over.stats.pinCost,2484)
  assert.equal(over.ok,false)
  assert.match(detail(over,'pin'),/已超出预算 84 字符/)
})

test('置顶预算：80% 和 100% 两个边界按占用字符判定',t=>{
  const root=fixture(t)
  const two=(a,b)=>[row({id:'p1',pin:true,text:'x'.repeat(a)}),row({id:'p2',pin:true,text:'y'.repeat(b)})]
  for(const [a,b,cost,want] of [[868,868,1920,'ok'],[869,868,1921,'warn'],[1108,1108,2400,'warn'],[1109,1108,2401,'bad']]){
    const rows=two(a,b),r=run(root,{rows})
    assert.equal(pinCostOf(rows),cost)
    assert.equal(r.stats.pinCost,cost)
    assert.equal(level(r,'pin'),want,String(cost))
  }
  const expiredPin=run(root,{rows:[row({pin:true,expires:'2026-01-01'}),row({pin:true})]})
  assert.equal(level(expiredPin,'pin'),'ok')
  assert.equal(expiredPin.stats.pinned,1)
  assert.match(detail(expiredPin,'pin'),/另有 1 条置顶已过期不计入/)
})

test('同 key 多值：按范围分组，大小写和空格不区分，归档和空 key 不算',t=>{
  const root=fixture(t)
  const rows=[
    row({key:'server.port',text:'端口 8080'}),
    row({key:' Server.Port ',state:'pending',text:'端口 9090'}),
    row({key:'server.port',track:'global',text:'全局端口 8080'}),
    row({key:'server.port',branch:'main',text:'主分支端口 8080'}),
    row({key:'server.port',state:'archived',text:'旧端口 80'}),
    row({key:'db.host',text:'数据库在 localhost'}),
    row({key:'  ',text:'没有事实键'}),
    row({text:'这条没有键'}),
  ]
  const r=run(root,{rows})
  only(r,'multi-key')
  assert.equal(r.stats.keyed,5)
  assert.equal(r.stats.keys,4)
  assert.equal(r.stats.multiKeyGroups,1)
  assert.equal(r.stats.multiKeyRows,2)
  assert.equal(detail(r,'multi-key'),'同 key 多值 1 组，涉及 2 条记忆：「server.port」（2 条：已确认 1、待确认 1）。')
  // 分组口径与 disk.js 的 identity 一致
  const keyed=rows.filter(x=>x.state!=='archived'&&x.key.trim())
  assert.equal(new Set(keyed.map(identity)).size,r.stats.keys)
  assert.equal(level(run(root,{rows:keyed.filter(x=>x.state==='active')}),'multi-key'),'ok')
  const daily=[row({track:'daily',key:'k',created:ago(1),updated:ago(1)}),row({track:'daily',key:'k',created:ago(2),updated:ago(2)})]
  assert.equal(level(run(root,{rows:daily}),'multi-key'),'ok')
  assert.equal(level(run(root,{rows:[...daily,daily[0]]}),'multi-key'),'warn')
})

test('疑似重复：同文、标点空白差异和高度相似都报，不同取值和归档不算',t=>{
  const root=fixture(t)
  const same=run(root,{rows:[
    row({text:'服务器端口是 8080'}),
    row({track:'global',text:'服务器端口是 8080'}),
    row({state:'archived',text:'服务器端口是 8080'}),
  ]})
  only(same,'duplicates')
  assert.equal(same.stats.duplicateGroups,1)
  assert.equal(same.stats.duplicateRows,2)
  assert.equal(same.stats.compared,2)
  assert.match(detail(same,'duplicates'),/疑似重复 1 组，涉及 2 条记忆（相似度阈值 85%，已比对 2 条未归档记忆）：「服务器端口是 8080」与「服务器端口是 8080」（100%）。/)
  const near=run(root,{rows:[
    row({text:'项目使用 pnpm 作为包管理器'}),
    row({text:'本项目使用 pnpm 作为包管理器'}),
    row({text:'Use  PNPM'}),
    row({text:'use pnpm。'}),
  ]})
  only(near,'duplicates')
  assert.equal(near.stats.duplicateGroups,2)
  assert.equal(near.stats.duplicateRows,4)
  const apart=run(root,{rows:[
    row({text:'服务器端口是 8080'}),
    row({text:'服务器端口是 9090'}),
    row({text:'数据库是 PostgreSQL 16'}),
    row({text:'数据库是 MySQL 8'}),
    row({text:'禁止删除日志'}),
    row({text:'每天备份数据库'}),
    row({text:'。。。'}),
  ]})
  assert.equal(level(apart,'duplicates'),'ok')
  assert.match(detail(apart,'duplicates'),/疑似重复 0 组（相似度阈值 85%，已比对 6 条未归档记忆）。/)
  // 句子几乎一样、只有数字不同：取值不同，不算重复
  const values=run(root,{rows:[
    row({text:'PostgreSQL 数据库的端口是 5432'}),
    row({text:'PostgreSQL 数据库的端口是 3306'}),
    row({text:'版本 1.2.3 已发布'}),
    row({text:'版本 1.2.4 已发布'}),
  ]})
  assert.equal(level(values,'duplicates'),'ok')
  // 只有一条带数字时照常比较
  assert.equal(level(run(root,{rows:[row({text:'服务器端口是 8080'}),row({text:'服务器端口是'})]}),'duplicates'),'warn')
  const three=run(root,{rows:[row({text:'同一条记忆'}),row({text:'同一条记忆'}),row({text:'同一条记忆'}),row({text:'另一条记忆'})]})
  assert.equal(three.stats.duplicateGroups,1)
  assert.equal(three.stats.duplicateRows,3)
})

test('疑似重复：未归档超过 2000 条时只比对最近更新的 2000 条',t=>{
  const root=fixture(t)
  const rows=Array.from({length:2100},(_,i)=>row({text:'第 '+i+' 条部署记录，服务器在机房 '+i,updated:ago(i)}))
  const started=Date.now()
  const r=run(root,{rows})
  assert.ok(Date.now()-started<10000,'比对不应拖慢体检')
  assert.equal(level(r,'duplicates'),'ok')
  assert.equal(r.stats.compared,2000)
  assert.match(detail(r,'duplicates'),/已比对最近更新的 2000／2100 条未归档记忆/)
})

test('长期未更新：超过 90 天的未置顶已确认记忆 warn，置顶、待确认、归档不算',t=>{
  const root=fixture(t)
  assert.equal(level(run(root,{rows:[
    row({updated:ago(90)}),
    row({updated:ago(200),pin:true}),
    row({updated:ago(200),state:'pending'}),
    row({updated:ago(200),state:'archived'}),
  ]}),'stale'),'ok')
  const r=run(root,{rows:[row({updated:ago(91)}),row({updated:ago(30)}),row({updated:ago(400),pin:true})]})
  only(r,'stale')
  assert.equal(r.stats.stale,1)
  assert.equal(detail(r,'stale'),'长期未更新 1 条：已确认且未置顶的记忆超过 90 天未更新（占未置顶已确认 2 条的 50.0%），最久 91 天。')
  assert.match(detail(run(root,{rows:[row({updated:ago(30)})]}),'stale'),/未置顶的已确认记忆 1 条，最久未更新 30 天，提醒线 90 天/)
})

test('日志体积：超过 6 MB warn，超过 8 MB 硬上限 bad，缺统计 warn',t=>{
  const root=fixture(t)
  const at=bytes=>run(root,{journalStats:{sessions:35,turns:420,bytes,oldest:ago(30),newest:ago(0)}})
  assert.equal(level(at(6*MB),'journal'),'ok')
  assert.equal(level(at(6*MB+1),'journal'),'warn')
  assert.equal(level(at(8*MB),'journal'),'warn')
  const bad=at(8*MB+1)
  assert.equal(level(bad,'journal'),'bad')
  assert.equal(bad.ok,false)
  assert.equal(detail(at(7*MB),'journal'),'对话日志 7.00 MB，超过提醒线 6.00 MB（硬上限 8.00 MB），共 35 个会话、420 轮对话。')
  assert.equal(detail(bad,'journal'),'对话日志 8.00 MB，已超过硬上限 8.00 MB（提醒线 6.00 MB），共 35 个会话、420 轮对话。')
  assert.equal(detail(at(0),'journal'),'对话日志 0.00 MB，未超过提醒线 6.00 MB，共 35 个会话、420 轮对话。')
  assert.equal(level(run(root,{journalStats:undefined}),'journal'),'warn')
  assert.equal(run(root,{journalStats:undefined}).stats.journalBytes,null)
  assert.equal(level(run(root,{journalStats:{sessions:1,turns:2,bytes:0}}),'journal'),'ok')
})

test('锁残留：没有 owner 的锁目录 warn，写入中的锁 ok，会阻塞写入的锁 bad',t=>{
  const root=fixture(t),lock=join(root,'.writing')
  const at=()=>run(root)
  assert.equal(level(at(),'lock'),'ok')
  assert.equal(at().stats.lock,'none')

  fs.mkdirSync(lock)
  fs.utimesSync(lock,NOW/1000-12,NOW/1000-12)
  let r=at()
  assert.equal(level(r,'lock'),'warn')
  assert.equal(r.stats.lock,'residual')
  assert.match(detail(r,'lock'),/锁目录残留：目录已存在 12.0 秒且没有 owner 标记（0 个文件）/)

  fs.writeFileSync(join(lock,'owner-'+process.pid+'-00000000-0000-0000-0000-000000000000'),'')
  r=at()
  assert.equal(level(r,'lock'),'ok')
  assert.equal(r.stats.lock,'active')
  assert.match(detail(r,'lock'),/锁目录有 owner：进程 [0-9]+ 正在运行/)

  const child=spawnSync(process.execPath,['-e','0'])
  assert.equal(child.status,0)
  fs.rmSync(join(lock,'owner-'+process.pid+'-00000000-0000-0000-0000-000000000000'))
  fs.writeFileSync(join(lock,'owner-'+child.pid+'-00000000-0000-0000-0000-000000000000'),'')
  r=at()
  assert.equal(level(r,'lock'),'warn')
  assert.match(detail(r,'lock'),/owner 进程 [0-9]+ 已不存在/)

  fs.rmSync(join(lock,'owner-'+child.pid+'-00000000-0000-0000-0000-000000000000'))
  fs.writeFileSync(join(lock,'owner'),child.pid+' 1')
  assert.equal(level(at(),'lock'),'warn','旧版 owner 文件')
  fs.writeFileSync(join(lock,'owner'),'invalid')
  assert.match(detail(at(),'lock'),/进程号无效/)

  fs.rmSync(join(lock,'owner'))
  fs.writeFileSync(join(lock,'stray'),'')
  r=at()
  assert.equal(level(r,'lock'),'bad')
  assert.equal(r.stats.lock,'blocked')
  assert.match(detail(r,'lock'),/标记「stray」不是 owner 格式（共 1 个文件）/)

  fs.writeFileSync(join(lock,'second'),'')
  assert.match(detail(at(),'lock'),/锁目录里有 2 个文件（second、stray）/)

  fs.rmSync(lock,{recursive:true})
  fs.writeFileSync(lock,'x'.repeat(64))
  r=at()
  assert.equal(level(r,'lock'),'bad')
  assert.match(detail(r,'lock'),/锁路径存在但不是目录（普通文件，64 字节）/)
  fs.rmSync(lock)

  fs.writeFileSync(join(root,'plain-file'),'x')
  r=run(root,{lockPath:join(root,'plain-file','.writing')})
  assert.equal(level(r,'lock'),'warn')
  assert.equal(r.stats.lock,'unchecked')
  assert.match(detail(r,'lock'),/锁路径无法读取（ENOTDIR）/)

  r=run(root,{lockPath:undefined})
  assert.equal(level(r,'lock'),'warn')
  assert.equal(r.stats.lock,'unchecked')

  // withLock 持有期间体检：锁有 owner，属于正常写入
  withLock(root,()=>{
    const held=at()
    assert.equal(level(held,'lock'),'ok')
    assert.equal(held.stats.lock,'active')
    assert.equal(held.ok,true)
  })
  assert.equal(level(at(),'lock'),'ok')
})

test('自动开关：自动入库与自动召回同时关闭 warn，只关一个 ok',t=>{
  const root=fixture(t)
  const off={autoRecall:false,capture:false,autoAccept:false}
  const r=run(root,{settings:off})
  only(r,'switches')
  assert.equal(r.stats.autoOff,3)
  const said=detail(r,'switches')
  assert.ok(said.startsWith('自动入库与自动召回同时关闭：AI 自主入库 关、自动召回 关、自动采集 关（3 项设置中关闭 3 项），记忆不会自动写入，也不会自动引用。'),said)
  // 注入体检跟着这条走：不注入时说明模型只在调用 zhiye 时读取
  assert.ok(/不注入任何记忆块|本轮注入约/.test(said),said)
  assert.equal(level(run(root,{settings:{autoRecall:false,autoAccept:false}}),'switches'),'warn')
  for(const settings of [{autoAccept:false},{autoRecall:false},{capture:false},{},{autoRecall:true,capture:true,autoAccept:true}]){
    assert.equal(level(run(root,{settings}),'switches'),'ok',JSON.stringify(settings))
  }
  assert.equal(level(run(root,{settings:undefined}),'switches'),'warn')
})

test('版本号：缺失、空白和非字符串数字 warn，有效版本 ok',t=>{
  const root=fixture(t)
  for(const version of [undefined,null,'','   ',{},NaN,true]){
    const r=run(root,{version})
    only(r,'version')
    assert.equal(r.stats.version,null)
  }
  assert.equal(detail(run(root,{version:undefined}),'version'),'版本号缺失（收到 undefined，有效字符 0 个），无法判断记忆库版本。')
  assert.equal(detail(run(root,{version:'1.0.0-rc.11'}),'version'),'版本号 1.0.0-rc.11 已记录（11 个字符）。')
  assert.equal(level(run(root,{version:' 1.0.0 '}),'version'),'ok')
  assert.equal(level(run(root,{version:2}),'version'),'ok')
  assert.equal(run(root,{version:2}).stats.version,'2')
})

test('输入不合法时抛 Notice',()=>{
  const root=fs.mkdtempSync(join(tmpdir(),'zhiye-doctor-'))
  const base={rows:[],journalStats:{sessions:0,turns:0,bytes:0},settings:{},lockPath:join(root,'.writing'),now:NOW,version:'1'}
  try{
    assert.throws(()=>inspect(),Notice)
    assert.throws(()=>inspect({...base,rows:null}),/记忆列表/)
    assert.throws(()=>inspect({...base,rows:[null]}),/记忆条目格式不正确/)
    assert.throws(()=>inspect({...base,rows:[{id:'x',text:'没有状态'}]}),/记忆条目格式不正确/)
    assert.throws(()=>inspect({...base,rows:[{id:'x',text:'未知状态',state:'deleted'}]}),/记忆条目格式不正确/)
    for(const now of ['昨天',NaN,Infinity,{},null,1e16])assert.throws(()=>inspect({...base,now}),/体检时间无效/,String(now))
    assert.throws(()=>inspect({...base,settings:[]}),/设置格式不正确/)
    assert.throws(()=>inspect({...base,journalStats:{bytes:-1}}),/字节数/)
    assert.throws(()=>inspect({...base,journalStats:{bytes:'12'}}),/字节数/)
    assert.throws(()=>inspect({...base,lockPath:7}),/锁路径/)
    // now 接受数字、Date 和 ISO 字符串
    for(const now of [NOW,new Date(NOW),'2026-12-13T00:00:00Z'])assert.equal(inspect({...base,now}).stats.at,'2026-12-13T00:00:00.000Z')
  }finally{fs.rmSync(root,{recursive:true,force:true})}
})

test('纯函数：不改传入对象，不写任何文件，不碰正式数据目录',t=>{
  const root=fixture(t),lock=join(root,'.writing')
  fs.mkdirSync(lock)
  const input={
    rows:[
      row({state:'pending',key:'server.port',text:'端口 8080',expires:'2026-01-01',created:ago(30)}),
      row({key:'server.port',text:'端口 8080',updated:ago(200)}),
      row({pin:true,text:'置顶的一条'}),
      row({state:'archived',text:'归档的一条'}),
    ],
    journalStats:{sessions:3,turns:40,bytes:7*MB,oldest:ago(9),newest:ago(0)},
    settings:{autoRecall:false,capture:true,autoAccept:false},
    lockPath:lock,
    now:NOW,
    version:'',
  }
  const before=structuredClone(input)
  const list=()=>fs.readdirSync(root,{withFileTypes:true}).map(e=>e.name+':'+(e.isDirectory()?fs.readdirSync(join(root,e.name)).join('|'):fs.statSync(join(root,e.name)).size)).sort()
  const filesBefore=list()
  const r=shape(inspect(input))
  assert.deepEqual(input,before)
  assert.deepEqual(list(),filesBefore)
  assert.equal(r.ok,false)
  assert.deepEqual(r.checks.filter(c=>c.level!=='ok').map(c=>c.id),['expired','multi-key','duplicates','stale','journal','lock','switches','version'])
  assert.equal(r.stats.lock,'residual')

  const prev=process.env.DSH_HOME
  process.env.DSH_HOME=join(root,'home')
  t.after(()=>{if(prev===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prev})
  inspect({...input,lockPath:join(root,'home','zhiye','.writing')})
  assert.equal(fs.existsSync(join(root,'home')),false)
})

test('导出与阈值',()=>{
  assert.equal(typeof inspect,'function')
  assert.equal(inspect.length,0)
  assert.ok(Object.isFrozen(LIMITS))
  assert.deepEqual(LIMITS,{pendingWarn:20,pinBase:60,pinBudget:2400,pinWarnRatio:0.8,duplicateSimilarity:0.85,duplicateCompareMax:2000,staleDays:90,journalWarnBytes:6*MB,journalHardBytes:8*MB})
})
