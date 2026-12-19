import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import {Notice} from './lib/disk.js'
import {createLessons} from './lib/lessons.js'
import {createReview,attachReview,isCorrection} from './lib/review.js'
import {createSkills} from './lib/skills.js'
import {createTodo} from './lib/todo.js'
import {createJournal} from './lib/journal.js'
import {createStore} from './lib/store.js'
import {attach,digest} from './lib/capture.js'
import {apply} from './lib/index.js'
import {lessonBlock,skillBlock,journalBlock,reviewCue,todoBlock,selfCue,growthText} from './lib/growth.js'
import {registerMobile} from './lib/mobile.js'

function temp(t,prefix='zhiye-evo-'){
  const d=fs.mkdtempSync(path.join(os.tmpdir(),prefix))
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}))
  return d
}
function homeSandbox(t){
  const d=temp(t,'zhiye-home-')
  const prev=process.env.DSH_HOME
  process.env.DSH_HOME=d
  t.after(()=>{if(prev===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prev})
  return d
}

// ---------- 经验教训 ----------

test('lessons: learn dedupes, tracks hits/rev, verifies, archives and matches by cue',t=>{
  const base=temp(t),L=createLessons(base+'/zhiye')
  assert.deepEqual(L.list(),[])
  assert.equal(L.get('x'),null)
  assert.deepEqual(L.match('端口冲突'),[])
  assert.deepEqual(L.stats(),{total:0,active:0,archived:0,verified:0,uses:0})
  assert.throws(()=>L.learn({symptom:'端口冲突',cause:'没有修法'}),/修法或/)
  assert.throws(()=>L.learn({}),/场景/)
  const a=L.learn({symptom:'端口 3000 启动报 EADDRINUSE 端口冲突',cause:'旧进程没退出',
    fix:'先 lsof -i :3000 杀掉旧进程再启动',rule:'启动服务前先检查端口是否被占用',cues:['EADDRINUSE','端口冲突'],project:'/proj/a'},
    {source:'AI 反思',session:'s1'})
  assert.equal(a.hits,1)
  assert.equal(a.verified,'unverified')
  assert.equal(a.scope,'project')
  assert.equal(a.project,'/proj/a')
  const b=L.learn({symptom:'端口 3000 启动报 EADDRINUSE 端口冲突',rule:'启动服务前先检查端口是否被占用',
    fix:'先 lsof -i :3000 杀掉旧进程再启动',cause:'旧进程没退出',cues:['EADDRINUSE','端口冲突'],project:'/proj/a'})
  assert.equal(b.id,a.id)
  assert.equal(b.hits,2)
  assert.equal(b.rev,1)
  L.verify(a.id)
  assert.equal(L.get(a.id).verified,'verified')
  // 项目隔离：别的项目看不到，只有自己项目和全局教训可见。
  assert.equal(L.match('EADDRINUSE',{project:'/proj/b'}).length,0)
  const hit=L.match('启动时报 EADDRINUSE',{project:'/proj/a'})
  assert.equal(hit[0].id,a.id)
  assert.match(hit[0].why,/EADDRINUSE/)
  assert.equal(L.use(a.id).uses,1)
  // 内容变了才升版本并退回未核实；历史留旧版本。
  const c=L.learn({symptom:a.symptom,cause:'旧进程没退出',fix:'改用动态端口',rule:'启动前检查端口',
    cues:['EADDRINUSE','端口冲突'],project:'/proj/a',scope:'project'})
  assert.equal(c.rev,2)
  assert.equal(c.verified,'unverified')
  assert.equal(c.history.length,1)
  L.verify(a.id)
  const global=L.learn({symptom:'git 推送被拒 non-fast-forward',fix:'先 git pull --rebase 再推送',rule:'推送前先 rebase 远端',scope:'global'})
  assert.equal(global.scope,'global')
  assert.equal(global.project,'')
  assert.equal(L.match('non-fast-forward 推送',{project:'/proj/b'})[0].id,global.id)
  L.archive(global.id)
  assert.equal(L.list().some(l=>l.id===global.id),false)
  assert.equal(L.list({state:'all'}).length,2)
  assert.throws(()=>L.learn({symptom:'git 推送被拒 non-fast-forward',rule:'x'}),/归档/)
  L.restore(global.id)
  L.verify(global.id);L.use(global.id);L.use(global.id)
  assert.ok(L.suggestPromotions().some(l=>l.id===global.id))
  const L2=createLessons(base+'/zhiye')
  assert.equal(L2.list({state:'all'}).length,2)
  assert.equal(L2.stats().uses,3)
  assert.equal(fs.statSync(base+'/zhiye/lessons.json').mode&0o777,0o600)
  // 文件损坏拒绝处理且不覆盖。
  const file=base+'/zhiye/lessons.json'
  fs.writeFileSync(file,'{')
  assert.throws(()=>L2.learn({symptom:'新问题',rule:'新规则'}),Notice)
  assert.equal(fs.readFileSync(file,'utf8'),'{')
})

// ---------- 自审与反思 ----------

test('review: sticky due counter, errors, corrections, complete and persistence',t=>{
  const base=temp(t),root=base+'/zhiye'
  const r=createReview(root,{interval:2})
  assert.deepEqual(r.status('s1'),{due:false,sinceReview:0,turns:0,interval:2,lastReview:'',pendingErrors:[],corrections:[]})
  assert.equal(r.countTurn('s1'),1)
  assert.equal(r.status('s1').due,false)
  assert.equal(r.countTurn('s1'),2)
  assert.equal(r.status('s1').due,true)
  assert.equal(r.noteError('s1',{tool:'bash',text:'EADDRINUSE'}),1)
  assert.equal(r.noteError('s1',{tool:'bash',text:'EADDRINUSE'}),1,'同一错误不重复记')
  assert.equal(r.noteCorrection('s1','你错了，应该是 9090'),1)
  const st=createReview(root,{interval:2}).status('s1')
  assert.equal(st.due,true)
  assert.equal(st.pendingErrors[0].tool,'bash')
  assert.equal(st.corrections.length,1)
  assert.throws(()=>r.complete('s1',{summary:''}),/摘要/)
  const refl=r.complete('s1',{topic:'端口冲突',summary:'排查了端口占用',improvement:'启动前先查 lsof'})
  assert.match(refl.id,/./)
  const after=r.status('s1')
  assert.equal(after.due,false)
  assert.equal(after.sinceReview,0)
  assert.equal(after.pendingErrors.length,0)
  assert.equal(after.corrections.length,0)
  assert.equal(r.reflections({limit:5})[0].summary,'排查了端口占用')
  assert.equal(r.stats().reflections,1)
  assert.equal(isCorrection('你错了，应该是 A'),true)
  assert.equal(isCorrection('不对'),true)
  assert.equal(isCorrection('这个不对吗？'),false)
  assert.equal(isCorrection('好的谢谢'),false)
  assert.equal(isCorrection('【知页 · 测试】不对'),false)
})

test('attachReview: counts real user turns, ignores plugin/subagent, records tool errors',t=>{
  const base=temp(t),review=createReview(base+'/zhiye',{interval:2})
  let listener
  const ctx={on:(name,cb)=>{assert.equal(name,'session/event');listener=cb}}
  attachReview(ctx,{review})
  const session={id:'s2',header:{origin:'main'}}
  const user=(text,kind='user')=>listener(session,{type:'user/message',data:{source:{kind},content:[{type:'text',text}]}})
  user('正常提问');user('插件注入','plugin')
  assert.equal(review.status('s2').turns,1)
  user('你写错了，应该是 A')
  assert.equal(review.status('s2').turns,2)
  assert.equal(review.status('s2').corrections.length,1)
  listener(session,{type:'tool/call',data:{callId:'c1',name:'bash'}})
  listener(session,{type:'tool/result',data:{message:{isError:true,source:{callId:'c1'},content:[{type:'text',text:'ENOENT 没有这个文件'}]}}})
  const st=review.status('s2')
  assert.equal(st.pendingErrors.length,1)
  assert.equal(st.pendingErrors[0].tool,'bash')
  assert.match(st.pendingErrors[0].text,/ENOENT/)
  assert.equal(st.due,true)
  // 子代理不计数；畸形事件不抛。
  const sub={id:'sub',header:{origin:'subagent'}}
  for(const cb of [listener]){cb(sub,{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'hi'}]}})}
  assert.equal(review.status('sub').turns,0)
  assert.doesNotThrow(()=>listener(null,{type:'tool/result',data:null}))
})

