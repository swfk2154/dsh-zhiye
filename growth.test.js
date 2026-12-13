import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Notice,withLock} from './lib/disk.js'
import {createSkills,resolveSources,brief,SKILL_STATES,skillFile} from './lib/skills.js'
import {createTodo,TODO_STATES,PRIORITIES,todoFile} from './lib/todo.js'
import {createPrompts,fill,MAX_HISTORY,promptsFile} from './lib/prompts.js'

// 保险：万一某个用例漏传 root，缺省库目录也落在临时目录里，绝不碰 ~/.dsh/zhiye。
const SANDBOX=fs.mkdtempSync(path.join(os.tmpdir(),'zhiye-growth-home-'))
process.env.DSH_HOME=SANDBOX
test.after(()=>{
  assert.equal(path.dirname(SANDBOX),path.resolve(os.tmpdir()))
  fs.rmSync(SANDBOX,{recursive:true,force:true})
})

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhiye-growth-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}
const readJSON=(root,name)=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'))
const put=(root,name,db)=>fs.writeFileSync(path.join(root,name),JSON.stringify(db))
// 时间戳只到毫秒：排序断言前把待办的创建时间改成固定值，结果就不依赖运行快慢。
function retime(root,pairs){
  const db=readJSON(root,todoFile)
  for(const [text,second] of pairs)db.items.find(x=>x.text===text).created='2026-01-01T00:00:'+second+'.000Z'
  put(root,todoFile,db)
}
const names=items=>items.map(x=>x.name)
const texts=items=>items.map(x=>x.text)
const privateFile=(root,name)=>{
  if(process.platform!=='win32')assert.equal(fs.statSync(path.join(root,name)).mode&0o777,0o600)
}

// ---------- 默认不启用 ----------

test('默认不启用：构造与只读调用不碰磁盘',t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'zhiye-growth-'))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  const root=path.join(base,'store')
  const skills=createSkills(root),todo=createTodo(root),prompts=createPrompts(root)
  assert.deepEqual(skills.list(),[])
  assert.equal(skills.get('x'),null)
  assert.deepEqual(skills.match('部署'),[])
  assert.deepEqual(skills.stats(),{total:0,active:0,archived:0,uses:0})
  assert.deepEqual(todo.list({status:'all'}),[])
  assert.equal(todo.get('x'),null)
  assert.deepEqual(todo.stats(),{open:0,done:0,cancelled:0,overdue:0,dueToday:0})
  assert.deepEqual(prompts.list(),[])
  assert.equal(prompts.get('x'),null)
  assert.throws(()=>prompts.versions('x'),Notice)
  assert.deepEqual(prompts.stats(),{total:0,enabled:0,disabled:0,versions:0})
  // 目录与文件一个都没建。
  assert.deepEqual(fs.readdirSync(base),[])
})

test('缺省根目录取自 DSH_HOME（测试里指向临时目录）',()=>{
  createTodo().add({text:'缺省根目录'})
  createSkills().learn({name:'default-root',steps:['一步']})
  createPrompts().save({name:'default-root',content:'内容'})
  assert.deepEqual(fs.readdirSync(path.join(SANDBOX,'zhiye')).sort(),[promptsFile,skillFile,todoFile])
  assert.deepEqual(createTodo().list().map(x=>x.text),['缺省根目录'])
})

test('写入共用知页的进程锁：持锁时再写入会被拒绝',t=>{
  const root=fixture(t)
  const todo=createTodo(root)
  todo.add({text:'先写一条'})
  assert.throws(()=>withLock(root,()=>todo.add({text:'锁内再写'})),Notice)
  assert.throws(()=>withLock(root,()=>createSkills(root).learn({name:'x',steps:['y']})),Notice)
  assert.throws(()=>withLock(root,()=>createPrompts(root).save({name:'x',content:'y'})),Notice)
  assert.deepEqual(texts(todo.list()),['先写一条'])
  assert.equal(fs.existsSync(path.join(root,skillFile)),false)
  assert.equal(fs.existsSync(path.join(root,promptsFile)),false)
})

// ---------- 经验技能 ----------

