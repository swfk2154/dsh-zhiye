import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {hash,commit,readDB,Notice} from './lib/disk.js'
import {createJournal} from './lib/journal.js'
import {exportBundle,mergeRows,pull,push} from './lib/sync.js'

// 即使某个用例漏传 root，默认库目录也落在临时目录里，绝不碰 ~/.dsh/zhiye。
const HOME=fs.mkdtempSync(join(tmpdir(),'zhiye-sync-home-'))
process.env.DSH_HOME=join(HOME,'dsh')
process.on('exit',()=>fs.rmSync(HOME,{recursive:true,force:true}))

function fixture(t){
  const root=fs.mkdtempSync(join(tmpdir(),'zhiye-sync-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}
const CWD='/tmp/zhiye-sync-project'
const project=hash(CWD)+'.json'
const journalFile=hash(CWD)+'.journal.json'
const URL_='https://sync.example/dsh-zhiye/api'
const row=(id,over={})=>({id,track:'project',text:'记忆 '+id,key:'',branch:'',session:'',expires:'',tags:[],
  created:'2026-01-01T00:00:00.000Z',updated:'2026-01-01T00:00:00.000Z',state:'active',rev:1,history:[],
  pin:false,verified:'unverified',checked:'',...over})
const db=(rows,settings={})=>({version:2,settings,rows})
const turn=(n,role='user')=>({t:'2026-01-0'+n+'T00:00:00.000Z',role,text:'第 '+n+' 条',turn:n-1})
const session=(id,turns,over={})=>({id,started:'2026-01-01T00:00:00.000Z',updated:'2026-01-01T00:00:00.000Z',
  turn:turns.length,turns,summary:'',summarizedAt:'',...over})
const journal=(sessions,cwd=CWD)=>({version:1,cwd,sessions})
const bundle=partitions=>({format:'zhiye-sync-v1',at:new Date().toISOString(),partitions})
// 假 fetch：只记录请求并回放预设响应，绝不发起真实网络请求。
function fake(reply){
  const calls=[]
  const impl=async(url,init)=>{
    const body=JSON.parse(init.body)
    calls.push({url,method:init.method,headers:init.headers,body})
    return reply(body,init)
  }
  impl.calls=calls
  return impl
}
const ok=body=>({ok:true,status:200,text:async()=>JSON.stringify(body)})
const fail=(status,body)=>({ok:false,status,text:async()=>JSON.stringify(body??{})})
const raw=(text,status=200)=>({ok:status>=200&&status<300,status,text:async()=>text})
const snapshot=root=>Object.fromEntries(fs.readdirSync(root).sort().map(n=>[n,fs.readFileSync(join(root,n),'utf8')]))

test('export carries the project partition, shared rows and the journal',t=>{
  const root=fixture(t)
  commit(root,project,db([row('p1')]))
  commit(root,'shared.json',db([row('g1',{track:'user'})]))
  commit(root,hash('/other')+'.json',db([row('o1')]))
  fs.writeFileSync(join(root,journalFile),JSON.stringify(journal({s1:session('s1',[turn(1)])})))
  const out=exportBundle({root,cwd:CWD})
  assert.equal(out.format,'zhiye-sync-v1')
  assert.ok(Number.isFinite(Date.parse(out.at)))
  assert.deepEqual(Object.keys(out),['format','at','partitions'])
  assert.deepEqual(out.partitions.map(p=>p.name),[project,'shared.json',journalFile])
  assert.deepEqual(out.partitions.map(p=>p.kind),[undefined,undefined,'journal'])
  assert.deepEqual(out.partitions[0].data,db([row('p1')]))
  assert.deepEqual(out.partitions[1].data,db([row('g1',{track:'user'})]))
  assert.deepEqual(out.partitions[2].data,journal({s1:session('s1',[turn(1)])}))
  // 不指定项目时导出库里的全部分区与日志。
  const all=exportBundle({root})
  assert.deepEqual(all.partitions.map(p=>p.name),[...['shared.json',project,hash('/other')+'.json'].sort(),journalFile])
  // 默认目录取自 DSH_HOME，不写正式数据。
  assert.deepEqual(exportBundle().partitions,[])
})

test('export skips a missing journal and refuses a malformed one',t=>{
  const root=fixture(t)
  commit(root,project,db([row('p1')]))
  assert.deepEqual(exportBundle({root,cwd:CWD}).partitions.map(p=>p.name),[project])
  fs.writeFileSync(join(root,journalFile),'{"version":1}')
  assert.throws(()=>exportBundle({root,cwd:CWD}),Notice)
  // 日志里记的 cwd 必须与文件名互相对应，否则 journal.js 读不回来。
  fs.writeFileSync(join(root,journalFile),JSON.stringify(journal({},'/other')))
  assert.throws(()=>exportBundle({root,cwd:CWD}),Notice)
  assert.throws(()=>exportBundle({root,cwd:'relative/path'}),Notice)
})

test('export finds the partition through a symlinked project path',t=>{
  const base=fixture(t),root=join(base,'store'),real=join(base,'real'),link=join(base,'link')
  fs.mkdirSync(root);fs.mkdirSync(real);fs.symlinkSync(real,link,'dir')
  commit(root,hash(real)+'.json',db([row('p1')]))
  assert.deepEqual(exportBundle({root,cwd:link}).partitions.map(p=>p.name),[hash(real)+'.json'])
  assert.deepEqual(exportBundle({root,cwd:real}).partitions.map(p=>p.name),[hash(real)+'.json'])
})

test('mergeRows lets the higher rev win and dedupes by the store key',()=>{
  const local=row('a',{rev:2,updated:'2026-02-01T00:00:00.000Z'})
  const stale=row('a',{rev:1,text:'旧版'})
  const fresh=row('a',{rev:3,text:'新版',updated:'2026-03-01T00:00:00.000Z'})
  const win=mergeRows([local],[fresh])
  assert.deepEqual(win.rows,[fresh])
  assert.deepEqual(win.conflicts,[])
  assert.equal(win.rows[0],fresh)
  // 低 rev 不覆盖，也不算冲突。
  const lose=mergeRows([local],[stale])
  assert.deepEqual(lose.rows,[local])
  assert.deepEqual(lose.conflicts,[])
  // 同 rev 同内容、只是键顺序不同：不算冲突，保留已有对象。
  const reordered=Object.fromEntries(Object.entries(local).reverse())
  const same=mergeRows([local],[reordered])
  assert.deepEqual(same.conflicts,[])
  assert.equal(same.rows[0],local)
  // 去重键 = 范围 + 规范化正文：id 不同但重复，保留 updated 新的。
  const dupNewer=row('b',{text:'记忆 a',updated:'2026-04-01T00:00:00.000Z'})
  const dupOlder=row('c',{text:'  记忆 A  ',updated:'2026-01-15T00:00:00.000Z'})
  assert.deepEqual(mergeRows([local],[dupNewer]),{rows:[dupNewer],conflicts:[]})
  assert.deepEqual(mergeRows([local],[dupOlder]),{rows:[local],conflicts:[]})
  // 范围不同（分支、轨道）就不是重复。
  assert.equal(mergeRows([local],[row('d',{text:'记忆 a',branch:'main'})]).rows.length,2)
  assert.equal(mergeRows([local],[row('e',{text:'记忆 a',track:'daily'})]).rows.length,2)
  // 传入的行对象不被修改。
  assert.equal(local.rev,2)
  assert.equal(local.text,'记忆 a')
})

test('mergeRows reports conflicts without deleting anything',()=>{
  const local=row('a',{rev:2,text:'本地版本'})
  const diverged=row('a',{rev:2,text:'远端版本'})
  const tie=mergeRows([local],[diverged])
  assert.equal(tie.rows.length,1)
  assert.equal(tie.rows[0],local)
  assert.deepEqual(tie.conflicts,[{id:'a',kept:'a:2',dropped:'a:2',reason:'版本号相同但内容不同，保留已有版本。'}])
  // 同一事实键、内容不同：已有条目原样保留，远端版本不写入，只报告。
  const fact=row('k1',{key:'server.port',text:'端口 9000'})
  const clash=row('k2',{key:'server.port',text:'端口 8080',rev:5})
  const second=mergeRows([fact],[clash])
  assert.deepEqual(second.rows,[fact])
  assert.deepEqual(second.conflicts,[{id:'k2',kept:'k1:1',dropped:'k2:5',reason:'同一事实键已有已确认条目，该版本未写入。'}])
  // 待确认的同键条目不算冲突，照常并入，交给面板的「核对替换」。
  assert.equal(mergeRows([fact],[row('k3',{key:'server.port',text:'端口 7000',state:'pending'})]).rows.length,2)
  // 已归档的同键条目也不算冲突。
  assert.equal(mergeRows([fact],[row('k4',{key:'server.port',text:'端口 6000',state:'archived'})]).rows.length,2)
  assert.throws(()=>mergeRows([],null),Notice)
  assert.throws(()=>mergeRows([],[{text:'没有 id'}]),Notice)
})

test('pull merges remote rows and journal sessions into the local store',async t=>{
  const root=fixture(t)
  commit(root,project,{...db([row('a'),row('l',{key:'server.port',text:'端口 9000'})],{capture:false}),cwd:CWD})
  fs.writeFileSync(join(root,journalFile),JSON.stringify(journal({
    s0:session('s0',[turn(1)]),
    s1:session('s1',[turn(1)],{summary:'本地摘要',summarizedAt:'2026-01-02T00:00:00.000Z'}),
  })))
  const remote=bundle([
    {name:project,data:{...db([row('a',{rev:3,text:'远端修订',updated:'2026-03-01T00:00:00.000Z'}),
      row('n'),row('k',{key:'server.port',text:'端口 8080'})],{autoAccept:false}),cwd:CWD}},
    {name:journalFile,kind:'journal',data:journal({s1:session('s1',[turn(1),turn(2)]),s2:session('s2',[turn(1)])})},
  ])
  const impl=fake(()=>ok({bundle:remote}))
  const out=await pull({url:URL_,token:'  t0ken  ',cwd:CWD,root,fetchImpl:impl})
  assert.deepEqual(out,{added:1,updated:1,journalSessions:2,
    conflicts:[{id:'k',kept:'l:1',dropped:'k:1',reason:'同一事实键已有已确认条目，该版本未写入。'}]})
  assert.deepEqual(Object.keys(out).sort(),['added','conflicts','journalSessions','updated'])
  const after=readDB(root,project)
  assert.deepEqual(after.rows.map(r=>[r.id,r.rev,r.text]),[['a',3,'远端修订'],['l',1,'端口 9000'],['n',1,'记忆 n']])
  assert.deepEqual(after.settings,{capture:false})
  assert.equal(after.cwd,CWD)
  // 日志：远端消息更多的会话覆盖本地，新会话并入，本地摘要补缺。
  const book=createJournal(root)
  assert.deepEqual(book.sessions(CWD).map(s=>s.id).sort(),['s0','s1','s2'])
  assert.equal(book.session(CWD,'s1').turns.length,2)
  assert.equal(book.session(CWD,'s1').summary,'本地摘要')
  assert.equal(book.stats(CWD).sessions,3)
  // 请求形状：POST、令牌头、动作与导出包。
  assert.equal(impl.calls.length,1)
  const [call]=impl.calls
  assert.equal(call.url,URL_)
  assert.equal(call.method,'POST')
  assert.equal(call.headers['X-Zhiye-Token'],'t0ken')
  assert.equal(call.headers['Content-Type'],'application/json')
  assert.equal(call.body.action,'sync-pull')
  assert.equal(call.body.cwd,CWD)
  assert.equal(call.body.bundle.format,'zhiye-sync-v1')
  assert.deepEqual(call.body.bundle.partitions.map(p=>p.name),[project,journalFile])
})

test('pull fills an empty store, accepts a bare bundle and omits an empty token',async t=>{
  const root=fixture(t)
  const remote=bundle([
    {name:project,data:{...db([row('n')],{autoAccept:false}),cwd:CWD}},
    {name:journalFile,kind:'journal',data:journal({s1:session('s1',[turn(1)])})},
  ])
  const impl=fake(()=>ok(remote))
  const out=await pull({url:URL_,cwd:CWD,root,fetchImpl:impl})
  assert.deepEqual(out,{added:1,updated:0,conflicts:[],journalSessions:1})
  const stored=readDB(root,project)
  assert.deepEqual(stored.rows.map(r=>r.id),['n'])
  assert.equal(stored.cwd,CWD)
  assert.deepEqual(stored.settings,{})
  assert.equal(createJournal(root).stats(CWD).sessions,1)
  assert.equal('X-Zhiye-Token' in impl.calls[0].headers,false)
  // 重复拉取同一份数据不再改动任何东西。
  const again=await pull({url:URL_,cwd:CWD,root,fetchImpl:fake(()=>ok(remote))})
  assert.deepEqual(again,{added:0,updated:0,conflicts:[],journalSessions:0})
})

test('push sends the bundle and reports what the remote accepted',async t=>{
  const root=fixture(t)
  commit(root,project,db([row('a'),row('b')]))
  fs.writeFileSync(join(root,journalFile),JSON.stringify(journal({s1:session('s1',[turn(1)])})))
  const conflict={id:'a',kept:'a:1',dropped:'a:2',reason:'版本号相同但内容不同，保留已有版本。'}
  const impl=fake(()=>ok({accepted:2,conflicts:[conflict]}))
  const out=await push({url:URL_,token:'t',cwd:CWD,root,fetchImpl:impl})
  assert.deepEqual(out,{sent:2,accepted:2,conflicts:[conflict]})
  const [call]=impl.calls
  assert.equal(call.method,'POST')
  assert.equal(call.headers['X-Zhiye-Token'],'t')
  assert.equal(call.body.action,'sync-push')
  assert.deepEqual(call.body.bundle.partitions.map(p=>[p.name,p.kind]),[[project,undefined],[journalFile,'journal']])
  // 远端没报冲突时给空数组；推送不改动本地。
  const before=snapshot(root)
  const plain=await push({url:URL_,token:'t',cwd:CWD,root,fetchImpl:fake(()=>ok({accepted:0}))})
  assert.deepEqual(plain,{sent:2,accepted:0,conflicts:[]})
  assert.deepEqual(snapshot(root),before)
})

test('non-2xx replies and transport errors are refused without touching the store',async t=>{
  const root=fixture(t)
  commit(root,project,db([row('a')]))
  const before=snapshot(root)
  await assert.rejects(()=>pull({url:URL_,token:'t',cwd:CWD,root,fetchImpl:fake(()=>fail(403,{error:'token required'}))}),
    e=>e instanceof Notice&&/403/.test(e.message)&&/token required/.test(e.message))
  await assert.rejects(()=>push({url:URL_,token:'t',cwd:CWD,root,fetchImpl:fake(()=>fail(500))}),
    e=>e instanceof Notice&&/500/.test(e.message))
  await assert.rejects(()=>pull({url:URL_,token:'t',cwd:CWD,root,fetchImpl:fake(()=>raw('网关错误',502))}),
    e=>e instanceof Notice&&/502/.test(e.message))
  await assert.rejects(()=>push({url:URL_,token:'t',cwd:CWD,root,fetchImpl:fake(()=>{throw Error('ECONNREFUSED')})}),
    e=>e instanceof Notice&&/无法连接远端/.test(e.message)&&/ECONNREFUSED/.test(e.message))
  assert.deepEqual(snapshot(root),before)
})

test('non-https urls are refused before any request or disk access',async t=>{
  const root=join(fixture(t),'store')
  for(const url of ['http://h/api','http:/h/api','ftp://h/api','not a url','',null]){
    const impl=fake(()=>assert.fail('不应发起请求'))
    await assert.rejects(()=>pull({url,token:'t',cwd:CWD,root,fetchImpl:impl}),Notice)
    await assert.rejects(()=>push({url,token:'t',cwd:CWD,root,fetchImpl:impl}),Notice)
    assert.equal(impl.calls.length,0)
  }
  await assert.rejects(()=>pull({url:URL_,cwd:CWD,root,fetchImpl:'not a function'}),Notice)
  assert.equal(fs.existsSync(root),false)
})

test('malformed remote data is refused without writing anything',async t=>{
  const root=fixture(t)
  commit(root,project,db([row('a')]))
  fs.writeFileSync(join(root,journalFile),JSON.stringify(journal({s1:session('s1',[turn(1)])})))
  const before=snapshot(root)
  const good={name:project,data:db([row('n')])}
  const replies=[
    ()=>ok({format:'zhiye-backup-v1',partitions:[good]}),
    ()=>ok({bundle:{format:'zhiye-sync-v1',partitions:'x'}}),
    ()=>raw('<html>502</html>'),
    ()=>ok(bundle([{name:'../evil.json',data:db([])}])),
    ()=>ok(bundle([good,{name:project,data:db([])}])),
    ()=>ok(bundle([good,{name:'shared.json',data:db([row('x')])}])),
    ()=>ok(bundle([good,{name:project,data:{version:2,settings:{},rows:[{id:'bad'}]}}])),
    ()=>ok(bundle([good,{name:project,kind:'journal',data:db([])}])),
    ()=>ok(bundle([good,{name:journalFile,kind:'journal',data:{version:1,cwd:CWD,sessions:{s1:{id:'s1'}}}}])),
    ()=>ok(bundle([good,{name:journalFile,kind:'journal',data:journal({},'/other')}])),
    ()=>ok(bundle([good,{name:journalFile,kind:'journal',data:journal({s1:{...session('s1',[turn(1)]),turns:[{...turn(1),text:'  '}]}})}])),
    ()=>ok(bundle([good,{name:journalFile,kind:'journal',data:journal({['__proto__']:session('p',[turn(1)])})}])),
    ()=>ok(bundle([good,{name:project,kind:'mystery',data:db([])}])),
  ]
  for(const [i,reply] of replies.entries()){
    const impl=fake(reply)
    await assert.rejects(()=>pull({url:URL_,token:'t',cwd:CWD,root,fetchImpl:impl}),Notice,'第 '+(i+1)+' 个响应应当被拒绝')
    assert.equal(impl.calls.length,1)
  }
  for(const reply of [()=>ok({ok:true}),()=>ok({accepted:-1}),()=>ok({accepted:2,conflicts:'x'}),()=>raw('null')]){
    await assert.rejects(()=>push({url:URL_,token:'t',cwd:CWD,root,fetchImpl:fake(reply)}),Notice)
  }
  assert.deepEqual(snapshot(root),before)
})