// ---------- 自动沉淀与自动召回 ----------

test('digest: takes at most two signal lines, skips code fences, quotes and sensitive text',()=>{
  const sample=['先交代一下背景。','结论：A 方案更稳，因为少一层转发。','```','- 路径：代码块里的行不算，哪怕带路径。','```','    - 路径：缩进行也不算，这是代码。','- 路径：配置文件在 /etc/foo/bar.conf','密码：不要记录这一行','普通的一句话，没有任何标志词。','这个结论对吗？'].join('\n')
  const out=digest(sample)
  assert.deepEqual(out,['结论：A 方案更稳，因为少一层转发。','路径：配置文件在 /etc/foo/bar.conf'])
  assert.deepEqual(digest('太短'),[])
})

test('attach: assistant replies auto-propose (autoDigest on) and can be turned off',t=>{
  const base=homeSandbox(t),store=createStore(base+'/zhiye'),journal=createJournal(base+'/zhiye')
  let listener
  attach({on:(name,cb)=>{assert.equal(name,'session/event');listener=cb}},store,journal)
  const cwd=path.join(base,'proj'),sid='ds1'
  fs.mkdirSync(cwd,{recursive:true})
  const session={header:{cwd},id:sid}
  const said='先说明背景，这件事上次已经踩过坑，这次把做法记清楚。\n结论：部署脚本必须带 --dry-run 预检。\n以后每次改完代码都先跑测试再重启引擎。'
  listener(session,{type:'assistant/message',data:{message:{content:[{type:'text',text:said}]}}})
  const rows=store.read(cwd,sid)
  assert.equal(rows.length,2)
  assert.ok(rows.every(r=>r.source==='助手回复 · 自动摘要'))
  assert.ok(rows.some(r=>r.text.includes('--dry-run')))
  assert.equal(journal.session(cwd,sid).turns.at(-1).role,'assistant')
  // 关闭 autoDigest 后不再自动沉淀，日志仍记录。
  store.configure(cwd,{autoDigest:false})
  listener(session,{type:'assistant/message',data:{message:{content:[{type:'text',text:'结论：这条不应该进记忆库。'}]}}})
  assert.equal(store.read(cwd,sid).length,2)
  assert.equal(journal.session(cwd,sid).turns.at(-1).role,'assistant')
})