test('技能：学会一条做法；同名再学是加固而不是重复',t=>{
  const root=fixture(t),skills=createSkills(root)
  const a=skills.learn({name:'localcheck-run',title:'在本机跑 LocalCheck 自检',when:'用户说自检时',
    steps:['用 pc 执行 localcheck','分开报告告警、复核与未核实项'],cues:['自检','LocalCheck'],sources:['m1','m2']},{source:'AI 提议'})
  assert.deepEqual(Object.keys(a),['id','name','title','when','steps','cues','sources','state','evidence','uses','lastUsed','source','created','updated'])
  assert.equal(a.state,'active')
  assert.equal(a.evidence,1)
  assert.equal(a.uses,0)
  assert.equal(a.lastUsed,'')
  assert.equal(a.source,'AI 提议')
  assert.ok(Number.isFinite(Date.parse(a.created))&&Number.isFinite(Date.parse(a.updated)))
  privateFile(root,skillFile)
  assert.equal(readJSON(root,skillFile).version,1)

  const b=skills.learn({name:'LocalCheck-Run',steps:['用 pc 执行 localcheck','先确认隧道在线'],sources:['m2','m3']})
  assert.equal(b.id,a.id)
  assert.equal(b.evidence,2)
  assert.equal(b.source,'AI 提议')
  assert.deepEqual(b.sources,['m1','m2','m3'])
  assert.deepEqual(b.steps,['用 pc 执行 localcheck','先确认隧道在线'])
  assert.equal(b.title,'在本机跑 LocalCheck 自检')
  assert.deepEqual(b.cues,['自检','LocalCheck'])
  assert.equal(skills.list().length,1)

  // 标题缺省用名称；来源合并后超限时留最新的。
  const c=skills.learn({name:'plain',steps:['一步'],sources:Array.from({length:20},(_,i)=>'m'+i)})
  assert.equal(c.title,'plain')
  assert.equal(c.sources.length,20)
  const d=skills.learn({name:'plain',sources:Array.from({length:20},(_,i)=>'m'+(i+20))})
  assert.equal(d.evidence,2)
  assert.equal(d.sources.length,20)
  assert.equal(d.sources[0],'m20')
  assert.equal(d.sources[19],'m39')

  skills.archive(a.id)
  assert.throws(()=>skills.learn({name:'localcheck-run',steps:['x']}),/已归档/)
  assert.equal(skills.list({state:'all'}).length,2)
  assert.deepEqual(SKILL_STATES,['active','archived'])
})

test('技能：输入校验，被拒绝的写入不落盘',t=>{
  const root=fixture(t),skills=createSkills(root)
  const many=(n,make)=>Array.from({length:n},(_,i)=>make(i))
  const bad=[
    [{},/技能名称/],
    [{name:'   '},/技能名称/],
    [{name:'a\nb',steps:['一步']},/技能名称/],
    [{name:7,steps:['一步']},/技能名称/],
    [{name:'x'},/做法步骤/],
    [{name:'x',steps:[]},/做法步骤/],
    [{name:'x',steps:[1]},/做法步骤/],
    [{name:'x',steps:many(13,()=>'一步')},/做法步骤/],
    [{name:'x',steps:['一步'],cues:['单']},/触发线索/],
    [{name:'x',steps:['一步'],cues:many(13,()=>'线索')},/触发线索/],
    [{name:'x',steps:['一步'],sources:many(21,i=>'m'+i)},/来源记忆/],
    [{name:'x',steps:['一步'],title:'t'.repeat(121)},/技能标题/],
    [{name:'x',steps:['一步'],when:5},/适用场景/],
    [{name:'x'.repeat(61),steps:['一步']},/技能名称/]
  ]
  for(const [input,re] of bad)assert.throws(()=>skills.learn(input),re)
  assert.throws(()=>skills.learn(null),Notice)
  assert.throws(()=>skills.learn({name:'x',steps:['一步']},{source:'x'.repeat(41)}),/来源/)
  assert.equal(fs.existsSync(path.join(root,skillFile)),false)
  assert.deepEqual(skills.list({state:'all'}),[])
  // 编辑同样受校验。
  const s=skills.learn({name:'ok',steps:['一步']})
  assert.throws(()=>skills.edit(s.id,{steps:[]}),/做法步骤/)
  assert.throws(()=>skills.edit(s.id,{cues:['单']}),/触发线索/)
  assert.deepEqual(skills.get(s.id).steps,['一步'])
})

test('技能：按线索唤起，并说明命中了什么',t=>{
  const skills=createSkills(fixture(t))
  const a=skills.learn({name:'localcheck-run',title:'跑 LocalCheck 自检',when:'用户说自检时',steps:['用 pc 执行 localcheck'],cues:['自检','LocalCheck']})
  const b=skills.learn({name:'deploy-phone',title:'部署到手机',when:'需要把服务放到手机上访问',steps:['先开反向隧道','再扫码打开地址'],cues:['部署','手机']})
  const c=skills.learn({name:'old-way',title:'旧做法',steps:['别用了'],cues:['部署']})
  skills.archive(c.id)

  const hits=skills.match('帮我给这台电脑做一次自检')
  assert.deepEqual(hits.map(h=>h.id),[a.id])
  assert.equal(hits[0].why,'线索：自检')
  assert.equal(hits[0].score,2)
  assert.equal(hits[0].title,a.title)

  // 英文线索按整词：report 不算命中 port。
  const d=skills.learn({name:'port-check',title:'查端口',steps:['ss -ltnp'],cues:['port']})
  assert.deepEqual(skills.match('please check the port').map(h=>h.id),[d.id])
  assert.deepEqual(skills.match('read the report'),[])

  // 没给线索也能靠正文里的词唤起：至少两个弱线索，或一个足够长的英文词。
  assert.deepEqual(skills.match('怎么部署到手机上').map(h=>h.id),[b.id])
  assert.deepEqual(skills.match('今天天气不错'),[])
  assert.deepEqual(skills.match(''),[])
  assert.deepEqual(skills.match('   '),[])

  // 多条命中时分数高的在前；limit 截断。
  const both=skills.match('自检 LocalCheck 部署')
  assert.deepEqual(both.map(h=>h.id),[a.id,b.id])
  assert.equal(both[0].why,'线索：自检、LocalCheck')
  assert.ok(both[0].score>both[1].score)
  assert.deepEqual(skills.match('自检 LocalCheck 部署',{limit:1}).map(h=>h.id),[a.id])

  // 采用次数多的排前面（分数相同时）。
  skills.use(d.id)
  const tie=skills.match('port 部署')
  assert.deepEqual(tie.map(h=>h.id),[d.id,b.id])

  assert.throws(()=>skills.match('x'.repeat(4001)),Notice)
  assert.throws(()=>skills.match(5),Notice)
  assert.throws(()=>skills.match('自检',{limit:0}),Notice)
})

