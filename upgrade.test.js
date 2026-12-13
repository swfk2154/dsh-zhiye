import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createStore,search,snapshot} from './lib/store.js'
import {hash} from './lib/disk.js'
import {attach,candidate} from './lib/capture.js'
import {backup,restore,verify} from './lib/backup.js'
import {related} from './lib/rank.js'

function setup(t){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'zy-release-'))
  t.after(()=>{
    assert.equal(path.dirname(tmp),path.resolve(os.tmpdir()))
    assert.match(path.basename(tmp),/^zy-release-/)
    fs.rmSync(tmp,{recursive:true,force:true})
  })
  const cwd=fs.realpathSync(tmp),root=path.join(tmp,'memory')
  const env={branch:'main'},s=createStore(root,()=>env.branch)
  const op=(action,r={},fields={})=>s.change(cwd,{action,id:r.id,rev:r.rev,...fields},'测试','first')
  const add=(text,fields)=>op('propose',{},{text,...fields})
  return {cwd,tmp,root,s,op,add,env}
}

test('five scopes: session, project, daily, shared and branch fallback',t=>{
  const {s,cwd,add,env}=setup(t)
  for(const track of ['project','user','global','session','daily'])add(track,{track})
  const branch=add('main only',{branch:'main'})
  assert.equal(s.read(cwd,'first').length,6)
  assert.equal(s.read(cwd,'other').length,5)
  assert.deepEqual(s.read(cwd+'/other','first').map(r=>r.track).sort(),['global','user'])
  env.branch=''
  assert.equal(s.read(cwd,'other').length,4)
  assert.throws(()=>s.change(cwd,{id:branch.id,rev:1,action:'approve'},'测试','first'),/刷新/)
  assert.throws(()=>add('wrong',{branch:'dev'}),/分支/)
})

test('conflict revision checked; archive and approve atomically',t=>{
  const {s,cwd,add,op}=setup(t), key='server.port'
  const a=op('approve',add('8080',{key})),b=add('9090',{key})
  const current=()=>s.read(cwd).find(r=>r.id===b.id)
  const stale=current().conflictRev
  assert.throws(()=>op('approve',b),/冲突/)
  op('pin',a)
  assert.throws(()=>op('replace',b,{conflictRev:stale}),/变化/)
  op('replace',b,{conflictRev:current().conflictRev})
  assert.equal(current().state,'active')
  assert.equal(s.read(cwd).find(r=>r.id===a.id).state,'archived')
  assert.equal(snapshot(s.read(cwd)),'')
})

test('rollback requires review and honors expiration',t=>{
  const {s,cwd,add,op}=setup(t)
  const edited=op('edit',op('approve',add('before')),{text:'after'})
  const rolled=op('rollback',edited,{version:1})
  assert.equal(rolled.text,'before');assert.equal(rolled.state,'pending')
  const past=add('old',{expires:'2000-01-01'})
  assert.throws(()=>op('approve',past),/过期/)
  assert.equal(s.read(cwd).find(r=>r.id===past.id).expired,true)
  assert.throws(()=>add('bad',{expires:'2026-02-30'}),/日期/)
})

test('synonyms, mixed queries, abstention and related facts',t=>{
  const {add,op,s,cwd}=setup(t)
  const a=op('approve',add('禁止开机自启',{tags:['设备']}))
  op('approve',add('开发分支部署端口 9090',{tags:['设备']}))
  add('待确认开机自启')
  const rows=s.read(cwd)
  assert.equal(search(rows,'系统启动时自动运行','active')[0].id,a.id)
  assert.equal(search(rows,'port 9090').length,1)
  assert.equal(search(rows,'天气').length,0)
  assert.equal(related(a,rows).length,1)
  assert.doesNotMatch(snapshot(rows,'开机自启'),/待确认/)
})

test('opt in to real user capture only; never store system notices',t=>{
  const {s,cwd}=setup(t)
  let listener
  const query=attach({on:(name,cb)=>{assert.equal(name,'session/event');listener=cb}},s)
  const session={header:{cwd},id:'first'}
  s.configure(cwd,{capture:false,autoAccept:false})
  const send=(text,kind='user')=>listener(session,{type:'user/message',data:{source:{kind},content:[{type:'text',text}]}})
  send('记住：不要自动发布')
  assert.equal(s.read(cwd).length,0)
  s.configure(cwd,{capture:true,autoRecall:true})
  send('记住：这来自通知','plugin');send('记住：不要自动发布');send('记住：不要自动发布')
  assert.equal(s.read(cwd).length,1);assert.equal(s.read(cwd)[0].state,'pending')
  assert.match(query(session,cwd),/发布/)
  assert.equal(candidate('请记住我的密码'),'')
  send('请记住我的密码');assert.equal(query(session,cwd),'')
  session.header.origin='subagent';send('请记住代理的记录');assert.equal(s.read(cwd).length,1)
})

test('v1 migrates on first write; markdown is deduplicated and pending',t=>{
  const {s,cwd,root,op}=setup(t)
  fs.mkdirSync(root)
  const now=new Date().toISOString()
  const old={id:'old',text:'原内容',state:'active',updated:now,created:now,rev:2,pin:true,source:'手机'}
  fs.writeFileSync(path.join(root,hash(cwd)+'.json'),JSON.stringify({version:1,rows:[old]}))
  assert.match(snapshot(s.read(cwd)),/原内容/)
  op('pin',old)
  const result=s.ingest(cwd,['# 标题','- 新内容','- 新内容','- [branch:main] do not leak'].join(String.fromCharCode(10)),'project','first')
  assert.deepEqual(result,{added:1,skipped:2})
  assert.equal(s.read(cwd).filter(r=>r.state==='pending').length,1)
})

test('backup round trip, corrupt input and existing destination refused',t=>{
  const {s,cwd,root,add,op,tmp}=setup(t)
  op('approve',add('旧版',{track:'global'}));add('项目记录')
  s.configure(cwd,{autoRecall:true})
  const file=path.join(tmp,'archive'),dest=path.join(tmp,'restored')
  assert.equal(backup(file,root),2);assert.equal(restore(file,dest),2)
  const restored=createStore(dest)
  assert.deepEqual(restored.read(cwd),s.read(cwd));assert.deepEqual(restored.settings(cwd),s.settings(cwd))
  assert.throws(()=>restore(file,dest),/新目录/)
  const changed=JSON.parse(fs.readFileSync(file,'utf8'));changed.payload.at='bad'
  fs.writeFileSync(file,JSON.stringify(changed))
  assert.throws(()=>verify(file),/校验/)
})

test('autoAccept defaults on: AI proposals land active, manual stays pending',t=>{
  const {s,cwd}=setup(t)
  assert.equal(s.settings(cwd).autoAccept,true)
  assert.equal(s.settings(cwd).capture,true)
  assert.equal(s.settings(cwd).autoRecall,true)
  const ai=s.change(cwd,{action:'propose',text:'AI 记的端口 8080',key:'server.port'},'AI 提议','s1')
  assert.equal(ai.state,'active')
  const manual=s.change(cwd,{action:'propose',text:'手工记的一条',key:'m.one'},'手工录入','s1')
  assert.equal(manual.state,'pending')
  const clash=s.change(cwd,{action:'propose',text:'同键另一条 9090',key:'server.port'},'AI 提议','s1')
  assert.equal(clash.state,'pending')
  s.configure(cwd,{autoAccept:false})
  const off=s.change(cwd,{action:'propose',text:'关掉后的一条',key:'s.two'},'AI 提议','s1')
  assert.equal(off.state,'pending')
})