test('journal recall: finds old conversations by cues, excludes current session and abstains on weak cues',t=>{
  const base=temp(t),j=createJournal(base),cwd=path.join(base,'proj')
  j.append(cwd,'old',{role:'user',text:'上次聊过 rsync 增量备份到移动硬盘，记得带 --delete 参数',turn:1})
  j.append(cwd,'old',{role:'assistant',text:'对，备份脚本里排除 .git。',turn:1})
  j.append(cwd,'cur',{role:'user',text:'rsync 增量备份要注意什么',turn:1})
  const hits=j.recall(cwd,'rsync 增量备份要注意什么',{excludeSession:'cur',limit:3})
  assert.ok(hits.length>=1)
  assert.ok(hits.every(h=>h.sessionId==='old'))
  assert.match(hits[0].text,/rsync/)
  assert.deepEqual(j.recall(cwd,'备份',{excludeSession:'cur'}),[],'单个弱线索不召回')
  assert.deepEqual(j.recall(cwd,'rsync 增量备份',{excludeSession:'old',limit:3}).filter(h=>h.sessionId==='old'),[])
  assert.deepEqual(j.recall(cwd,''),[])
})

// ---------- 成长提示块 ----------

test('growth blocks: content, budget and filtering',()=>{
  const l=lessonBlock([{id:'1234567890abcdef',rule:'规则A',fix:'修法A',verified:'verified',why:'线索：x'}])
  assert.match(l,/经验教训/)
  assert.match(l,/"rule":"规则A"/)
  assert.match(l,/"verify":"verified"/)
  assert.ok(l.length<500)
  assert.equal(lessonBlock([]),'')
  const s=skillBlock([{id:'abcdef1234567890',title:'做法',steps:['一','二','三'],why:'线索',uses:2}])
  assert.match(s,/经验做法/)
  assert.match(s,/"steps":\["一","二"\]/)
  assert.doesNotMatch(s,/三/)
  const j=journalBlock([{sessionId:'sess12345678',t:'2026-12-01T00:00:00.000Z',role:'user',text:'聊过的内容'}])
  assert.match(j,/往日对话/)
  assert.match(j,/"date":"2026-12-01"/)
  assert.match(reviewCue({due:true,sinceReview:6,pendingErrors:[],corrections:[]}),/自审/)
  assert.match(reviewCue({due:true,sinceReview:6}),/review complete/)
  assert.equal(reviewCue({due:false,pendingErrors:[],corrections:[]}),'')
  assert.match(reviewCue({due:false,pendingErrors:[{text:'x'}],corrections:[]}),/工具失败/)
  assert.match(reviewCue({due:false,pendingErrors:[],corrections:[{text:'y'}]}),/纠正/)
  const todo=todoBlock([
    {text:'交周报',due:'2026-12-20',priority:'high',status:'open',project:''},
    {text:'远处的',due:'2027-01-30',status:'open',project:''},
    {text:'别人的',due:'2026-12-19',status:'open',project:'/other'}
  ],{today:'2026-12-19',project:'/mine',days:2})
  assert.match(todo,/交周报/)
  assert.doesNotMatch(todo,/远处的/)
  assert.doesNotMatch(todo,/别人的/)
  const self=selfCue({rows:[{id:'abcdef1234',state:'active',verified:'verified',track:'user',expired:false,updated:'2026-12-01T00:00:00Z',gist:'用户偏好简洁回复'}],
    lessonsStats:{verified:2},skillsStats:{active:1},reflections:[{topic:'自审',improvement:'先查教训',summary:'x'}]})
  assert.match(self,/自我认知/)
  assert.match(self,/用户偏好简洁回复/)
  assert.match(self,/已核实教训 2/)
})