test('技能：采用、编辑、归档、恢复、删除',t=>{
  const skills=createSkills(fixture(t))
  const s=skills.learn({name:'a',steps:['第一步']})
  const other=skills.learn({name:'b',steps:['x']})
  const used=skills.use(s.id)
  assert.equal(used.uses,1)
  assert.ok(Number.isFinite(Date.parse(used.lastUsed)))
  assert.equal(used.updated,s.updated)
  assert.equal(skills.use(s.id).uses,2)
  assert.throws(()=>skills.use('nope'),/没有这个技能/)

  const edited=skills.edit(s.id,{title:'新标题',steps:['第一步','第二步'],cues:['线索'],when:'随时'})
  assert.equal(edited.title,'新标题')
  assert.deepEqual(edited.steps,['第一步','第二步'])
  assert.deepEqual(edited.cues,['线索'])
  assert.equal(edited.when,'随时')
  assert.equal(edited.name,'a')
  assert.equal(skills.edit(s.id,{}).id,s.id)
  assert.throws(()=>skills.edit(other.id,{name:'a'}),/同名/)
  assert.throws(()=>skills.edit('nope',{title:'x'}),/没有这个技能/)
  assert.throws(()=>skills.edit(s.id,null),Notice)

  assert.throws(()=>skills.remove(s.id),/先归档/)
  assert.equal(skills.archive(s.id).state,'archived')
  assert.equal(skills.get(s.id).state,'archived')
  assert.throws(()=>skills.archive(s.id),/已归档/)
  assert.throws(()=>skills.use(s.id),/已归档/)
  assert.equal(skills.restore(s.id).state,'active')
  assert.throws(()=>skills.restore(s.id),/未归档/)

  skills.archive(s.id)
  assert.equal(skills.remove(s.id).id,s.id)
  assert.equal(skills.get(s.id),null)
  assert.throws(()=>skills.remove(s.id),/没有这个技能/)
  assert.deepEqual(skills.stats(),{total:1,active:1,archived:0,uses:0})
})

test('技能：列表按更新时间从新到旧，可按状态筛选',t=>{
  const root=fixture(t),skills=createSkills(root)
  const a=skills.learn({name:'a',steps:['x']})
  skills.learn({name:'b',steps:['x']})
  skills.learn({name:'c',steps:['x']})
  const db=readJSON(root,skillFile)
  for(const [name,day] of [['a','03'],['b','02'],['c','01']])db.skills.find(s=>s.name===name).updated='2026-01-'+day+'T00:00:00.000Z'
  put(root,skillFile,db)
  assert.deepEqual(names(skills.list()),['a','b','c'])
  assert.deepEqual(names(skills.list({limit:2})),['a','b'])
  skills.archive(a.id)
  assert.deepEqual(names(skills.list()),['b','c'])
  assert.deepEqual(names(skills.list({state:'archived'})),['a'])
  assert.deepEqual(names(skills.list({state:'all'})),['a','b','c'])
  assert.throws(()=>skills.list({state:'pending'}),Notice)
  assert.throws(()=>skills.list({limit:501}),Notice)
  assert.deepEqual(names(skills.list(null)),['b','c'])
  assert.deepEqual(skills.stats(),{total:3,active:2,archived:1,uses:0})
})

test('技能：跨实例保留；文件损坏时拒绝处理且不覆盖',t=>{
  const root=fixture(t)
  createSkills(root).learn({name:'persist',steps:['一步'],sources:['m1']})
  const again=createSkills(root)
  assert.equal(again.list().length,1)
  assert.equal(again.get('PERSIST').name,'persist')
  assert.equal(again.get(again.list()[0].id).name,'persist')
  assert.equal(again.get(''),null)
  const file=path.join(root,skillFile),good=fs.readFileSync(file,'utf8')
  const dup=JSON.parse(good)
  dup.skills.push({...dup.skills[0],id:'another'})
  const bad=[
    '{"version":1}',
    good.replace('"version":1','"version":2'),
    good.replace('"state":"active"','"state":"deleted"'),
    good.replace('"evidence":1','"evidence":0'),
    good.replace('"uses":0','"uses":-1'),
    good.replace('"lastUsed":""','"lastUsed":"soon"'),
    good.replace('"steps":["一步"]','"steps":[]'),
    good.replace('"sources":["m1"]','"sources":[7]'),
    JSON.stringify(dup),
    '[]',
    '{oops'
  ]
  for(const broken of bad){
    fs.writeFileSync(file,broken)
    assert.throws(()=>again.list(),Notice)
    assert.throws(()=>again.learn({name:'x',steps:['y']}),Notice)
    assert.equal(fs.readFileSync(file,'utf8'),broken)
  }
  fs.writeFileSync(file,good)
  assert.equal(again.list().length,1)
  // 目录被当成文件、文件过大同样拒绝。
  fs.rmSync(file)
  fs.mkdirSync(file)
  assert.throws(()=>again.list(),Notice)
  fs.rmdirSync(file)
  fs.writeFileSync(file,'x'.repeat(32*1024*1024+1))
  assert.throws(()=>again.list(),Notice)
  assert.throws(()=>createSkills(''),Notice)
})

