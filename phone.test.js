import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {registerMobile} from './lib/mobile.js'
import {createStore} from './lib/store.js'

const legacy={components:['stack','text','list','options','actions','callout']}
const inputs={components:[...legacy.components,'textField','form']}
const modern={components:[...inputs.components,'toggle']}
const sid='phone-session'
const findForm=view=>view.children.find(node=>node.type==='form')
const commands=view=>view.children.filter(n=>n.type==='actions').flatMap(n=>n.items.map(i=>i.action.id))
const marker=({id,rev})=>({id,rev})

function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'zhiye-phone-test-'))
  t.after(()=>{
    assert.equal(dirname(root),tmpdir())
    assert.match(basename(root),/^zhiye-phone-test-/)
    rmSync(root,{recursive:true,force:true})
  })
  const cwd=join(root,'project'),branch='test-branch'
  const store=createStore(root,()=>branch)
  const handlers={}, panels={}
  registerMobile({on:(id,fn)=>{handlers[id]=fn},panel:(id,def)=>{panels[id]=def}},store,()=>cwd)
  const panel=panels.library, scope={sessionId:sid}
  return {cwd,branch,store,
    seed:(text,extra={})=>store.change(cwd,{action:'propose',text,...extra},'测试',sid),
    change:(action,row,extra={})=>store.change(cwd,{action,...marker(row),...extra},'测试',sid),
    click:(id,value={})=>panel.actions[id](scope,{value}),
    view:(caps=modern)=>panel.view(scope,caps),
    globalView:()=>panel.view({},modern),
    globalClick:(id,value={})=>panel.actions[id]({},{value}),
    data:()=>{let initial;panel.data(scope,value=>{initial=value})();return initial},
    read:id=>store.read(cwd,sid).find(r=>r.id===id)
  }
}

function seededForm(f,effects,expected,caps=modern){
  // Cover a mounted panel that changes view without re-subscribing, as well as
  // a new subscriber mounting the same view after navigation.
  assert.deepEqual(effects,[{patch:expected},{refresh:true}])
  assert.deepEqual(f.data(),expected)
  const form=findForm(f.view(caps))
  assert.ok(form)
  for(const control of form.children)assert.ok(Object.hasOwn(expected,control.bind.slice(5)))
  return form
}

test('phone verification starts empty even after doubt, and accepts empty or fresh evidence',t=>{
  const f=fixture(t)
  const proposed=f.seed('服务端口 8080')
  const old=f.change('verify',f.change('approve',proposed),{basis:'不再适用的旧证据'})
  const doubted=f.change('doubt',old)
  f.click('select',{id:doubted.id})
  const form=seededForm(f,f.click('verify',marker(doubted)),{basis:''},inputs)
  assert.match(JSON.stringify(form),/依据（可选）/)
  assert.deepEqual(form.submit.args,{mode:'verify',...marker(doubted)})
  assert.match(f.click('submit',{...form.submit.args,values:{basis:'甲'.repeat(201)}}).toast,/200/)
  assert.equal(f.read(doubted.id).rev,doubted.rev)
  assert.match(f.click('submit',{...form.submit.args,values:{}}).toast,/已标记/)
  const verified=f.read(doubted.id)
  assert.equal(verified.basis,'')
  assert.equal(verified.verified,'verified')
  f.click('doubt',marker(verified))
  const next=f.read(doubted.id)
  seededForm(f,f.click('verify',marker(next)),{basis:''})
  f.click('submit',{mode:'verify',...marker(next),values:{basis:'重新实测为 8080'}})
  assert.equal(f.read(next.id).basis,'重新实测为 8080')
})

