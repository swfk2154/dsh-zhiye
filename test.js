import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {Readable} from 'node:stream'
import {apply} from './lib/index.js'
import {createStore,snapshot,search} from './lib/store.js'

function sandbox(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zhiye-test-'))
  const prev=process.env.DSH_HOME
  process.env.DSH_HOME=dir
  t.after(()=>{
    if(prev===undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME=prev
    assert.equal(path.dirname(dir),path.resolve(os.tmpdir()))
    assert.match(path.basename(dir),/^zhiye-test-/)
    fs.rmSync(dir,{recursive:true,force:true})
  })
  return dir
}

test('project separation, deduplication, stale edits and lifecycle',t=>{
  const dir=sandbox(t), s=createStore(), other=dir+'/other'
  const change=(action,r={},text)=>s.change(dir,{action,id:r.id,rev:r.rev,text},'测试','s')
  const a=change('propose',{},'项目端口 8080')
  assert.deepEqual(s.read(other),[])
  const repeated=change('propose',{},'项目端口 ８０８０')
  assert.equal(repeated.id,a.id,'重复提议应回车到同一条')
  assert.equal(repeated.hits,1)
  assert.equal(s.read(dir).length,1)
  assert.throws(()=>change('pin',a),/状态/)
  const b=change('approve',a)
  assert.throws(()=>change('propose',{},'项目端口 8080'),/相同/,'与已确认条目重复仍应拒绝')
  assert.throws(()=>change('edit',a,'另一个值'),/刷新/)
  const c=change('pin',b)
  assert.match(snapshot(createStore().read(dir)),/8080/)
  const d=change('edit',c,'端口 9000')
  assert.equal(d.state,'pending')
  assert.equal(snapshot(s.read(dir)),'')
  const e=change('archive',d)
  assert.equal(change('restore',e).state,'pending')
  change('delete',change('archive',s.read(dir)[0]))
  assert.deepEqual(s.read(dir),[])
})

test('query abstains, caps context and preserves unreadable data',t=>{
  const dir=sandbox(t),s=createStore()
  for(const ch of ['甲','乙']) {
    const a=s.change(dir,{action:'propose',text:ch.repeat(1300)+' 端口 9090'})
    const b=s.change(dir,{...a,action:'approve'})
    const pin=()=>s.change(dir,{...b,action:'pin'})
    if(ch==='甲')pin();else assert.throws(pin,/预算/)
  }
  assert.equal(search(s.read(dir),'天气').length,0)
  assert.equal(search(s.read(dir),'9090 甲').length,1)
  assert.equal(s.read(dir).filter(x=>x.pin).length,1)
  const root=path.join(dir,'zhiye'), file=path.join(root,fs.readdirSync(root)[0])
  fs.writeFileSync(file,'{')
  assert.throws(()=>s.change(dir,{action:'propose',text:'新内容'}))
  assert.equal(fs.readFileSync(file,'utf8'),'{')
})

function services(dir){
  const state={}
  const agents=new Map(['phone','web','next'].map(id=>[id,{session:{id,header:{cwd:dir}}}]))
  const register=k=>v=>{state[k]=v;return ()=>{delete state[k]}}
  const services={agents,webServer:{register:register('web')},tools:{register:register('tool')},systemPrompt:{context:register('prompt')}}
  const run=args=>state.tool.execute(args,{agent:agents.get('next')})
  async function web(action,options={}) {
    const req=Readable.from([JSON.stringify({sessionId:'web',...options,action})])
    Object.assign(req,{method:'POST',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:3080','x-zhiye':'1','content-type':'application/json'},url:'/dsh-zhiye/api'})
    let result
    await state.web.handler(req,{writeHead(){},end(s){result=JSON.parse(s)}})
    return result
  }
  const prompt=()=>state.prompt.text({agent:agents.get('next')})
  return {services,state,run,web,prompt}
}

test('official host contracts without phone: proposals never self-approve',async t=>{
  const {services,run,web,prompt}=servicesFor(t)
  const ctx={...services,effect:f=>f(),inject:(keys,f)=>keys.every(k=>services[k])&&f(ctx)}
  apply(ctx)
  await web('settings',{autoAccept:false})
  assert.equal((await run({action:'propose',text:'测试 2026'})).ok,true)
  const [row]=(await web('list')).rows
  assert.equal((await run({...row,action:'approve'})).ok,false)
  assert.equal((await run({action:'read',id:row.id})).ok,false)
  assert.equal(prompt(),'','待确认的条目不进提示')
  assert.equal((await web('approve',row)).ok,true)
  assert.match((await run({action:'search',query:'测试'})).message,/2026/)
  // 确认后只给摘要索引，正文要靠 read 取；置顶也不会把正文塞进每一轮。
  const block=prompt()
  assert.match(block,/"gist":"测试 2026"/)
  assert.doesNotMatch(block,/"text":/)
  assert.match(block,/zhiye read/)
  assert.ok((await web('list',{sessionId:'missing'})).error)
})
function servicesFor(t){return services(sandbox(t))}

test('official Web module registers the conversation tab',async()=>{
  let module;const tabs=new Map()
  globalThis.window={__ModuleLoader__:{load(spec){module=spec.factory(()=>({createElement:(tag,props)=>({tag,props})}))}}}
  try {
    await import('./lib/client.js')
    module.apply({effect:f=>f(),slots:{inject:(_,f)=>f(),register:(spec,render)=>{tabs.set(spec.name,{spec,render})}}})
    const tab=tabs.get('conversation.view')
    // lib/client.js 的 WEB_SETTINGS_ENABLED=true 时，Web 设置项应注册（手机侧另有原生面板）。
    // 若再次关闭该开关，需同步把下面两项断言改回 undefined。
    assert.equal(tabs.get('settings.section').spec.name,'settings.section')
    assert.ok(tabs.get('settings.section.icon'))
    assert.equal(tab.spec.name,'conversation.view')
    assert.equal(tab.render({sessionId:'test'}).props.sessionId,'test')
  } finally {delete globalThis.window}
})

const kit=process.env.ZHIYE_KIT
test('dsh-Go collect → Web approve → phone pin → new session read → archive',{skip:!kit},async t=>{
  const {createTestHost}=await import(pathToFileURL(path.join(kit,'lib/testing.js')))
  const {checkView}=await import(pathToFileURL(path.join(kit,'lib/view-check.js')))
  const {services,run,web,prompt}=servicesFor(t)
  const host=createTestHost({dir:process.cwd(),services})
  apply(host.ctx)
  await web('settings',{autoAccept:false})
  const scope={sessionId:'phone'}
  async function view(){
    const {view}=await host.view('library',scope)
    const checked=checkView(view)
    assert.equal(checked.ok,true,JSON.stringify(checked.issues))
    return view
  }
  const click=(action,value)=>host.invoke('library',{scope,action,value})
  await view()
  const legacy=await host.view('library',scope,{components:['text','actions','stack','options','list']})
  assert.ok(checkView(legacy.view).ok)
  assert.doesNotMatch(JSON.stringify(legacy.view),/textField|"id":"new"/)
  const saved=await host.invoke('collect',{scope,context:{message:'手机记录：使用 UTF-8'}})
  assert.deepEqual(saved.issues,[])
  assert.match(JSON.stringify(await view()),/UTF-8/)
  const [row]=(await web('list')).rows
  assert.equal(row.state,'pending')
  assert.equal(prompt(),'')
  await web('approve',row)
  const active=(await web('list')).rows[0]
  await click('pin',{id:active.id,rev:active.rev})
  assert.match(prompt(),/UTF-8/)
  assert.match((await run({action:'read',id:row.id})).message,/UTF-8/)
  await click('back')
  assert.match(JSON.stringify(await view()),/手机记录/)
  const pinned=(await web('list')).rows[0]
  await web('archive',pinned)
  assert.equal(prompt(),'')
  await host.invoke('save',{scope,context:{draft:'第二条'}})
  assert.equal((await web('list')).counts.pending,1)
  await host.invoke('lookup',{scope,context:{draft:'第二'}})
  assert.doesNotMatch(JSON.stringify(await view()),/UTF-8/)
})

test('mobile form → confirmed Web conflict replacement → only current evidence is returned',{skip:!kit},async t=>{
  const {createTestHost}=await import(pathToFileURL(path.join(kit,'lib/testing.js')))
  const {checkView}=await import(pathToFileURL(path.join(kit,'lib/view-check.js')))
  const {services,run,web}=servicesFor(t)
  const host=createTestHost({dir:process.cwd(),services})
  apply(host.ctx)
  const scope={sessionId:'phone'}
  const click=(action,value)=>host.invoke('library',{scope,action,value})
  await click('new')
  await click('create',{value:'project'})
  const form=await host.view('library',scope,{components:['form','textField','toggle','text','stack','actions']})
  assert.equal(form.view.v,2)
  const check=checkView(form.view,{data:{text:'服务端口 8080',key:'port',tags:'',expires:'',bound:false}})
  assert.ok(check.ok,JSON.stringify(check.issues))
  await click('submit',{values:{text:'服务端口 8080',key:'port',tags:'应用，部署',expires:''}})
  const [a]=(await web('list')).rows
  assert.deepEqual(a.tags,['应用','部署'])
  assert.ok((await web('approve',a)).ok)
  assert.ok((await web('propose',{text:'服务端口 9090',key:'port'})).ok)
  const [b]=(await web('list',{issue:'conflict'})).rows
  assert.ok((await web('replace',{id:b.id,rev:b.rev})).error)
  assert.ok((await web('replace',b)).ok)
  assert.equal((await run({action:'read',id:a.id})).ok,false)
  const found=await run({action:'search',query:'端口'})
  assert.match(found.message,/9090/)
  assert.doesNotMatch(found.message,/8080/)
  assert.equal((await web('list',{state:'archived'})).rows[0].text,'服务端口 8080')
  assert.ok((await web('edit',{...b,rev:b.rev+1,text:'改版端口 9091'})).ok)
  const [edit]=(await web('list',{state:'pending'})).rows
  assert.ok(edit.history.length)
  assert.ok((await web('approve',edit)).ok)
  assert.doesNotMatch((await run({action:'read',id:b.id})).message,/9090|history/)
})

test('settings lists projects and opens a library without live session',async t=>{
  const {services,web}=servicesFor(t)
  const ctx={...services,effect:f=>f(),inject:(keys,f)=>keys.every(k=>services[k])&&f(ctx)}
  apply(ctx)
  const cwd=services.agents.get('web').session.header.cwd
  services.agents.list=()=>[...services.agents.values()]
  assert.equal((await web('projects')).projects.length,1)
  const scope={cwd:fs.realpathSync(cwd),sessionId:''}
  assert.ok((await web('propose',{...scope,text:'来自设置页'})).ok)
  services.agents.clear()
  assert.equal((await web('projects')).projects[0].cwd,scope.cwd)
  const list=await web('list',scope)
  assert.equal(list.rows[0].text,'来自设置页')
  assert.ok((await web('list',{...scope,cwd:'/unknown-zhiye'})).error)
  assert.ok((await web('propose',{...scope,track:'session',text:'禁止'})).error)
})


test('web api refuses proxied, cross-origin and untokened callers',async t=>{
  const {services,state}=servicesFor(t)
  const ctx={...services,effect:f=>f(),inject:(keys,f)=>keys.every(k=>services[k])&&f(ctx)}
  apply(ctx)
  const run=async headers=>{
    const req=Readable.from([JSON.stringify({action:'projects'})])
    Object.assign(req,{method:'POST',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:3080','x-zhiye':'1','content-type':'application/json',...headers},url:'/dsh-zhiye/api'})
    let result
    await state.web.handler(req,{writeHead(){},end(s){result=JSON.parse(s)}})
    return result
  }
  const direct=await run({})
  assert.equal(direct.error,undefined,`loopback direct call must pass: ${JSON.stringify(direct)}`)
  const proxied=await run({'x-forwarded-for':'203.0.113.9'})
  assert.match(proxied.error,/未被信任/)
  const crossSite=await run({'sec-fetch-site':'cross-site'})
  assert.match(crossSite.error,/未被信任/)
  const crossOrigin=await run({origin:'https://evil.example'})
  assert.match(crossOrigin.error,/未被信任/)
})

test('verification state survives approval, resets on edit and shows in prompt',t=>{
  const dir=sandbox(t),s=createStore()
  const a=s.change(dir,{action:'propose',text:'部署端口 8080'},'测试','s')
  const b=s.change(dir,{action:'approve',id:a.id,rev:a.rev},'测试','s')
  assert.equal(b.verified,'unverified','新条目默认未验证')
  const pinned=s.change(dir,{action:'pin',id:b.id,rev:b.rev},'测试','s')
  assert.match(snapshot(s.read(dir)),/"verify":"unverified"/,'未验证条目在提示里带标记')
  const v=s.change(dir,{action:'verify',id:pinned.id,rev:pinned.rev,basis:'用 curl 实测 200'},'测试','s')
  assert.equal(v.verified,'verified')
  assert.equal(v.basis,'用 curl 实测 200')
  assert.ok(v.checked)
  assert.match(snapshot(s.read(dir)),/"verify":"verified"/,'提示显式保留已验证状态')
  const e=s.change(dir,{action:'edit',id:v.id,rev:v.rev,text:'部署端口 9090'},'测试','s')
  assert.equal(e.verified,'unverified','正文改动后旧验证作废')
  assert.equal(e.checked,'')
  assert.equal(e.basis,'')
  assert.match(e.history[0].basis,/curl/)
})

test('long chinese query keeps partial matches instead of dropping them',t=>{
  const dir=sandbox(t),s=createStore()
  const row=s.change(dir,{action:'propose',text:'用户要求通过 pc 串行执行 PowerShell 命令，定时任务由 cron 触发'},'测试','s')
  s.change(dir,{...row,action:'approve'},'测试','s')
  assert.ok(search(s.read(dir),'任务').length>=1)
  assert.ok(search(s.read(dir),'定时任务').length>=1,'四字查询不应整体丢弃')
  assert.equal(search(s.read(dir),'完全无关的词汇').length,0)
})

test('tool results carry the verification state the description promises',async t=>{
  const {services,run,web}=servicesFor(t)
  const ctx={...services,effect:f=>f(),inject:(keys,f)=>keys.every(k=>services[k])&&f(ctx)}
  apply(ctx)
  await run({action:'propose',text:'部署端口 8080',key:'server.port'})
  const [row]=(await web('list')).rows
  await web('approve',row)
  assert.match((await run({action:'search',query:'端口'})).message,/"verify":"unverified"/)
  assert.match((await run({action:'read',id:row.id})).message,/"verify":"unverified"/)
  const active=(await web('list')).rows[0]
  assert.ok((await web('verify',{id:active.id,rev:active.rev,basis:'curl 实测 200'})).ok)
  const found=(await run({action:'search',query:'端口'})).message
  assert.match(found,/"verify":"verified"/)
  assert.match(found,/curl 实测 200/)
  assert.match((await run({action:'read',id:row.id})).message,/"checked":"/)
  const verified=(await web('list')).rows[0]
  const edit=await web('edit',{id:row.id,rev:verified.rev,text:'部署端口 9090'})
  assert.ok(edit.ok)
  const pending=(await web('list')).rows[0]
  assert.ok((await web('approve',{id:row.id,rev:pending.rev})).ok)
  const changed=JSON.parse((await run({action:'read',id:row.id})).message)
  assert.equal(changed.verify,'unverified')
  assert.equal(changed.basis,undefined)
})

test('proxied callers need the configured token',async t=>{
  const {services,state}=servicesFor(t)
  const ctx={...services,effect:f=>f(),inject:(keys,f)=>keys.every(k=>services[k])&&f(ctx)}
  apply(ctx)
  const prev=process.env.ZHIYE_API_TOKEN
  process.env.ZHIYE_API_TOKEN='s3cret-token'
  t.after(()=>{if(prev===undefined)delete process.env.ZHIYE_API_TOKEN;else process.env.ZHIYE_API_TOKEN=prev})
  const call=async headers=>{
    const req=Readable.from([JSON.stringify({action:'projects'})])
    Object.assign(req,{method:'POST',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:3080','x-zhiye':'1','content-type':'application/json',...headers},url:'/dsh-zhiye/api'})
    let result
    await state.web.handler(req,{writeHead(){},end(s){result=JSON.parse(s)}})
    return result
  }
  assert.match((await call({'x-forwarded-for':'203.0.113.9'})).error,/未被信任/)
  assert.match((await call({'x-forwarded-for':'203.0.113.9','x-zhiye-token':'wrong-length-token'})).error,/未被信任/)
  assert.equal((await call({'x-forwarded-for':'203.0.113.9','x-zhiye-token':'s3cret-token'})).error,undefined)
})

test('editing keeps the session a shared-track row was recorded in',t=>{
  const dir=sandbox(t),s=createStore()
  const a=s.change(dir,{action:'propose',text:'项目约定 A'},'测试','first')
  const b=s.change(dir,{action:'approve',id:a.id,rev:a.rev},'测试','first')
  const c=s.change(dir,{action:'edit',id:b.id,rev:b.rev,text:'项目约定 B'},'测试','second')
  assert.equal(c.session,'first')
  assert.equal(c.state,'pending')
})

test('mobile verify form records the basis',{skip:!kit},async t=>{
  const {createTestHost}=await import(pathToFileURL(path.join(kit,'lib/testing.js')))
  const {checkView}=await import(pathToFileURL(path.join(kit,'lib/view-check.js')))
  const {services,web}=servicesFor(t)
  const host=createTestHost({dir:process.cwd(),services})
  apply(host.ctx)
  const scope={sessionId:'phone'}
  const click=(action,value)=>host.invoke('library',{scope,action,value})
  await click('new')
  await click('create',{value:'project'})
  await click('submit',{values:{text:'服务端口 8080',key:'port',tags:'',expires:''}})
  const [row]=(await web('list')).rows
  await web('approve',row)
  const active=(await web('list')).rows[0]
  await click('select',{id:active.id})
  await click('verify',{id:active.id,rev:active.rev})
  const form=await host.view('library',scope,{components:['form','textField','toggle','text','stack','actions']})
  assert.equal(form.view.v,2)
  assert.ok(checkView(form.view,{data:{basis:''}}).ok,JSON.stringify(checkView(form.view,{data:{basis:''}}).issues))
  await click('submit',{values:{basis:'curl 实测 200'}})
  const verified=(await web('list')).rows[0]
  assert.equal(verified.verified,'verified')
  assert.equal(verified.basis,'curl 实测 200')
  await click('doubt',{id:verified.id,rev:verified.rev})
  assert.equal((await web('list')).rows[0].verified,'doubted')
})

test('exported multiline Markdown preserves nested list, heading and blank lines',async t=>{
  const {services,web}=servicesFor(t)
  const ctx={...services,effect:f=>f(),inject:(keys,f)=>keys.every(k=>services[k])&&f(ctx)}
  apply(ctx)
  const text='部署步骤\n- 先备份\n\n# 回滚说明\n  保留原始缩进'
  const created=await web('propose',{text})
  assert.ok(created.ok)
  const byId=await web('list',{memoryId:created.row.id})
  assert.equal(byId.rows[0].text,text)
  assert.equal((await web('list',{memoryId:'missing'})).total,0)
  const {markdown}=await web('export',{memoryId:created.row.id})
  assert.deepEqual(await web('import',{markdown,track:'daily'}),{added:1,skipped:0})
  const imported=await web('list',{track:'daily'})
  assert.equal(imported.total,1)
  assert.equal(imported.rows[0].text,text)
  assert.equal(imported.rows[0].state,'pending')
})

test('project toggles preserve the other value when updated separately',async t=>{
  const {services,web}=servicesFor(t)
  const ctx={...services,effect:f=>f(),inject:(keys,f)=>keys.every(k=>services[k])&&f(ctx)}
  apply(ctx)
  assert.equal((await web('settings',{capture:true})).capture,true)
  const saved=await web('settings',{autoRecall:true})
  assert.equal(saved.capture,true)
  assert.equal(saved.autoRecall,true)
})