test('技能：来源记忆引用可解析，brief 给出可注入的做法块',()=>{
  const rows=[
    {id:'m1',text:'用户电脑通过反向隧道连接，可用 pc 执行 PowerShell',state:'active',verified:'verified'},
    {id:'m2',text:'旧的端口结论',state:'archived',verified:'unverified',expired:true},
    {id:'m3'}
  ]
  const skill={id:'s1',name:'localcheck-run',title:'跑 LocalCheck 自检',when:'用户说自检时',
    steps:['用 pc 执行 localcheck','分开报告告警、复核与未核实项'],cues:['自检'],sources:['m1','m2','m3','m4']}
  assert.deepEqual(resolveSources(skill,rows),[
    {id:'m1',found:true,state:'active',verify:'verified',expired:false,text:'用户电脑通过反向隧道连接，可用 pc 执行 PowerShell'},
    {id:'m2',found:true,state:'archived',verify:'unverified',expired:true,text:'旧的端口结论'},
    {id:'m3',found:true,state:'',verify:'unverified',expired:false,text:''},
    {id:'m4',found:false,state:'',verify:'',expired:false,text:''}
  ])
  assert.equal(brief(skill),[
    '【知页 · 经验技能：可复用的做法】',
    '标题：跑 LocalCheck 自检',
    '适用：用户说自检时',
    '做法：',
    '1. 用 pc 执行 localcheck',
    '2. 分开报告告警、复核与未核实项',
    '来源记忆：m1、m2、m3、m4（需要细节用 zhiye read 取全文）'
  ].join('\n'))
  assert.equal(brief({...skill,when:'',sources:[]}),[
    '【知页 · 经验技能：可复用的做法】',
    '标题：跑 LocalCheck 自检',
    '做法：',
    '1. 用 pc 执行 localcheck',
    '2. 分开报告告警、复核与未核实项'
  ].join('\n'))
  // 纯函数：不改入参。
  assert.deepEqual(skill.sources,['m1','m2','m3','m4'])
  assert.throws(()=>brief(null),Notice)
  assert.throws(()=>brief({title:'x',steps:[1]}),Notice)
  assert.throws(()=>resolveSources(skill,'rows'),Notice)
  assert.throws(()=>resolveSources({},rows),Notice)
})

// ---------- 意图待办 ----------

test('待办：添加后跨实例保留',t=>{
  const root=fixture(t),todo=createTodo(root)
  const a=todo.add({text:'周五前把二级面板部署到手机访问实例',due:'2026-12-18',priority:'high',note:'记得带截图',project:'/work/app'},{source:'AI 提议'})
  assert.deepEqual(Object.keys(a),['id','text','note','project','due','priority','status','hits','source','created','updated','closedAt'])
  assert.equal(a.status,'open')
  assert.equal(a.hits,1)
  assert.equal(a.closedAt,'')
  assert.equal(a.source,'AI 提议')
  privateFile(root,todoFile)
  assert.equal(readJSON(root,todoFile).version,1)
  const b=todo.add({text:'买牛奶'})
  assert.equal(b.due,'')
  assert.equal(b.priority,'normal')
  assert.equal(b.project,'')
  assert.equal(b.note,'')

  const again=createTodo(root)
  assert.deepEqual(texts(again.list()),['周五前把二级面板部署到手机访问实例','买牛奶'])
  assert.deepEqual(again.get(a.id),a)
  assert.equal(again.get('nope'),null)
  assert.equal(again.get(null),null)
  assert.deepEqual(TODO_STATES,['open','done','cancelled'])
  assert.deepEqual(PRIORITIES,['high','normal','low'])
})

test('待办：同一件事再说一遍不重复建，按这次给出的字段更新',t=>{
  const todo=createTodo(fixture(t))
  const a=todo.add({text:'部署二级面板',due:'2026-12-18',note:'旧备注'})
  const b=todo.add({text:'  部署二级面板 ',due:'2026-12-21',priority:'high'})
  assert.equal(b.id,a.id)
  assert.equal(b.hits,2)
  assert.equal(b.due,'2026-12-21')
  assert.equal(b.priority,'high')
  assert.equal(b.note,'旧备注')
  // 没给的不动；给了空值就是清空。
  assert.equal(todo.add({text:'部署二级面板'}).due,'2026-12-21')
  assert.equal(todo.add({text:'部署二级面板',due:''}).due,'')
  // 不同项目各自一条。
  const c=todo.add({text:'部署二级面板',project:'/work/app'})
  assert.notEqual(c.id,a.id)
  // 已关闭的不参与去重。
  todo.done(a.id)
  const d=todo.add({text:'部署二级面板'})
  assert.notEqual(d.id,a.id)
  assert.equal(d.status,'open')
  assert.equal(d.hits,1)
  assert.equal(todo.list({status:'all'}).length,3)
})