test('legacy clients get v1 views and no unusable form buttons; doubt remains available',t=>{
  const f=fixture(t)
  const active=f.change('approve',f.seed('项目约定'))
  assert.deepEqual(commands(f.view(legacy)).slice(0,2),['settings','reload'])
  assert.ok(!commands(f.view(legacy)).some(id=>['new','find'].includes(id)))
  f.click('select',{id:active.id})
  const detail=f.view(legacy)
  assert.equal(detail.v,undefined)
  assert.ok(commands(detail).includes('history'))
  assert.ok(!commands(detail).some(id=>['edit','verify'].includes(id)))
  assert.ok(commands(f.view(inputs)).includes('verify'),'verification does not require a toggle')
  assert.ok(!commands(f.view(inputs)).includes('edit'),'project edit needs branch selection')
  f.click('verify',marker(active))
  const fallback=f.view(legacy)
  assert.deepEqual(commands(fallback),['back'])
  assert.ok(!findForm(fallback))
  f.click('submit',{values:{basis:'人工核实'}})
  assert.ok(commands(f.view(legacy)).includes('doubt'))
  assert.ok(!commands(f.view(legacy)).includes('verify'))
})

test('expired active memories cannot open a verification form',t=>{
  const f=fixture(t)
  const active=f.change('approve',f.seed('过期后不能验证'))
  f.click('select',{id:active.id})
  seededForm(f,f.click('verify',marker(active)),{basis:''})
  // Simulate the date rolling over while the form is open, without modifying the store.
  const read=f.store.read
  f.store.read=(...args)=>read(...args).map(r=>({...r,expired:true}))
  assert.ok(!findForm(f.view()))
  f.click('back')
  assert.ok(!commands(f.view()).includes('verify'))
  assert.match(f.click('verify',marker(active)).toast,/重新打开/)
  assert.ok(!findForm(f.view()))
})

test('new and edit reset or prefill bound fields; search starts from the active query',t=>{
  const f=fixture(t)
  assert.deepEqual(f.data(),{})
  f.click('new')
  const create=seededForm(f,f.click('create',{value:'project'}),{text:'',key:'',tags:'',expires:'',bound:false})
  const fields={text:'接口端口 8080',key:'port',tags:'接口, 开发',expires:'2099-01-01',bound:true}
  assert.match(f.click('submit',{...create.submit.args,values:fields}).toast,/待确认/)
  const row=f.store.read(f.cwd,sid)[0]
  assert.equal(row.branch,f.branch)
  const edit=seededForm(f,f.click('edit',marker(row)),fields)
  const {bound,...omitted}=fields
  assert.match(f.click('submit',{...edit.submit.args,values:omitted}).toast,/分支/)
  assert.equal(f.read(row.id).rev,row.rev)
  f.click('submit',{...edit.submit.args,values:{...fields,text:'接口端口 9090',tags:'接口，开发，'}})
  const edited=f.read(row.id)
  assert.equal(edited.text,'接口端口 9090')
  assert.deepEqual(edited.tags,['接口','开发'])
  assert.equal(edited.branch,f.branch)
  f.click('back')
  seededForm(f,f.click('find'),{query:''})
  f.click('submit',{mode:'find',values:{query:'  9090 '}})
  seededForm(f,f.click('find'),{query:'9090'})
})

test('session-track creation is only offered within a conversation',t=>{
  const f=fixture(t)
  f.globalClick('new')
  assert.ok(!f.globalView().children.find(n=>n.id==='create').options.some(o=>o.value==='session'))
  assert.match(f.globalClick('create',{value:'session'}).toast,/重新打开/)
  f.click('new')
  assert.ok(f.view().children.find(n=>n.id==='create').options.some(o=>o.value==='session'))
})

const kit=process.env.ZHIYE_KIT||join(process.env.DSH_HOME||join(homedir(),'.dsh'),'skills/dsh-go-plugin/kit')
let sdk
try{
  sdk=await Promise.all(['lib/testing.js','lib/view-check.js'].map(file=>import(pathToFileURL(join(kit,file)))))
}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||process.env.ZHIYE_KIT)throw error}