// ---------- 主入口集成 ----------

function fixture(t){
  const dir=homeSandbox(t)
  const projectDir=path.join(dir,'proj')
  fs.mkdirSync(projectDir,{recursive:true})
  const state={},handlers={}
  const agents=new Map([['s1',{session:{id:'s1',header:{cwd:projectDir}}}]])
  const register=k=>v=>{state[k]=v;return ()=>{delete state[k]}}
  const services={agents,webServer:{register:register('web')},tools:{register:register('tool')},systemPrompt:{context:register('prompt')}}
  const ctx={...services,effect:f=>f(),inject:(keys,f)=>keys.every(k=>services[k])&&f(ctx),
    on:(name,cb)=>{(handlers[name]??=[]).push(cb);return ()=>{}},logger:{warn(){}}}
  apply(ctx)
  const agent=agents.get('s1')
  const emit=(type,data)=>{for(const cb of handlers['session/event']||[])cb(agent.session,{type,data})}
  const say=text=>emit('user/message',{source:{kind:'user'},content:[{type:'text',text}]})
  const run=args=>state.tool.execute(args,{agent})
  const prompt=()=>state.prompt.text({agent})
  async function web(action,options={}){
    const req=Readable.from([JSON.stringify({sessionId:'s1',...options,action})])
    Object.assign(req,{method:'POST',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:3080','x-zhiye':'1','content-type':'application/json'},url:'/dsh-zhiye/api'})
    let result
    await state.web.handler(req,{writeHead(){},end(s){result=JSON.parse(s)}})
    return result
  }
  return {dir,projectDir,state,emit,say,run,prompt,web}
}

test('integration: tool lesson/review/evolve, prompt growth blocks, web actions',async t=>{
  const {dir,projectDir,say,run,prompt,web}=fixture(t)

  // 1) 记教训并命中
  const learn=await run({action:'lesson',operation:'learn',symptom:'端口 3000 启动报 EADDRINUSE 端口冲突',
    cause:'旧进程没退出',fix:'先 lsof -i :3000 杀掉旧进程再启动',rule:'启动服务前先检查端口占用',cues:['EADDRINUSE']})
  assert.equal(learn.ok,true)
  assert.match(learn.message,/已记下教训/)
  const id=learn.message.split('：')[1].split('（')[0]
  const found=await run({action:'lesson',operation:'match',query:'启动服务报 EADDRINUSE 怎么解决'})
  assert.match(found.message,/启动服务前先检查端口占用/)
  assert.equal((await run({action:'lesson',operation:'verify',id})).ok,true)
  assert.equal((await run({action:'lesson',operation:'use',id})).ok,true)
  assert.equal((await run({action:'lesson',operation:'learn',symptom:'x'})).ok,false,'缺修法或规则应失败')

  // 2) 首轮提示：教训块、自我认知；query 来自真实用户消息
  say('启动服务报 EADDRINUSE 怎么解决')
  let block=prompt()
  assert.match(block,/【知页 · 经验教训/)
  assert.match(block,/启动服务前先检查端口占用/)
  assert.match(block,/【知页 · 自我认知/)
  assert.doesNotMatch(block,/【知页 · 自审提示/)

  // 3) 往日对话召回（另一会话的旧聊天）
  createJournal().append(projectDir,'old-session',{role:'user',text:'上次聊过 rsync 增量备份到移动硬盘，记得带 --delete 参数',turn:1})
  say('rsync 增量备份要注意什么')
  block=prompt()
  assert.match(block,/【知页 · 往日对话/)
  assert.match(block,/rsync/)

  // 4) 自审计数到期、工具失败与用户纠正、complete 清零
  for(let i=0;i<5;i++)say('继续排查第 '+(i+2)+' 个问题')
  const st=JSON.parse((await run({action:'review',operation:'status'})).message)
  assert.equal(st.due,true)
  assert.equal(st.sinceReview,7)
  block=prompt()
  assert.match(block,/【知页 · 自审提示/)
  assert.match(block,/没自审/)
  const done=await run({action:'review',operation:'complete',text:'总结了端口冲突处理',improvement:'启动前检查端口',key:'端口冲突'})
  assert.equal(done.ok,true)
  const after=JSON.parse((await run({action:'review',operation:'status'})).message)
  assert.equal(after.due,false)
  assert.equal(after.sinceReview,0)
  const refs=JSON.parse((await run({action:'review',operation:'reflections'})).message)
  assert.equal(refs[0].summary,'总结了端口冲突处理')

  say('又遇到新问题')
  block=prompt()
  assert.doesNotMatch(block,/没自审/)
  assert.equal((await run({action:'review',operation:'status'})).ok,true)

  // 5) 进化：建议 + 固化 + 状态
  const evo=JSON.parse((await run({action:'evolve',operation:'status'})).message)
  assert.ok(evo.lessons.active>=1)
  assert.ok(Array.isArray(evo.suggestions))
  const promo=await run({action:'evolve',operation:'promote',id})
  assert.equal(promo.ok,true)
  assert.match(promo.message,/已固化为做法/)
  const sk=JSON.parse((await run({action:'skill',operation:'match',query:'启动服务 EADDRINUSE'})).message)
  assert.ok(sk.length>=1)
  assert.equal((await run({action:'evolve',operation:'promote',id:'nope'})).ok,false)

  // 6) Web 接口
  const saved=await web('lesson-save',{lesson:{symptom:'容器时区不对 UTC 偏差',rule:'容器统一设置 TZ=Asia/Shanghai',fix:'Dockerfile 加 ENV TZ=Asia/Shanghai',scope:'global'}})
  assert.equal(saved.ok,true)
  assert.equal(saved.lesson.scope,'global')
  assert.equal(saved.lesson.project,'')
  const list=await web('lesson-list')
  assert.ok(list.lessons.some(l=>l.id===saved.lesson.id))
  assert.equal((await web('lesson-verify',{id:saved.lesson.id})).lesson.verified,'verified')
  const promoted=await web('evolve-promote',{id:saved.lesson.id})
  assert.equal(promoted.ok,true)
  const status=await web('evolve-status')
  assert.ok(status.skills.active>=2)
  assert.ok(Array.isArray(status.reflections))
  const refl=await web('reflection-list')
  assert.equal(refl.reflections[0].summary,'总结了端口冲突处理')
  const rs=await web('review-status')
  assert.equal(typeof rs.sinceReview,'number')
  assert.equal((await web('lesson-archive',{id:saved.lesson.id})).lesson.state,'archived')
  assert.equal((await web('lesson-remove',{id:saved.lesson.id})).ok,true)
  assert.ok(dir)
})

test('growthText: autoRecall off keeps review cue but drops recall blocks',t=>{
  const base=temp(t)
  const lessons=createLessons(base+'/zhiye'),skills=createSkills(base+'/zhiye'),todo=createTodo(base+'/zhiye'),
    journal=createJournal(base+'/zhiye'),review=createReview(base+'/zhiye',{interval:1})
  lessons.learn({symptom:'端口冲突 EADDRINUSE',fix:'杀旧进程',rule:'启动前查端口',cues:['EADDRINUSE']})
  todo.add({text:'交周报',due:'2026-12-20'})
  review.countTurn('s1')
  const on=growthText({query:'EADDRINUSE 启动报错',settings:{autoRecall:true},lessons,skills,todo,journal,review,cwd:'/proj',sid:'s1',today:'2026-12-19'})
  assert.match(on,/经验教训/)
  assert.match(on,/自审提示/)
  const off=growthText({query:'EADDRINUSE 启动报错',settings:{autoRecall:false},lessons,skills,todo,journal,review,cwd:'/proj',sid:'s1',today:'2026-12-19'})
  assert.doesNotMatch(off,/经验教训/)
  assert.doesNotMatch(off,/待办提醒/)
  assert.match(off,/自审提示/)
})

// ---------- 手机面板 ----------

test('mobile: lessons and self-review views render from injected stores',t=>{
  const base=temp(t)
  const cwd=path.join(base,'proj'),sid='mob'
  const store=createStore(path.join(base,'zhiye'))
  const lessons=createLessons(path.join(base,'zhiye')),review=createReview(path.join(base,'zhiye'),{interval:2})
  lessons.learn({symptom:'旧进程占用端口',fix:'杀旧进程再启动',rule:'启动前先查端口',project:cwd})
  review.countTurn(sid)
  review.complete(sid,{summary:'第一次反思'})
  const handlers={},panels={}
  registerMobile({on:(id,fn)=>{handlers[id]=fn},panel:(id,def)=>{panels[id]=def}},store,()=>cwd,{lessons,review})
  const panel=panels.library,scope={sessionId:sid}
  const caps={components:['stack','text','list','options','actions','callout']}
  const view=()=>panel.view(scope,caps)
  assert.match(JSON.stringify(view()),/经验教训/)
  panel.actions.lessons(scope,{value:{}})
  const lv=JSON.stringify(view())
  assert.match(lv,/启动前先查端口/)
  panel.actions.back(scope,{value:{}})
  panel.actions.selfreview(scope,{value:{}})
  const rv=JSON.stringify(view())
  assert.match(rv,/自审/)
  assert.match(rv,/第一次反思/)
})