test('待办：完成、取消、恢复',t=>{
  const root=fixture(t),todo=createTodo(root)
  const a=todo.add({text:'A'}),b=todo.add({text:'B'}),c=todo.add({text:'C'})
  retime(root,[['A','01'],['B','02'],['C','03']])
  const done=todo.done(a.id)
  assert.equal(done.status,'done')
  assert.ok(Number.isFinite(Date.parse(done.closedAt)))
  assert.equal(done.updated,done.closedAt)
  assert.throws(()=>todo.done(a.id),/已经完成/)
  const cancelled=todo.cancel(b.id)
  assert.equal(cancelled.status,'cancelled')
  assert.ok(Number.isFinite(Date.parse(cancelled.closedAt)))
  assert.throws(()=>todo.cancel(b.id),/已取消/)
  assert.throws(()=>todo.done(b.id),/已取消/)
  const reopened=todo.reopen(a.id)
  assert.equal(reopened.status,'open')
  assert.equal(reopened.closedAt,'')
  assert.throws(()=>todo.reopen(a.id),/尚未/)
  assert.throws(()=>todo.reopen(c.id),/尚未/)
  assert.throws(()=>todo.reopen('nope'),/没有这条待办/)
  assert.deepEqual(texts(todo.list()),['A','C'])
  assert.deepEqual(todo.list({status:'done'}),[])
  assert.deepEqual(texts(todo.list({status:'cancelled'})),['B'])
  assert.deepEqual(texts(todo.list({status:'all'})),['A','C','B'])
})

test('待办：列表按截止日期与优先级排序，可按项目与日期筛选',t=>{
  const root=fixture(t),todo=createTodo(root)
  todo.add({text:'晚',due:'2026-12-31'})
  todo.add({text:'早',due:'2026-12-01'})
  todo.add({text:'急',due:'2026-12-01',priority:'high'})
  todo.add({text:'低',due:'2026-12-01',priority:'low'})
  todo.add({text:'不限期'})
  todo.add({text:'本项目',project:'/work/app'})
  retime(root,[['晚','01'],['早','02'],['急','03'],['低','04'],['不限期','05'],['本项目','06']])
  assert.deepEqual(texts(todo.list()),['急','早','低','晚','不限期','本项目'])
  assert.deepEqual(texts(todo.list({project:'/work/app'})),['本项目'])
  assert.deepEqual(texts(todo.list({project:'/nowhere'})),[])
  assert.deepEqual(texts(todo.list({dueBefore:'2026-12-01'})),['急','早','低'])
  assert.deepEqual(texts(todo.list({limit:2})),['急','早'])
  assert.throws(()=>todo.list({dueBefore:'2026-13-01'}),Notice)
  assert.throws(()=>todo.list({status:'doing'}),Notice)
  assert.throws(()=>todo.list({limit:0}),Notice)
  assert.throws(()=>todo.list({project:5}),Notice)
  assert.deepEqual(texts(todo.list(null)),['急','早','低','晚','不限期','本项目'])
})

test('待办：编辑、删除、清理与统计',t=>{
  const todo=createTodo(fixture(t))
  const a=todo.add({text:'A',due:'2026-12-01'})
  const b=todo.add({text:'B',due:'2026-12-05'})
  const c=todo.add({text:'C'})
  assert.deepEqual(todo.stats({today:'2026-12-03'}),{open:3,done:0,cancelled:0,overdue:1,dueToday:0})
  assert.deepEqual(todo.stats({today:'2026-12-01'}),{open:3,done:0,cancelled:0,overdue:0,dueToday:1})
  assert.deepEqual(todo.stats({today:'2026-12-05'}),{open:3,done:0,cancelled:0,overdue:1,dueToday:1})
  assert.equal(todo.stats().open,3)

  const edited=todo.edit(a.id,{text:'A2',priority:'low',due:'',note:'备注'})
  assert.equal(edited.text,'A2')
  assert.equal(edited.priority,'low')
  assert.equal(edited.due,'')
  assert.equal(edited.note,'备注')
  assert.equal(edited.status,'open')
  assert.throws(()=>todo.edit(b.id,{text:'a2'}),/相同/)
  assert.throws(()=>todo.edit('nope',{text:'x'}),/没有这条待办/)
  assert.throws(()=>todo.edit(a.id,{text:''}),/不能为空/)
  assert.throws(()=>todo.edit(a.id,{due:'明天'}),/截止日期/)
  assert.throws(()=>todo.edit(a.id,null),Notice)

  todo.done(a.id)
  todo.cancel(b.id)
  assert.deepEqual(todo.stats({today:'2026-12-03'}),{open:1,done:1,cancelled:1,overdue:0,dueToday:0})
  assert.throws(()=>todo.prune({}),Notice)
  assert.throws(()=>todo.prune({closedBefore:'2026-02-30'}),Notice)
  assert.deepEqual(todo.prune({closedBefore:'2000-01-01'}),{removed:0})
  assert.deepEqual(todo.prune({closedBefore:'2999-01-01'}),{removed:2})
  assert.deepEqual(texts(todo.list({status:'all'})),['C'])
  assert.equal(todo.remove(c.id).text,'C')
  assert.throws(()=>todo.remove(c.id),/没有这条待办/)
  assert.deepEqual(todo.stats(),{open:0,done:0,cancelled:0,overdue:0,dueToday:0})
})