test('dsh-go SDK normalizes phone initialization before refresh and accepts both views',{skip:!sdk},async t=>{
  const f=fixture(t), [{createTestHost},{checkView}]=sdk
  const host=createTestHost({dir:dirname(fileURLToPath(import.meta.url))})
  t.after(()=>host.dispose())
  registerMobile(host.dshGo,f.store,()=>f.cwd)
  const scope={sessionId:sid}
  const row=f.change('approve',f.seed('服务端口 8080'))
  const call=(action,value)=>host.invoke('library',{scope,action,value})
  await call('select',{id:row.id})
  const legacyView=await host.view('library',scope,legacy)
  const effects=await call('verify',marker(row))
  assert.deepEqual(effects,{effects:[{type:'patch',id:'library',data:{basis:''}},{type:'refresh',id:'library'}],issues:[]})
  const feed=host.subscribe('library',scope)
  const currentView=await host.view('library',scope,modern)
  assert.deepEqual(feed.data,{basis:''})
  for(const [view,data] of [[legacyView.view,{}],[currentView.view,feed.data]]){
    const result=checkView(view,{data,budget:'panel'})
    assert.ok(result.ok,JSON.stringify(result.issues))
  }
})

test('语义模型页：从设置进入，状态可读，安装需二次确认',t=>{
  const f=fixture(t), home=process.env.ZHIYE_EMBED_HOME, forced=process.env.ZHIYE_EMBED_PROVIDER
  // 用空的临时模型目录：不碰真实模型，只验证页面分支。
  process.env.ZHIYE_EMBED_HOME=join(f.cwd,'..','embed-empty')
  delete process.env.ZHIYE_EMBED_PROVIDER
  t.after(()=>{
    if(home===undefined)delete process.env.ZHIYE_EMBED_HOME; else process.env.ZHIYE_EMBED_HOME=home
    if(forced===undefined)delete process.env.ZHIYE_EMBED_PROVIDER; else process.env.ZHIYE_EMBED_PROVIDER=forced
  })

  f.click('settings')
  assert.ok(commands(f.view()).includes('model'),'设置页要有语义模型入口')
  f.click('model')

  const view=f.view()
  const text=view.children.filter(n=>n.type==='text').map(n=>n.text).join('\n')
  assert.match(text,/语义模型/,'进入后要有模型页标题')
  assert.match(text,/推理后端/,'要显示当前后端')
  assert.match(text,/状态/,'要显示就绪状态')
  const ids=commands(view)
  assert.ok(ids.includes('reload'),'要有刷新')
  assert.ok(ids.includes('model-act'),'要有测试和后端切换')
  assert.ok(ids.includes('model-install'),'要有安装入口')
  assert.ok(ids.includes('back'),'要有返回')

  // 安装必须再确认一次，未确认前不能直接开始下载。
  const confirmed=f.click('model-install')
  assert.equal(confirmed.toast,undefined,'未确认时不能直接触发安装')
  f.click('model-install')
  const ask=f.view()
  assert.ok(ask.children.some(n=>n.type==='confirm'),'确认安装时要点出确认框')

  f.click('back')
  assert.match(f.view().children.filter(n=>n.type==='text').map(n=>n.text).join('\n'),/语义模型/,'返回回到模型页')
  f.click('back')
  assert.match(f.view().children.filter(n=>n.type==='text').map(n=>n.text).join('\n'),/本项目设置/,'再返回到设置页')
})

test('语义模型页：环境变量锁定后端时不给切换按钮',t=>{
  const f=fixture(t), forced=process.env.ZHIYE_EMBED_PROVIDER
  // off 是同步路径，不会启动推理进程。
  process.env.ZHIYE_EMBED_PROVIDER='off'
  t.after(()=>{
    if(forced===undefined)delete process.env.ZHIYE_EMBED_PROVIDER; else process.env.ZHIYE_EMBED_PROVIDER=forced
  })

  f.click('settings'); f.click('model')
  const view=f.view()
  const ids=commands(view)
  assert.ok(ids.includes('back')&&ids.includes('reload'),'锁定后仍能查看状态')
  assert.ok(!ids.includes('model-install'),'锁定后不提供安装')
  // 测试允许，切换后端不允许。
  const acts=view.children.filter(n=>n.type==='actions').flatMap(n=>n.items)
    .filter(i=>i.action.id==='model-act').map(i=>i.action.args.action)
  assert.deepEqual(acts,['test'],'锁定后只保留测试，不给 onnx/ollama/off 切换')
  const text=view.children.filter(n=>n.type==='text').map(n=>n.text).join('\n')
  assert.match(text,/环境变量锁定/,'要说明为什么不能改')
})