test('待办：输入校验，被拒绝的写入不落盘',t=>{
  const root=fixture(t),todo=createTodo(root)
  const bad=[
    [{},/不能为空/],
    [{text:'   '},/不能为空/],
    [{text:5},/待办内容/],
    [{text:'x'.repeat(501)},/最长 500/],
    [{text:'x',due:'2026-02-30'},/截止日期/],
    [{text:'x',due:'明天'},/截止日期/],
    [{text:'x',due:20261218},/截止日期/],
    [{text:'x',project:'relative/path'},/绝对路径/],
    [{text:'x',priority:'urgent'},/优先级/],
    [{text:'x',note:5},/备注/],
    [{text:'x',note:'n'.repeat(1001)},/备注/]
  ]
  for(const [input,re] of bad)assert.throws(()=>todo.add(input),re)
  assert.throws(()=>todo.add(null),Notice)
  assert.throws(()=>todo.add({text:'x'},{source:'x'.repeat(41)}),/来源/)
  assert.throws(()=>todo.stats({today:'今天'}),Notice)
  assert.equal(fs.existsSync(path.join(root,todoFile)),false)
  assert.deepEqual(todo.list({status:'all'}),[])
})

test('待办：文件损坏时拒绝处理且不覆盖',t=>{
  const root=fixture(t)
  const todo=createTodo(root)
  todo.add({text:'保留我'})
  const file=path.join(root,todoFile),good=fs.readFileSync(file,'utf8')
  const dup=JSON.parse(good)
  dup.items.push({...dup.items[0]})
  const bad=[
    '{"version":1}',
    good.replace('"version":1','"version":2'),
    good.replace('"status":"open"','"status":"doing"'),
    good.replace('"closedAt":""','"closedAt":"2026-01-01T00:00:00.000Z"'),
    good.replace('"hits":1','"hits":0'),
    good.replace('"due":""','"due":"2026-02-30"'),
    good.replace('"project":""','"project":"relative"'),
    JSON.stringify(dup),
    'null'
  ]
  for(const broken of bad){
    fs.writeFileSync(file,broken)
    assert.throws(()=>todo.list(),Notice)
    assert.throws(()=>todo.add({text:'x'}),Notice)
    assert.equal(fs.readFileSync(file,'utf8'),broken)
  }
  fs.writeFileSync(file,good)
  assert.deepEqual(texts(todo.list()),['保留我'])
  assert.throws(()=>createTodo(''),Notice)
})

// ---------- 提示词模板 ----------

test('提示词：保存即版本，内容没变不升版',t=>{
  const root=fixture(t),prompts=createPrompts(root)
  const v1=prompts.save({name:'recall-hint',title:'召回提示',description:'告诉 AI 怎么用记忆',content:'需要细节用 zhiye read 取全文。',tags:['记忆','召回']},{source:'内置'})
  assert.deepEqual(Object.keys(v1),['id','name','title','description','content','tags','enabled','version','source','created','updated','history'])
  assert.equal(v1.version,1)
  assert.equal(v1.enabled,true)
  assert.deepEqual(v1.history,[])
  privateFile(root,promptsFile)
  assert.equal(readJSON(root,promptsFile).version,1)

  const same=prompts.save({name:'recall-hint',title:'召回提示',description:'告诉 AI 怎么用记忆',content:'需要细节用 zhiye read 取全文。',tags:['记忆','召回']})
  assert.equal(same.version,1)
  assert.equal(same.updated,v1.updated)
  assert.equal(same.source,'内置')

  const v2=prompts.save({name:'recall-hint',content:'需要细节用 zhiye read 取全文，不要凭摘要编。'})
  assert.equal(v2.id,v1.id)
  assert.equal(v2.version,2)
  assert.equal(v2.title,'召回提示')
  assert.equal(v2.description,'告诉 AI 怎么用记忆')
  assert.deepEqual(v2.tags,['记忆','召回'])
  assert.deepEqual(v2.history.map(h=>h.version),[1])
  assert.equal(v2.history[0].content,'需要细节用 zhiye read 取全文。')
  assert.equal(v2.history[0].source,'内置')
  assert.equal(v2.history[0].savedAt,v1.updated)

  const v3=prompts.edit(v2.id,{description:'新增一句',tags:['记忆']},{source:'网页编辑'})
  assert.equal(v3.version,3)
  assert.equal(v3.source,'网页编辑')
  assert.deepEqual(v3.history.map(h=>h.version),[2,1])
  assert.deepEqual(v3.history[0].tags,['记忆','召回'])
  assert.equal(prompts.edit(v3.id,{}).version,3)
  assert.equal(prompts.edit(v3.id,{content:'需要细节用 zhiye read 取全文，不要凭摘要编。'}).version,3)

  // 新名称另建一条；标题缺省用名称。
  const other=prompts.save({name:'review',content:'先看 diff'})
  assert.equal(other.title,'review')
  assert.equal(other.version,1)
  assert.equal(prompts.list().length,2)
  assert.throws(()=>prompts.edit(other.id,{name:'recall-hint'}),/同名/)
  assert.throws(()=>prompts.edit('nope',{content:'x'}),/没有这个提示词模板/)
  assert.throws(()=>prompts.edit(v3.id,null),Notice)
  // 改名不改内容：名称是键，不算新版本。
  const renamed=prompts.edit(other.id,{name:'code-review'})
  assert.equal(renamed.name,'code-review')
  assert.equal(renamed.version,1)
})

test('提示词：只保留最近版本',t=>{
  const prompts=createPrompts(fixture(t))
  prompts.save({name:'p',content:'v1'})
  for(let i=2;i<=15;i++)prompts.save({name:'p',content:'v'+i})
  const tpl=prompts.get('p')
  assert.equal(tpl.version,15)
  assert.equal(tpl.history.length,MAX_HISTORY)
  assert.equal(MAX_HISTORY,10)
  assert.deepEqual(tpl.history.map(h=>h.version),[14,13,12,11,10,9,8,7,6,5])
  const versions=prompts.versions('p')
  assert.deepEqual(versions.map(v=>v.version),[15,14,13,12,11,10,9,8,7,6,5])
  assert.deepEqual(versions.map(v=>v.current),[true,false,false,false,false,false,false,false,false,false,false])
  assert.equal(versions[0].content,'v15')
  assert.equal(versions[1].content,'v14')
  assert.equal(versions[0].savedAt,tpl.updated)
  assert.equal(versions[1].savedAt,tpl.history[0].savedAt)
  assert.equal(versions[1].source,'手工编辑')
  assert.deepEqual(prompts.stats(),{total:1,enabled:1,disabled:0,versions:11})
  assert.throws(()=>prompts.versions('nope'),/没有这个提示词模板/)
})

test('提示词：回退生成新版本，历史不丢',t=>{
  const prompts=createPrompts(fixture(t))
  prompts.save({name:'p',title:'一稿',content:'A',tags:['x']},{source:'AI 提议'})
  prompts.save({name:'p',title:'二稿',content:'B'})
  prompts.save({name:'p',title:'三稿',content:'C'})
  const back=prompts.rollback('p',1,{source:'网页回退'})
  assert.equal(back.version,4)
  assert.equal(back.title,'一稿')
  assert.equal(back.content,'A')
  assert.deepEqual(back.tags,['x'])
  assert.equal(back.source,'网页回退')
  assert.deepEqual(back.history.map(h=>h.version),[3,2,1])
  assert.equal(back.history[0].content,'C')
  assert.equal(back.history[0].source,'手工编辑')
  assert.equal(back.history[2].source,'AI 提议')
  assert.throws(()=>prompts.rollback('p',4),/当前版本/)
  assert.throws(()=>prompts.rollback('p',99),/找不到该版本/)
  assert.throws(()=>prompts.rollback('p',0),/版本号/)
  assert.throws(()=>prompts.rollback('p','1'),/版本号/)
  assert.throws(()=>prompts.rollback('nope',1),/没有这个提示词模板/)
  // 回退默认来源。
  assert.equal(prompts.rollback('p',2).source,'版本回退')
  assert.equal(prompts.get('p').version,5)
  assert.equal(prompts.get('p').content,'B')
})

test('提示词：启用、停用、筛选与删除',t=>{
  const root=fixture(t),prompts=createPrompts(root)
  const a=prompts.save({name:'a',content:'A',tags:['记忆']})
  prompts.save({name:'b',content:'B',tags:['记忆','召回']})
  const db=readJSON(root,promptsFile)
  db.templates.find(x=>x.name==='a').updated='2026-01-02T00:00:00.000Z'
  db.templates.find(x=>x.name==='b').updated='2026-01-01T00:00:00.000Z'
  put(root,promptsFile,db)
  assert.deepEqual(names(prompts.list()),['a','b'])

  assert.equal(prompts.disable(a.id).enabled,false)
  assert.equal(prompts.get(a.id).version,1)
  assert.equal(prompts.get(a.id).updated,'2026-01-02T00:00:00.000Z')
  assert.deepEqual(names(prompts.list({enabled:true})),['b'])
  assert.deepEqual(names(prompts.list({enabled:false})),['a'])
  assert.deepEqual(names(prompts.list({tag:'召回'})),['b'])
  assert.deepEqual(names(prompts.list({tag:'记忆'})),['a','b'])
  assert.deepEqual(names(prompts.list({tag:'没有'})),[])
  assert.equal(prompts.get(a.id).name,'a')
  assert.equal(prompts.get('A').id,a.id)
  assert.equal(prompts.get('nope'),null)
  assert.equal(prompts.enable('a').enabled,true)
  assert.throws(()=>prompts.list({enabled:'yes'}),Notice)
  assert.throws(()=>prompts.list({tag:5}),Notice)
  assert.throws(()=>prompts.list({limit:501}),Notice)
  assert.throws(()=>prompts.enable('nope'),/没有这个提示词模板/)
  assert.equal(prompts.remove('b').name,'b')
  assert.equal(prompts.get('b'),null)
  assert.throws(()=>prompts.remove('b'),/没有这个提示词模板/)
  assert.deepEqual(prompts.stats(),{total:1,enabled:1,disabled:0,versions:1})
})

test('提示词：渲染只替换调用方给出的占位符',t=>{
  const prompts=createPrompts(fixture(t))
  const content='你好 {{name}}，今天是 {{day}}。{{name}} 的待办有 {{count}} 条。{{missing}} 保持原样。'
  prompts.save({name:'greet',content})
  assert.equal(prompts.render('greet',{name:'小林',day:'周一',count:3}),'你好 小林，今天是 周一。小林 的待办有 3 条。{{missing}} 保持原样。')
  assert.equal(prompts.render('greet'),content)
  assert.equal(fill('{{ a }}',{a:true}),'true')
  assert.equal(fill('{{a}}',{a:1.5}),'1.5')
  assert.equal(fill('无占位符',{a:1}),'无占位符')
  assert.equal(fill('{{a}}',Object.create({a:'继承值'})),'{{a}}')
  assert.equal(fill('{{a}}',{a:undefined}),'{{a}}')
  assert.throws(()=>fill('{{a}}',{a:{}}),/模板变量/)
  assert.throws(()=>fill('{{a}}',{a:NaN}),/模板变量/)
  assert.throws(()=>fill('{{a}}',{a:'x'.repeat(2001)}),/模板变量/)
  assert.throws(()=>fill('{{a}}',null),Notice)
  assert.throws(()=>fill(5,{}),Notice)
  assert.throws(()=>fill('{{a}}'.repeat(20),{a:'x'.repeat(2000)}),/渲染结果过长/)
  assert.throws(()=>prompts.render('nope',{}),/没有这个提示词模板/)
})

test('提示词：输入校验，被拒绝的写入不落盘',t=>{
  const root=fixture(t),prompts=createPrompts(root)
  const many=(n,make)=>Array.from({length:n},(_,i)=>make(i))
  const bad=[
    [{},/模板名称/],
    [{name:'   '},/模板名称/],
    [{name:'p\nq',content:'x'},/模板名称/],
    [{name:7,content:'x'},/模板名称/],
    [{name:'p'},/模板内容/],
    [{name:'p',content:'   '},/模板内容/],
    [{name:'p',content:'x'.repeat(8001)},/模板内容/],
    [{name:'p',content:'x',title:5},/模板标题/],
    [{name:'p',content:'x',description:'d'.repeat(301)},/模板简介/],
    [{name:'p',content:'x',tags:many(13,()=>'t')},/标签/],
    [{name:'p',content:'x',tags:['']},/标签/],
    [{name:'p'.repeat(61),content:'x'},/模板名称/]
  ]
  for(const [input,re] of bad)assert.throws(()=>prompts.save(input),re)
  assert.throws(()=>prompts.save(null),Notice)
  assert.throws(()=>prompts.save({name:'p',content:'x'},{source:'x'.repeat(41)}),/来源/)
  assert.equal(fs.existsSync(path.join(root,promptsFile)),false)
  assert.deepEqual(prompts.list(),[])
  const good=prompts.save({name:'p',content:'x'})
  assert.throws(()=>prompts.edit(good.id,{content:''}),/模板内容/)
  assert.equal(prompts.get(good.id).content,'x')
})

test('提示词：文件损坏时拒绝处理且不覆盖',t=>{
  const root=fixture(t),prompts=createPrompts(root)
  prompts.save({name:'p',content:'x'})
  prompts.save({name:'p',content:'y'})
  const file=path.join(root,promptsFile),good=fs.readFileSync(file,'utf8')
  const dup=JSON.parse(good)
  dup.templates.push({...dup.templates[0],id:'another'})
  const noTitle=JSON.parse(good)
  noTitle.templates[0].history[0].title=7
  const noTime=JSON.parse(good)
  noTime.templates[0].history[0].savedAt='昨天'
  const bad=[
    '{"version":1}',
    '{"version":1,"templates":"x"}',
    good.replace('"version":1,"templates"','"version":3,"templates"'),
    good.replace('"enabled":true','"enabled":"yes"'),
    good.replace('"content":"y"','"content":" "'),
    JSON.stringify(noTitle),
    JSON.stringify(noTime),
    good.replace('"version":2','"version":1'),
    good.replace('"version":1,"title"','"version":2,"title"'),
    JSON.stringify(dup)
  ]
  for(const broken of bad){
    fs.writeFileSync(file,broken)
    assert.throws(()=>prompts.list(),Notice)
    assert.throws(()=>prompts.save({name:'q',content:'z'}),Notice)
    assert.equal(fs.readFileSync(file,'utf8'),broken)
  }
  fs.writeFileSync(file,good)
  assert.equal(prompts.list().length,1)
  assert.equal(prompts.get('p').version,2)
  assert.throws(()=>createPrompts(''),Notice)
})
