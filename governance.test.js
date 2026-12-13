import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {spawn} from 'node:child_process'
import {createHmac} from 'node:crypto'
import {createGovernance,can,ACTIONS,HIGH_RISK,auditName,rolesName} from './lib/governance.js'
import {withLock,tracks} from './lib/disk.js'

// 只在 os.tmpdir() 下建临时库；DSH_HOME 一并指向临时目录，
// 即使有代码走默认根目录也碰不到 ~/.dsh/zhiye。
function fixture(t){
  const root=fs.mkdtempSync(join(tmpdir(),'zhiye-governance-'))
  const prev=process.env.DSH_HOME
  process.env.DSH_HOME=join(root,'home')
  t.after(()=>{
    if(prev===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=prev
    assert.equal(dirname(root),resolve(tmpdir()))
    assert.match(basename(root),/^zhiye-governance-/)
    fs.rmSync(root,{recursive:true,force:true})
  })
  return root
}
// 固定时钟，避免测试依赖真实时间。
function setup(t,options){
  const root=fixture(t)
  let clock=Date.parse('2026-01-01T00:00:00.000Z')
  const gov=createGovernance(root,{now:()=>clock,...options})
  return {root,gov,cwd:join(root,'proj'),tick:(ms=1000)=>{clock+=ms;return clock}}
}
const govDir=root=>join(root,'governance')
const fileOf=(root,cwd,kind)=>join(govDir(root),kind==='roles'?rolesName(cwd):auditName(cwd))
const readJSON=path=>JSON.parse(fs.readFileSync(path,'utf8'))
const GENESIS='0'.repeat(64)
const HIGH_DENY='全局与用户轨的写入需要 owner 角色或显式授权。'
const sign=(key,entry)=>{
  const {proof,...body}=entry
  return createHmac('sha256',Buffer.from(key,'hex')).update('{'+Object.keys(body).sort().map(k=>JSON.stringify(k)+':'+JSON.stringify(body[k])).join(',')+'}').digest('hex')
}
const write=over=>({actor:'alice',action:'propose',track:'project',id:'r',rev:1,...over})

test('can：基础矩阵、高风险轨道与显式授权；纯函数不碰磁盘',t=>{
  const root=fixture(t)
  const LOW=['project','daily','session'],HIGH=['global','user'],MEMBER=['read','propose','edit','rollback','link']
  assert.deepEqual(HIGH_RISK,HIGH)
  assert.deepEqual(ACTIONS.filter(a=>!['grant','revoke','audit'].includes(a)),
    ['read','propose','edit','rollback','link','pin','approve','replace','verify','doubt','archive','restore','delete'])
  // owner 全部允许
  for(const a of ACTIONS)for(const tr of tracks)assert.equal(can('owner',a,tr),true,a+'/'+tr)
  // admin：低风险除删除外都允许；高风险只能读，写入要显式授权，授权后仍不能删除
  // 治理动作（grant/revoke/audit）不针对轨道，只能在无轨道调用里判定，这里排除。
  const MEMORY=ACTIONS.filter(a=>!['grant','revoke','audit'].includes(a))
  for(const a of MEMORY){
    for(const tr of LOW)assert.equal(can('admin',a,tr),a!=='delete',a+'/'+tr)
    for(const tr of HIGH){
      assert.equal(can('admin',a,tr),a==='read',a+'/'+tr)
      assert.equal(can('admin',a,tr,true),a!=='delete',a+'/'+tr+'（已授权）')
    }
  }
  // member：提议、修订、关联；裁决、核实、置顶、归档都不行
  for(const a of ACTIONS){
    for(const tr of LOW)assert.equal(can('member',a,tr),MEMBER.includes(a),a+'/'+tr)
    for(const tr of HIGH){
      assert.equal(can('member',a,tr),a==='read',a+'/'+tr)
      assert.equal(can('member',a,tr,true),MEMBER.includes(a),a+'/'+tr+'（已授权）')
    }
  }
  // guest：只读低风险；显式授权也不放行访客读高风险
  for(const a of ACTIONS){
    for(const tr of LOW)assert.equal(can('guest',a,tr),a==='read',a+'/'+tr)
    for(const tr of HIGH)assert.equal(can('guest',a,tr,a==='read'),false,a+'/'+tr)
  }
  // 治理动作不针对轨道
  assert.equal(can('owner','grant'),true)
  assert.equal(can('owner','revoke','*'),true)
  assert.equal(can('admin','audit'),true)
  assert.equal(can('admin','grant'),false)
  assert.equal(can('member','audit'),false)
  assert.equal(can('guest','audit'),false)
  // 不合法输入一律拒绝：角色、动作、轨道任一未知，或记忆动作缺轨道
  for(const bad of [
    ['root','read','project'],['owner','write','project'],['owner','read','root'],['owner','propose'],['owner','propose',''],
    ['owner','propose','*'],[undefined,'read','project'],[null,'read','project'],[{},'read','project'],
    ['owner',null,'project'],['owner','read',null],['owner','read',0],['owner','__proto__','project'],
    ['owner','constructor','project'],['owner','toString','project'],['__proto__','read','project'],
  ])assert.equal(can(...bad),false,JSON.stringify(bad))
  assert.equal(can('member','propose','global',1),false,'只有布尔真才算授权')
  assert.equal(can('member','propose','global','yes'),false)
  // 纯函数：什么都不写
  assert.deepEqual(fs.readdirSync(root),[])
})

test('roles 与 grant：空表、首次只能登记 owner、之后只有 owner 能授权',t=>{
  const {root,gov,cwd}=setup(t)
  assert.deepEqual(gov.roles(cwd),{owner:'',admins:[],members:[]})
  assert.throws(()=>gov.grant(cwd,{actor:'alice',role:'admin',by:'alice'}),/角色表为空：首次授权只能登记 owner。/)
  // 参数错误先于上下文错误：owner 本身不允许绑定轨道，所以这里报的是参数。
  assert.throws(()=>gov.grant(cwd,{actor:'alice',role:'owner',track:'global',by:'alice'}),/owner 角色不能限定轨道。/)
  const g=gov.grant(cwd,{actor:'alice',role:'owner',by:'alice',basis:'项目负责人'})
  assert.deepEqual(Object.keys(g).sort(),['actor','at','basis','by','expires','id','role','track'])
  assert.deepEqual({...g,id:'x'},{id:'x',actor:'alice',role:'owner',track:'',by:'alice',at:'2026-01-01T00:00:00.000Z',expires:'',basis:'项目负责人'})
  assert.match(g.id,/^[0-9a-f-]{36}$/)
  assert.deepEqual(gov.roles(cwd),{owner:'alice',admins:[],members:[]})
  const b=gov.grant(cwd,{actor:'bob',role:'admin',by:'alice'})
  const c=gov.grant(cwd,{actor:'carol',role:'member',by:'alice'})
  const d=gov.grant(cwd,{actor:'dave',role:'member',by:'alice'})
  assert.deepEqual(gov.roles(cwd),{owner:'alice',admins:['bob'],members:['carol','dave']})
  assert.deepEqual(gov.grants(cwd),[],'没有轨道授权')
  // 只有 owner 能授权
  for(const by of ['bob','carol','dave','eve'])assert.throws(()=>gov.grant(cwd,{actor:'eve',role:'member',by}),/只有 owner 可以授权。/)
  // 入参校验
  for(const [input,re] of [
    [{actor:'',role:'member',by:'alice'},/成员标识/],
    [{actor:' a ',role:'member',by:'alice'},/成员标识/],
    [{actor:'a\nb',role:'member',by:'alice'},/成员标识/],
    [{actor:'x'.repeat(65),role:'member',by:'alice'},/成员标识/],
    [{actor:'eve',role:'guest',by:'alice'},/只能授予 owner、admin 或 member 角色。/],
    [{actor:'eve',role:'root',by:'alice'},/只能授予 owner、admin 或 member 角色。/],
    [{actor:'eve',role:'admin',track:'project',by:'alice'},/显式授权只针对全局与用户轨。/],
    [{actor:'eve',role:'owner',track:'user',by:'alice'},/owner 角色不能限定轨道。/],
    [{actor:'eve',role:'member',by:''},/缺少授权人。/],
    [{actor:'eve',role:'member',by:undefined},/缺少授权人。/],
    [{actor:'eve',role:'member',by:'alice',basis:'x'.repeat(201)},/授权依据最长 200 字。/],
    [{actor:'eve',role:'member',by:'alice',expires:'2026-13-01'},/授权有效期需为 YYYY-MM-DD 日期。/],
    [{actor:'eve',role:'member',by:'alice',expires:'2026-1-1'},/授权有效期需为 YYYY-MM-DD 日期。/],
    [{actor:'eve',role:'owner',by:'alice',expires:'2026-12-31'},/owner 角色不能设有效期。/],
  ])assert.throws(()=>gov.grant(cwd,input),re)
  assert.throws(()=>gov.grant(cwd,null),/成员标识/)
  assert.throws(()=>gov.grant('relative',{actor:'eve',role:'member',by:'alice'}),/绝对路径/)
  // 失败的授权不进角色表也不进台账
  assert.deepEqual(gov.roles(cwd),{owner:'alice',admins:['bob'],members:['carol','dave']})
  // 台账：首次登记时还没有角色，记为访客；之后记 owner
  assert.deepEqual(gov.audit(cwd).map(e=>[e.seq,e.actor,e.role,e.action,e.track,e.target,e.rev,e.id]),
    [[4,'alice','owner','grant','','dave',0,d.id],[3,'alice','owner','grant','','carol',0,c.id],[2,'alice','owner','grant','','bob',0,b.id],[1,'alice','guest','grant','','alice',0,g.id]])
  assert.equal(gov.audit(cwd)[3].basis,'项目负责人')
  assert.deepEqual(fs.readdirSync(root),['governance'])
})

test('grant：显式授权只针对高风险轨道，可设有效期，过期即失效；同成员同轨道只留最新一条',t=>{
  const {gov,cwd,tick}=setup(t)
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.grant(cwd,{actor:'bob',role:'admin',by:'alice'})
  gov.grant(cwd,{actor:'carol',role:'member',by:'alice'})
  assert.throws(()=>gov.grant(cwd,{actor:'carol',role:'admin',track:'global',by:'alice',expires:'2025-12-31'}),/授权有效期不能早于今天。/)
  assert.throws(()=>gov.grant(cwd,{actor:'carol',role:'admin',track:'global',by:'alice',expires:'2026-02-30'}),/授权有效期需为 YYYY-MM-DD 日期。/)
  const g=gov.grant(cwd,{actor:'carol',role:'admin',track:'global',by:'alice',basis:'值班期间可写全局',expires:'2026-01-03'})
  assert.equal(g.track,'global')
  assert.equal(g.expires,'2026-01-03')
  // 轨道授权不进角色表
  assert.deepEqual(gov.roles(cwd),{owner:'alice',admins:['bob'],members:['carol']})
  assert.deepEqual(gov.grants(cwd),[g])
  // 到期当天仍有效，次日失效
  tick(2*86400000)
  assert.equal(gov.authorize(cwd,{actor:'carol',action:'approve',track:'global'}).ok,true)
  tick(86400000)
  assert.deepEqual(gov.authorize(cwd,{actor:'carol',action:'approve',track:'global'}),{ok:false,role:'member',via:'',grant:'',reason:HIGH_DENY})
  assert.deepEqual(gov.grants(cwd),[])
  // 同一成员同一轨道再次授权：覆盖旧记录，编号与时间都换新
  const again=gov.grant(cwd,{actor:'carol',role:'member',track:'global',by:'alice'})
  tick()
  const latest=gov.grant(cwd,{actor:'carol',role:'admin',track:'global',by:'alice',basis:'第二次'})
  assert.notEqual(latest.id,again.id)
  assert.equal(gov.grants(cwd).length,1)
  assert.deepEqual(gov.grants(cwd),[latest])
  // 另一条轨道互不影响；角色表里的角色也不受影响
  const user=gov.grant(cwd,{actor:'carol',role:'member',track:'user',by:'alice'})
  assert.deepEqual(gov.grants(cwd).map(x=>x.id),[latest.id,user.id])
  assert.deepEqual(gov.roles(cwd),{owner:'alice',admins:['bob'],members:['carol']})
  assert.equal(gov.grants(cwd).length,2)
  // 每次授权都留一条台账，带轨道、对象与依据
  assert.deepEqual(gov.audit(cwd,{limit:3}).map(e=>[e.action,e.actor,e.role,e.track,e.target,e.basis]),
    [['grant','alice','owner','user','carol',''],['grant','alice','owner','global','carol','第二次'],['grant','alice','owner','global','carol','']])
})

test('grant：owner 移交给别人后原 owner 降为 admin；自己再登记只是刷新',t=>{
  const {root,gov,cwd}=setup(t)
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.grant(cwd,{actor:'bob',role:'admin',by:'alice'})
  const moved=gov.grant(cwd,{actor:'bob',role:'owner',by:'alice',basis:'交接'})
  assert.deepEqual(gov.roles(cwd),{owner:'bob',admins:['alice'],members:[]})
  assert.throws(()=>gov.grant(cwd,{actor:'carol',role:'member',by:'alice'}),/只有 owner 可以授权。/)
  assert.deepEqual(gov.audit(cwd,{limit:2}).map(e=>[e.actor,e.role,e.action,e.target,e.basis]),
    [['alice','owner','grant','alice','owner 移交后保留为 admin。'],['alice','owner','grant','bob','交接']])
  const again=gov.grant(cwd,{actor:'bob',role:'owner',by:'bob'})
  assert.notEqual(again.id,moved.id)
  assert.deepEqual(gov.roles(cwd),{owner:'bob',admins:['alice'],members:[]})
  // 角色表里始终只有一个 owner
  assert.deepEqual(fs.readdirSync(govDir(root)).sort(),[auditName(cwd),'key',rolesName(cwd)].sort())
})

test('revoke：只有 owner 能撤销；owner 不可撤销；没有可撤销的授权时返回空列表',t=>{
  const {root,gov,cwd}=setup(t)
  assert.deepEqual(gov.revoke(cwd,{actor:'alice',by:'alice'}),{revoked:[]})
  assert.equal(fs.existsSync(govDir(root)),false,'没有角色表就不建目录')
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.grant(cwd,{actor:'bob',role:'admin',by:'alice'})
  gov.grant(cwd,{actor:'carol',role:'member',by:'alice'})
  const scoped=gov.grant(cwd,{actor:'carol',role:'admin',track:'user',by:'alice'})
  assert.throws(()=>gov.revoke(cwd,{actor:'carol',by:'bob'}),/只有 owner 可以撤销授权。/)
  assert.throws(()=>gov.revoke(cwd,{actor:'carol',by:'eve'}),/只有 owner 可以撤销授权。/)
  assert.throws(()=>gov.revoke(cwd,{actor:'alice',role:'owner',by:'alice'}),/owner 角色不能撤销，请先移交给其他成员。/)
  assert.throws(()=>gov.revoke(cwd,{actor:'alice',by:'alice'}),/owner 角色不能撤销，请先移交给其他成员。/)
  for(const [input,re] of [
    [{actor:'',by:'alice'},/成员标识/],
    [{actor:'carol',by:''},/缺少授权人。/],
    [{actor:'carol',role:'guest',by:'alice'},/只能撤销 owner、admin 或 member 角色。/],
    [{actor:'carol',track:'project',by:'alice'},/显式授权只针对全局与用户轨。/],
    [{actor:'carol',by:'alice',basis:'x'.repeat(201)},/撤销依据最长 200 字。/],
  ])assert.throws(()=>gov.revoke(cwd,input),re)
  // 撤销轨道授权：角色保留
  assert.deepEqual(gov.revoke(cwd,{actor:'carol',track:'user',by:'alice',basis:'值班结束'}),{revoked:[scoped]})
  assert.deepEqual(gov.roles(cwd),{owner:'alice',admins:['bob'],members:['carol']})
  assert.deepEqual(gov.grants(cwd),[])
  // 没有可撤销的：幂等，不写台账
  const size=gov.audit(cwd).length
  assert.deepEqual(gov.revoke(cwd,{actor:'carol',track:'user',by:'alice'}),{revoked:[]})
  assert.deepEqual(gov.revoke(cwd,{actor:'nobody',by:'alice'}),{revoked:[]})
  assert.deepEqual(gov.revoke(cwd,{actor:'carol',role:'admin',by:'alice'}),{revoked:[]})
  assert.equal(gov.audit(cwd).length,size)
  // 不带 role / track：角色与轨道授权一并撤销
  const global=gov.grant(cwd,{actor:'carol',role:'admin',track:'global',by:'alice'})
  const all=gov.revoke(cwd,{actor:'carol',by:'alice'})
  assert.deepEqual(all.revoked.map(g=>[g.role,g.track]),[['member',''],['admin','global']])
  assert.equal(all.revoked[1].id,global.id)
  assert.deepEqual(gov.roles(cwd),{owner:'alice',admins:['bob'],members:[]})
  assert.equal(gov.authorize(cwd,{actor:'carol',action:'propose',track:'project'}).role,'guest')
  // 台账留下撤销记录：谁撤了谁的哪条授权
  // 中间那条 grant global 也写台账，所以要看最近 4 条才能同时覆盖两次撤销与最初的轨道撤销。
  assert.deepEqual(gov.audit(cwd,{limit:4}).map(e=>[e.actor,e.role,e.action,e.track,e.target,e.basis]),
    [['alice','owner','revoke','global','carol',''],['alice','owner','revoke','','carol',''],['alice','owner','grant','global','carol',''],['alice','owner','revoke','user','carol','值班结束']])
})

test('authorize：角色、显式授权、撤销、访客与缺失输入',t=>{
  const {root,gov,cwd}=setup(t)
  // 未配置：访客只能读低风险
  assert.deepEqual(gov.authorize(cwd,{actor:'eve',action:'read',track:'project'}),{ok:true,role:'guest',via:'role',grant:'',reason:''})
  assert.deepEqual(gov.authorize(cwd,{actor:'eve',action:'propose',track:'project'}),{ok:false,role:'guest',via:'',grant:'',reason:'「访客」不能提议（项目轨）。'})
  assert.equal(gov.authorize(cwd,{actor:'eve',action:'read',track:'user'}).reason,'「访客」不能查阅（用户轨）。')
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.grant(cwd,{actor:'bob',role:'admin',by:'alice'})
  gov.grant(cwd,{actor:'carol',role:'member',by:'alice'})
  assert.deepEqual(gov.authorize(cwd,{actor:'alice',action:'approve',track:'global'}),{ok:true,role:'owner',via:'role',grant:'',reason:''})
  assert.deepEqual(gov.authorize(cwd,{actor:'bob',action:'approve',track:'user'}),{ok:false,role:'admin',via:'',grant:'',reason:HIGH_DENY})
  assert.deepEqual(gov.authorize(cwd,{actor:'bob',action:'approve',track:'project'}),{ok:true,role:'admin',via:'role',grant:'',reason:''})
  assert.equal(gov.authorize(cwd,{actor:'bob',action:'delete',track:'project'}).reason,'「admin」不能删除（项目轨）。')
  assert.equal(gov.authorize(cwd,{actor:'carol',action:'approve',track:'project'}).reason,'「member」不能批准（项目轨）。')
  // 显式授权：只对这条轨道生效，且不放大角色
  const g=gov.grant(cwd,{actor:'carol',role:'admin',track:'user',by:'alice'})
  assert.deepEqual(gov.authorize(cwd,{actor:'carol',action:'approve',track:'user'}),{ok:true,role:'admin',via:'grant',grant:g.id,reason:''})
  assert.equal(gov.authorize(cwd,{actor:'carol',action:'approve',track:'global'}).ok,false)
  assert.equal(gov.authorize(cwd,{actor:'carol',action:'delete',track:'user'}).reason,'「admin」不能删除（用户轨）。')
  // 授权的角色可以低于角色表：bob 在用户轨只按 member 算
  const bg=gov.grant(cwd,{actor:'bob',role:'member',track:'user',by:'alice'})
  assert.deepEqual(gov.authorize(cwd,{actor:'bob',action:'approve',track:'user'}),{ok:false,role:'member',via:'',grant:'',reason:'「member」不能批准（用户轨）。'})
  assert.deepEqual(gov.authorize(cwd,{actor:'bob',action:'propose',track:'user'}),{ok:true,role:'member',via:'grant',grant:bg.id,reason:''})
  // 撤销后立即失效
  gov.revoke(cwd,{actor:'carol',track:'user',by:'alice'})
  assert.equal(gov.authorize(cwd,{actor:'carol',action:'approve',track:'user'}).ok,false)
  // 身份、动作、轨道缺失或未知
  assert.deepEqual(gov.authorize(cwd,{action:'read',track:'project'}),{ok:false,role:'guest',via:'',grant:'',reason:'缺少操作者身份。'})
  assert.equal(gov.authorize(cwd,{actor:'eve',action:'purge',track:'project'}).reason,'未知的操作类型。')
  assert.equal(gov.authorize(cwd,{actor:'eve',action:'propose'}).reason,'需要写明记忆轨道。')
  assert.equal(gov.authorize(cwd,{actor:'eve',action:'propose',track:'all'}).reason,'需要写明记忆轨道。')
  assert.deepEqual(gov.authorize(cwd,{actor:'alice',action:'grant'}),{ok:true,role:'owner',via:'role',grant:'',reason:''})
  assert.equal(gov.authorize(cwd,{actor:'bob',action:'grant'}).reason,'「admin」不能授权。')
  assert.equal(gov.authorize(cwd,{actor:'alice',action:'audit'}).ok,true)
  assert.throws(()=>gov.authorize('relative',{actor:'alice',action:'read',track:'project'}),/绝对路径/)
  // 判定不写盘
  const dir=govDir(root)
  assert.deepEqual(fs.readdirSync(dir).sort(),[auditName(cwd),'key',rolesName(cwd)].sort())
})

test('record：台账盖章序号、时间、角色、授权、前序与证明，字段固定',t=>{
  const {gov,cwd,tick}=setup(t)
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.grant(cwd,{actor:'carol',role:'member',by:'alice'})
  const first=gov.audit(cwd)[0]
  const a=gov.record(cwd,{actor:'carol',action:'propose',track:'project',id:'row-1',rev:1,basis:'  用户明说  '})
  tick()
  const b=gov.record(cwd,{actor:'alice',action:'approve',track:'project',id:'row-1',rev:2})
  tick(60000)
  const c=gov.record(cwd,{actor:'alice',action:'verify',track:'project',id:'row-1',rev:2,basis:'用户在设置页核对'})
  assert.deepEqual(Object.keys(a),['seq','at','actor','role','action','track','id','rev','basis','target','auth','prev','proof'])
  assert.deepEqual({...a,prev:'p',proof:'q'},{seq:first.seq+1,at:'2026-01-01T00:00:00.000Z',actor:'carol',role:'member',action:'propose',track:'project',id:'row-1',rev:1,basis:'用户明说',target:'',auth:'',prev:'p',proof:'q'})
  assert.equal(a.prev,first.proof)
  assert.match(a.proof,/^[a-f0-9]{64}$/)
  assert.deepEqual({...b,proof:'q'},{seq:a.seq+1,at:'2026-01-01T00:00:01.000Z',actor:'alice',role:'owner',action:'approve',track:'project',id:'row-1',rev:2,basis:'',target:'',auth:'',prev:a.proof,proof:'q'})
  assert.equal(c.prev,b.proof)
  assert.equal(c.at,'2026-01-01T00:01:01.000Z','tick(60000) 后时间前进一分钟')
  // 裁决与核实也记在同一份台账里
  assert.deepEqual(gov.audit(cwd,{limit:3}).map(e=>[e.seq,e.action,e.id,e.rev]),[[c.seq,'verify','row-1',2],[b.seq,'approve','row-1',2],[a.seq,'propose','row-1',1]])
  // 返回的是副本，改它不影响库里
  a.proof='x';a.actor='mallory'
  assert.equal(gov.verifyProof(a),false)
  assert.equal(gov.audit(cwd,{limit:3})[2].actor,'carol')
})

test('record：高风险轨道的写入必须有 owner 角色或显式授权，并写明依据',t=>{
  const {gov,cwd}=setup(t)
  const size=()=>gov.audit(cwd).length
  // 未配置角色：谁都不能写高风险
  assert.throws(()=>gov.record(cwd,write({track:'global',basis:'x'})),new RegExp(HIGH_DENY))
  assert.equal(size(),0)
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.grant(cwd,{actor:'bob',role:'admin',by:'alice'})
  gov.grant(cwd,{actor:'carol',role:'member',by:'alice'})
  // owner 可以，但必须写依据
  assert.throws(()=>gov.record(cwd,write({track:'user'})),/全局与用户轨的写入需要写明依据。/)
  assert.throws(()=>gov.record(cwd,write({track:'user',basis:'   '})),/全局与用户轨的写入需要写明依据。/)
  const own=gov.record(cwd,write({track:'user',basis:'用户明说'}))
  assert.equal(own.auth,'owner')
  assert.equal(own.role,'owner')
  // admin 没有授权不行
  const before=size()
  assert.throws(()=>gov.record(cwd,write({actor:'bob',action:'approve',track:'user',rev:2,basis:'核对无误'})),new RegExp(HIGH_DENY))
  const g=gov.grant(cwd,{actor:'bob',role:'admin',track:'user',by:'alice'})
  const viaGrant=gov.record(cwd,write({actor:'bob',action:'approve',track:'user',rev:2,basis:'核对无误'}))
  assert.equal(viaGrant.auth,'grant:'+g.id)
  assert.equal(viaGrant.role,'admin')
  // 授权的角色不够：member 不能批准
  const cg=gov.grant(cwd,{actor:'carol',role:'member',track:'global',by:'alice'})
  assert.throws(()=>gov.record(cwd,write({actor:'carol',action:'approve',track:'global',rev:3,basis:'x'})),/「member」不能批准（全局轨）。/)
  assert.equal(gov.record(cwd,write({actor:'carol',track:'global',id:'r2',basis:'x'})).auth,'grant:'+cg.id)
  // 撤销后不能再写
  gov.revoke(cwd,{actor:'bob',track:'user',by:'alice'})
  assert.throws(()=>gov.record(cwd,write({actor:'bob',action:'archive',track:'user',rev:3,basis:'x'})),new RegExp(HIGH_DENY))
  // 低风险轨道不受这条规则限制；读高风险轨道不是写入
  assert.equal(gov.record(cwd,write({actor:'carol'})).auth,'')
  assert.equal(gov.record(cwd,write({actor:'carol',action:'read',track:'user',rev:2})).auth,'')
  // 被拒绝的写入一条都不进台账：之后新增的只有 2 次授权、4 次成功写入和 1 次撤销。
  assert.equal(size(),before+7)
  assert.ok(gov.audit(cwd).every(e=>e.action!=='archive'))
  assert.ok(gov.verifyChain(gov.audit(cwd)).ok)
})

test('record：入参校验，中文说明；时间、序号、证明由台账盖章',t=>{
  const {gov,cwd}=setup(t)
  for(const [input,re] of [
    [write({actor:''}),/审计条目缺少操作者。/],
    [write({actor:' a '}),/审计条目缺少操作者。/],
    [write({actor:'a\nb'}),/审计条目缺少操作者。/],
    [write({actor:undefined}),/审计条目缺少操作者。/],
    [write({action:'purge'}),/未知的操作类型。/],
    [write({action:undefined}),/未知的操作类型。/],
    [write({track:''}),/记忆操作需要写明轨道。/],
    [write({track:'all'}),/记忆操作需要写明轨道。/],
    [write({track:undefined}),/记忆操作需要写明轨道。/],
    [write({id:''}),/审计条目缺少记忆编号。/],
    [write({id:undefined}),/审计条目缺少记忆编号。/],
    [write({id:'x'.repeat(65)}),/审计条目缺少记忆编号。/],
    [write({rev:0}),/审计条目缺少版本号。/],
    [write({rev:1.5}),/审计条目缺少版本号。/],
    [write({rev:-1}),/审计条目缺少版本号。/],
    [write({rev:undefined}),/审计条目缺少版本号。/],
    [write({basis:'x'.repeat(201)}),/审计依据最长 200 字。/],
    [write({basis:5}),/审计依据最长 200 字。/],
    [null,/审计条目缺少操作者。/],
    ['x',/审计条目缺少操作者。/],
  ])assert.throws(()=>gov.record(cwd,input),re)
  assert.throws(()=>gov.record('relative',write()),/绝对路径/)
  assert.throws(()=>gov.record(undefined,write()),/绝对路径/)
  assert.throws(()=>gov.record(42,write()),/绝对路径/)
  assert.deepEqual(gov.audit(cwd),[],'校验失败不留记录')
  // 调用方带来的时间、序号、证明、前序一律不生效
  const e=gov.record(cwd,write({at:'2020-01-01T00:00:00.000Z',seq:99,proof:'x',prev:'y',target:'mallory',auth:'owner',role:'owner'}))
  assert.deepEqual({seq:e.seq,at:e.at,target:e.target,auth:e.auth,role:e.role,prev:e.prev},{seq:1,at:'2026-01-01T00:00:00.000Z',target:'',auth:'',role:'guest',prev:GENESIS})
  assert.notEqual(e.proof,'x')
  // 读取与治理动作：编号、版本、轨道可以缺省
  const r=gov.record(cwd,{actor:'alice',action:'read',track:'global'})
  assert.deepEqual({id:r.id,rev:r.rev,track:r.track,basis:r.basis},{id:'',rev:0,track:'global',basis:''})
  const x=gov.record(cwd,{actor:'alice',action:'audit'})
  assert.deepEqual({id:x.id,rev:x.rev,track:x.track,action:x.action},{id:'',rev:0,track:'',action:'audit'})
})

test('audit：最新在前、上限截断、返回副本；没有台账时不建任何文件',t=>{
  const {root,gov,cwd,tick}=setup(t)
  assert.deepEqual(gov.audit(cwd),[])
  assert.deepEqual(gov.exportAudit(cwd).length>0,true)
  assert.deepEqual(fs.readdirSync(root),[],'读路径不建目录')
  for(let i=1;i<=5;i++){gov.record(cwd,write({id:'r'+i}));tick()}
  assert.deepEqual(gov.audit(cwd).map(e=>e.id),['r5','r4','r3','r2','r1'])
  assert.deepEqual(gov.audit(cwd).map(e=>e.seq),[5,4,3,2,1])
  assert.deepEqual(gov.audit(cwd,{limit:2}).map(e=>e.id),['r5','r4'])
  assert.deepEqual(gov.audit(cwd,{limit:99}).map(e=>e.id),['r5','r4','r3','r2','r1'])
  assert.deepEqual(gov.audit(cwd,{}).length,5)
  assert.deepEqual(gov.audit(cwd,null).length,5)
  for(const limit of [0,-1,1.5,'2',null,100001])assert.throws(()=>gov.audit(cwd,{limit}),/返回条数需在 1 至 100000 之间。/)
  // 返回的是副本
  const all=gov.audit(cwd)
  all[0].actor='mallory';all[0].proof='x'
  assert.equal(gov.audit(cwd)[0].actor,'alice')
  assert.equal(gov.verifyProof(all[0]),false)
  // 读不加锁
  withLock(root,()=>{assert.equal(gov.audit(cwd).length,5)})
})

test('verifyProof：原样为真，改任何字段、换一把密钥、缺密钥都为假；畸形输入不抛错',t=>{
  const {root,gov,cwd}=setup(t)
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.grant(cwd,{actor:'bob',role:'admin',track:'global',by:'alice'})
  const e=gov.record(cwd,write({actor:'bob',action:'approve',track:'global',rev:2,basis:'核对无误'}))
  assert.equal(gov.verifyProof(e),true)
  assert.equal(gov.verifyProof(JSON.parse(JSON.stringify(e))),true)
  for(const k of ['seq','at','actor','role','action','track','id','rev','basis','target','auth','prev','proof']){
    const tampered={...e,[k]:['rev','seq'].includes(k)?e[k]+1:k==='proof'?'f'.repeat(64):e[k]+'x'}
    assert.equal(gov.verifyProof(tampered),false,k)
  }
  assert.equal(gov.verifyProof({...e,seq:1}),false)
  // 高风险写入必须带授权依据
  assert.equal(gov.verifyProof({...e,auth:''}),false)
  // 畸形输入
  for(const bad of [null,undefined,'x',42,[],{},{...e,extra:1},{...e,proof:'ZZ'},{...e,proof:undefined},{...e,id:null},{...e,actor:' a '},{...e,at:'2026-01-01'}])
    assert.equal(gov.verifyProof(bad),false)
  // 另一个根（另一把密钥）签的条目这里验不过，反之亦然
  const other=createGovernance(join(root,'other'),{now:()=>0})
  other.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  const oe=other.record(cwd,write({track:'global',basis:'x'}))
  assert.equal(other.verifyProof(oe),true)
  assert.equal(gov.verifyProof(oe),false)
  assert.equal(other.verifyProof(e),false)
  // 密钥不见了：验不过，台账读不出，也续写不了；不会另起一把新密钥
  const keyFile=join(govDir(root),'key')
  const key=fs.readFileSync(keyFile,'utf8')
  fs.rmSync(keyFile)
  assert.equal(gov.verifyProof(e),false)
  assert.throws(()=>gov.audit(cwd),/审计密钥缺失/)
  assert.throws(()=>gov.exportAudit(cwd),/审计密钥缺失/)
  assert.throws(()=>gov.record(cwd,write({id:'x'})),/审计密钥缺失/)
  assert.throws(()=>gov.grant(cwd,{actor:'carol',role:'member',by:'alice'}),/审计密钥缺失/)
  assert.equal(fs.existsSync(keyFile),false)
  assert.equal(gov.roles(cwd).owner,'alice','角色表不依赖密钥')
  // 密钥格式不对
  fs.writeFileSync(keyFile,'not-a-key')
  assert.equal(gov.verifyProof(e),false)
  assert.throws(()=>gov.audit(cwd),/审计密钥格式不正确/)
  // 换回原密钥，一切照旧
  fs.writeFileSync(keyFile,key)
  assert.equal(gov.verifyProof(e),true)
  assert.equal(gov.audit(cwd).length,3)
})

test('verifyChain：完整链通过；篡改、删条、缺口、重复都能定位',t=>{
  const {gov,cwd,tick}=setup(t)
  for(let i=1;i<=5;i++){gov.record(cwd,write({id:'r'+i}));tick()}
  const chain=gov.audit(cwd)
  assert.deepEqual(gov.verifyChain(chain),{ok:true,count:5,anchored:true,brokenAt:0,reason:''})
  assert.deepEqual(gov.verifyChain([...chain].reverse()),{ok:true,count:5,anchored:true,brokenAt:0,reason:''})
  assert.deepEqual(gov.verifyChain([]),{ok:true,count:0,anchored:false,brokenAt:0,reason:''})
  // 篡改一条
  const tampered=chain.map(e=>({...e}))
  tampered[2].basis='伪造'
  const r1=gov.verifyChain(tampered)
  assert.equal(r1.ok,false)
  assert.equal(r1.brokenAt,3)
  assert.match(r1.reason,/条目证明无效。/)
  // 删掉中间一条：缺口
  const gap=chain.filter(e=>e.seq!==3)
  const r2=gov.verifyChain(gap)
  assert.equal(r2.ok,false)
  assert.equal(r2.brokenAt,4)
  assert.match(r2.reason,/哈希链断裂/)
  // 删掉最旧一条：没有锚点时条目本身仍是真的，但起点核对不了
  const headless=chain.filter(e=>e.seq!==1)
  assert.deepEqual(gov.verifyChain(headless),{ok:true,count:4,anchored:false,brokenAt:0,reason:''})
  // 给出锚点后起点也被核对；锚点不符则失败
  const first=chain.find(e=>e.seq===1)
  assert.equal(gov.verifyChain(headless,{base:{seq:1,proof:first.proof}}).anchored,true)
  const r3=gov.verifyChain(headless,{base:{seq:1,proof:GENESIS}})
  assert.equal(r3.ok,false)
  assert.equal(r3.brokenAt,2)
  // 重复、垃圾、锚点格式错
  assert.equal(gov.verifyChain([...chain,chain[0]]).ok,false)
  assert.equal(gov.verifyChain([...chain,null]).ok,false)
  assert.equal(gov.verifyChain('x').ok,false)
  assert.equal(gov.verifyChain(chain,{base:{seq:0,proof:GENESIS}}).ok,false)
  assert.equal(gov.verifyChain(chain,{base:{seq:1,proof:'x'}}).ok,false)
  assert.equal(gov.verifyChain(chain,{base:null}).ok,true)
})

test('exportAudit：可导出 JSON，字段齐全，逐条可验，带前序锚点',t=>{
  const {root,gov,cwd,tick}=setup(t)
  assert.deepEqual(JSON.parse(gov.exportAudit(cwd)),{format:'zhiye-audit-v1',cwd,at:'2026-01-01T00:00:00.000Z',base:null,entries:[]})
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  tick()
  const e=gov.record(cwd,write({track:'global',basis:'用户明说'}))
  const bundle=JSON.parse(gov.exportAudit(cwd))
  assert.deepEqual(Object.keys(bundle),['format','cwd','at','base','entries'])
  assert.equal(bundle.format,'zhiye-audit-v1')
  assert.equal(bundle.cwd,cwd)
  assert.equal(bundle.base,null)
  assert.deepEqual(bundle.entries.map(x=>x.seq),[1,2])
  assert.deepEqual(bundle.entries[1],e)
  for(const k of ['actor','action','track','id','rev','at','basis'])assert.ok(Object.hasOwn(e,k),k)
  assert.ok(bundle.entries.every(x=>gov.verifyProof(x)))
  assert.deepEqual(gov.verifyChain(bundle.entries,{base:bundle.base}),{ok:true,count:2,anchored:true,brokenAt:0,reason:''})
  // 上限：只导出最近几条，锚点指向前一条
  const b2=JSON.parse(gov.exportAudit(cwd,{limit:1}))
  assert.deepEqual(b2.entries,[e])
  assert.deepEqual(b2.base,{seq:1,proof:bundle.entries[0].proof})
  assert.deepEqual(gov.verifyChain(b2.entries,{base:b2.base}),{ok:true,count:1,anchored:true,brokenAt:0,reason:''})
  // 导出的文本放进别的目录也能逐条核对（证明只依赖密钥）
  const copy=join(root,'copy')
  fs.mkdirSync(copy)
  fs.writeFileSync(join(copy,'audit.json'),gov.exportAudit(cwd))
  const moved=createGovernance(root,{now:()=>0})
  assert.ok(JSON.parse(fs.readFileSync(join(copy,'audit.json'),'utf8')).entries.every(x=>moved.verifyProof(x)))
  for(const limit of [0,-1,1.5,100001])assert.throws(()=>gov.exportAudit(cwd,{limit}),/导出条数需在 1 至 100000 之间。/)
  assert.throws(()=>gov.exportAudit('relative'),/绝对路径/)
})

test('落盘结构：角色表、台账与密钥；手工改动台账后读取与续写都被拒绝',t=>{
  const {root,gov,cwd}=setup(t)
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.record(cwd,write())
  const dir=govDir(root)
  assert.deepEqual(fs.readdirSync(dir).sort(),[auditName(cwd),'key',rolesName(cwd)].sort())
  assert.deepEqual(fs.readdirSync(root),['governance'],'不留锁目录与临时文件')
  assert.match(fs.readFileSync(join(dir,'key'),'utf8'),/^[a-f0-9]{64}\n$/)
  assert.equal(fs.statSync(join(dir,'key')).mode&0o077,0,'密钥不对同组与其他人开放')
  const roles=readJSON(fileOf(root,cwd,'roles'))
  assert.deepEqual(Object.keys(roles),['version','cwd','grants'])
  assert.equal(roles.cwd,cwd)
  assert.equal(roles.grants.length,1)
  const ledger=readJSON(fileOf(root,cwd,'audit'))
  assert.deepEqual(Object.keys(ledger),['version','cwd','base','entries'])
  assert.equal(ledger.base,null)
  assert.deepEqual(ledger.entries.map(e=>e.seq),[1,2])
  assert.equal(ledger.entries[0].prev,GENESIS)
  assert.equal(ledger.entries[1].prev,ledger.entries[0].proof)
  // 改一个字：读取、导出、续写、授权都拒绝，且不覆盖原文件
  const file=fileOf(root,cwd,'audit')
  const edited=readJSON(file)
  edited.entries[0].target='mallory'
  fs.writeFileSync(file,JSON.stringify(edited))
  const text=fs.readFileSync(file,'utf8')
  for(const op of [
    ()=>gov.audit(cwd),
    ()=>gov.exportAudit(cwd),
    ()=>gov.record(cwd,write({action:'pin',rev:2})),
    ()=>gov.grant(cwd,{actor:'bob',role:'admin',by:'alice'}),
  ])assert.throws(op,/审计台账校验失败，已停止处理。/)
  assert.equal(fs.readFileSync(file,'utf8'),text)
  assert.equal(gov.roles(cwd).owner,'alice','角色表不受影响')
  assert.equal(gov.verifyProof(ledger.entries[1]),true,'单条凭据仍然有效')
  // 拿得到密钥的人可以整条重签：这是本地密钥的已知边界
  const key=fs.readFileSync(join(dir,'key'),'utf8').trim()
  const forged=readJSON(file)
  // 重签第一条后，第二条的 prev 必须跟着改并一起重签，否则链本身是断的。
  forged.entries[0]={...forged.entries[0],target:'mallory',basis:'重写'}
  forged.entries[0].proof=sign(key,forged.entries[0])
  forged.entries[1]={...forged.entries[1],prev:forged.entries[0].proof}
  forged.entries[1].proof=sign(key,forged.entries[1])
  fs.writeFileSync(file,JSON.stringify(forged))
  assert.equal(gov.audit(cwd)[1].target,'mallory')
})

test('容量上限：超出后丢最旧并留下锚点，剩余的链仍可核对',t=>{
  const root=fixture(t),cwd=join(root,'proj')
  const gov=createGovernance(root,{now:()=>0,maxEntries:3})
  const all=[]
  for(let i=1;i<=5;i++)all.push(gov.record(cwd,write({id:'r'+i})))
  assert.deepEqual(gov.audit(cwd).map(e=>[e.seq,e.id]),[[5,'r5'],[4,'r4'],[3,'r3']])
  const db=readJSON(fileOf(root,cwd,'audit'))
  assert.deepEqual(db.base,{seq:2,proof:all[1].proof})
  assert.deepEqual(gov.verifyChain(gov.audit(cwd),{base:db.base}),{ok:true,count:3,anchored:true,brokenAt:0,reason:''})
  assert.deepEqual(gov.verifyChain(gov.audit(cwd)),{ok:true,count:3,anchored:false,brokenAt:0,reason:''})
  const bundle=JSON.parse(gov.exportAudit(cwd))
  assert.deepEqual(bundle.base,db.base)
  assert.deepEqual(bundle.entries.map(e=>e.seq),[3,4,5])
  // 导出最近一条：锚点跟着往前挪
  assert.deepEqual(JSON.parse(gov.exportAudit(cwd,{limit:1})).base,{seq:4,proof:all[3].proof})
  // 被裁掉的条目仍能单独验真
  assert.equal(gov.verifyProof(all[0]),true)
  for(const maxEntries of [0,-1,1.5,100001,'3'])assert.throws(()=>createGovernance(root,{maxEntries}),/台账容量需为 1 至 100000 的整数。/)
  assert.throws(()=>createGovernance(root,{now:1}),/时间参数无效。/)
  assert.throws(()=>createGovernance(''),/治理目录无效。/)
  assert.throws(()=>createGovernance(null),/治理目录无效。/)
})

test('项目隔离：角色表与台账按项目分开',t=>{
  const {root,gov,cwd}=setup(t)
  const other=join(root,'other')
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  gov.record(cwd,write({id:'a'}))
  assert.deepEqual(gov.roles(other),{owner:'',admins:[],members:[]})
  assert.deepEqual(gov.grants(other),[])
  assert.deepEqual(gov.audit(other),[])
  assert.equal(gov.authorize(other,{actor:'alice',action:'propose',track:'project'}).role,'guest')
  // 另一个项目自己登记 owner，互不影响
  gov.grant(other,{actor:'bob',role:'owner',by:'bob'})
  gov.record(other,write({actor:'bob',id:'b'}))
  assert.deepEqual(gov.roles(cwd),{owner:'alice',admins:[],members:[]})
  assert.deepEqual(gov.roles(other),{owner:'bob',admins:[],members:[]})
  assert.deepEqual(gov.audit(cwd).filter(e=>e.action==='propose').map(e=>e.id),['a'])
  assert.deepEqual(gov.audit(other).filter(e=>e.action==='propose').map(e=>e.id),['b'])
  assert.deepEqual(fs.readdirSync(govDir(root)).sort(),[auditName(cwd),auditName(other),'key',rolesName(cwd),rolesName(other)].sort())
  // 文件名就是 cwd 的哈希
  assert.match(auditName(cwd),/^[a-f0-9]{64}\.audit\.json$/)
  assert.match(rolesName(cwd),/^[a-f0-9]{64}\.roles\.json$/)
})

test('读路径不写盘；默认根目录跟随 DSH_HOME；时间参数由调用方给',t=>{
  const root=fixture(t),cwd=join(root,'proj')
  const gov=createGovernance(root)
  gov.roles(cwd);gov.grants(cwd)
  gov.authorize(cwd,{actor:'a',action:'read',track:'project'})
  gov.audit(cwd);gov.exportAudit(cwd)
  assert.equal(gov.verifyProof({}),false)
  assert.equal(gov.verifyChain([]).ok,true)
  assert.deepEqual(fs.readdirSync(root),[],'读路径不建目录')
  // 默认根目录取自 DSH_HOME（已指向临时目录）
  const def=createGovernance()
  const g=def.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  assert.equal(fs.existsSync(join(root,'home','zhiye','governance',rolesName(cwd))),true)
  assert.equal(fs.existsSync(govDir(root)),false)
  assert.equal(def.audit(cwd)[0].id,g.id)
  assert.equal(def.audit(cwd)[0].at,new Date(def.audit(cwd)[0].at).toISOString())
  // 时钟坏了要报出来，而不是写出坏时间
  const broken=createGovernance(join(root,'broken'),{now:()=>NaN})
  assert.throws(()=>broken.record(cwd,write()),/时间参数无效。/)
  assert.deepEqual(fs.readdirSync(join(root,'broken','governance')),[],'没有写出任何文件')
})

test('写入受 withLock 保护：持锁时拒绝且文件不变，锁释放后可写',t=>{
  const {root,gov,cwd}=setup(t)
  gov.grant(cwd,{actor:'alice',role:'owner',by:'alice'})
  const dir=govDir(root)
  const snapshot=()=>Object.fromEntries(fs.readdirSync(dir).sort().map(n=>[n,fs.readFileSync(join(dir,n),'utf8')]))
  const before=snapshot()
  withLock(root,()=>{
    for(const op of [
      ()=>gov.record(cwd,write()),
      ()=>gov.grant(cwd,{actor:'bob',role:'admin',by:'alice'}),
      ()=>gov.revoke(cwd,{actor:'alice',by:'alice'}),
    ])assert.throws(op,/记忆库正在写入，请稍后刷新。/)
    assert.deepEqual(snapshot(),before)
    // 读不加锁
    assert.equal(gov.audit(cwd).length,1)
    assert.equal(gov.roles(cwd).owner,'alice')
  })
  gov.record(cwd,write())
  assert.equal(gov.audit(cwd).length,2)
  assert.deepEqual(fs.readdirSync(root),['governance'])
  assert.deepEqual(fs.readdirSync(dir).sort(),[auditName(cwd),'key',rolesName(cwd)].sort())
})

test('畸形文件：抛 Notice，不覆盖原文件',t=>{
  const {root,gov,cwd}=setup(t)
  const dir=govDir(root),rfile=fileOf(root,cwd,'roles'),afile=fileOf(root,cwd,'audit')
  const ok=(over)=>({id:'g1',actor:'a',role:'owner',track:'',by:'a',at:'2026-01-01T00:00:00.000Z',expires:'',basis:'',...over})
  fs.mkdirSync(dir,{recursive:true})
  for(const [text,re] of [
    ['',/角色文件不符合知页格式，已停止处理。/],
    ['{',/角色文件不符合知页格式，已停止处理。/],
    ['[]',/角色文件不符合知页格式，已停止处理。/],
    [JSON.stringify({version:2,cwd,grants:[]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd:join(root,'elsewhere'),grants:[]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:{}}),/角色文件不符合知页格式/],
    // 单条 owner 是合法的；这里要造的是 id 重复。
    [JSON.stringify({version:1,cwd,grants:[ok({role:'admin'}),ok({id:'g2',role:'member',track:'global'}),ok({id:'g2',role:'member',actor:'c',track:'global'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'owner',track:'global'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({expires:'2026-12-31'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'admin'}),ok({id:'g2',role:'member'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'admin'}),ok({id:'g2',role:'admin',track:'global'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'admin'}),ok({id:'g2',role:'admin',actor:'b',track:'global'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'admin'}),ok({id:'g1',role:'member',actor:'b'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'admin',at:'昨天'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'admin',track:'project'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'admin',expires:'2026-02-30'})]}),/角色文件不符合知页格式/],
    [JSON.stringify({version:1,cwd,grants:[ok({role:'guest'})]}),/角色文件不符合知页格式/],
  ]){
    fs.writeFileSync(rfile,text)
    for(const op of [
      ()=>gov.roles(cwd),
      ()=>gov.grants(cwd),
      ()=>gov.authorize(cwd,{actor:'a',action:'read',track:'project'}),
      ()=>gov.grant(cwd,{actor:'x',role:'owner',by:'x'}),
      ()=>gov.revoke(cwd,{actor:'a',by:'a'}),
      ()=>gov.record(cwd,write()),
    ])assert.throws(op,re)
    assert.equal(fs.readFileSync(rfile,'utf8'),text,'原文件不被覆盖')
  }
  fs.rmSync(rfile)
  // 台账
  gov.record(cwd,write({id:'one'}))
  gov.record(cwd,write({id:'two'}))
  const good=readJSON(afile)
  const key=fs.readFileSync(join(dir,'key'),'utf8').trim()
  const second=good.entries[1]
  for(const [data,re] of [
    ['',/审计台账不符合知页格式，已停止处理。/],
    ['{',/审计台账不符合知页格式，已停止处理。/],
    [{...good,version:2},/审计台账不符合知页格式/],
    [{...good,cwd:join(root,'elsewhere')},/审计台账不符合知页格式/],
    [{...good,entries:{}},/审计台账不符合知页格式/],
    [{...good,base:undefined},/审计台账不符合知页格式/],
    [{...good,base:{seq:0,proof:GENESIS}},/审计台账不符合知页格式/],
    [{...good,entries:[{...second,extra:1}]},/审计台账不符合知页格式/],
    [{...good,entries:[{...second,proof:undefined}]},/审计台账不符合知页格式/],
    [{...good,entries:[{...second,at:'2026-01-01'}]},/审计台账不符合知页格式/],
    [{...good,entries:[{...second,auth:'grant:xyz'}]},/审计台账不符合知页格式/],
    [{...good,entries:[{...second,rev:-1}]},/审计台账不符合知页格式/],
    [{...good,entries:[second]},/审计台账校验失败，已停止处理。/],
    [{...good,entries:[{...second,seq:3}]},/审计台账校验失败/],
    [{...good,entries:[{...second,prev:GENESIS}]},/审计台账校验失败/],
    [{...good,entries:[good.entries[0],{...second,actor:'mallory'}]},/审计台账校验失败/],
    [{...good,entries:[good.entries[1],good.entries[0]]},/审计台账校验失败/],
  ]){
    const text=JSON.stringify(data)
    fs.writeFileSync(afile,text)
    for(const op of [
      ()=>gov.audit(cwd),
      ()=>gov.exportAudit(cwd),
      ()=>gov.record(cwd,write({id:'three'})),
      ()=>gov.grant(cwd,{actor:'x',role:'owner',by:'x'}),
    ])assert.throws(op,re)
    assert.equal(fs.readFileSync(afile,'utf8'),text,'原文件不被覆盖')
  }
  // 目录占着文件名
  fs.rmSync(afile)
  fs.mkdirSync(afile)
  assert.throws(()=>gov.audit(cwd),/审计台账不符合知页格式/)
  fs.rmdirSync(afile),'目录占着文件名：读完就要把空目录删掉，rmSync 对目录会抛 EISDIR'
  fs.writeFileSync(afile,JSON.stringify(good))
  assert.deepEqual(gov.audit(cwd).map(e=>e.id),['two','one'])
})

test('多进程并发写入：一条不丢、不重，哈希链完整',async t=>{
  const {root,gov,cwd}=setup(t)
  const script="import {createGovernance} from '"+new URL('./lib/governance.js',import.meta.url).href+"';"+
    "const g=createGovernance(process.argv[1]),tag=process.argv[3];"+
    "for(let i=0;i<4;i++){for(let n=0;n<3000;n++){try{g.record(process.argv[2],{actor:tag,action:'propose',track:'project',id:tag+'-'+i,rev:1});break}"+
    "catch(e){if(!/正在写入/.test(String(e?.message)))throw e;await new Promise(r=>setTimeout(r,5))}}}"
  const kids=['甲','乙','丙'].map(tag=>new Promise((done,fail)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',script,root,cwd,tag],{stdio:['ignore','pipe','pipe']})
    let err=''
    child.stderr.on('data',d=>{err+=d})
    const timer=setTimeout(()=>{child.kill();fail(new Error('子进程 '+tag+' 超时：'+err))},30000)
    child.on('error',e=>{clearTimeout(timer);fail(e)})
    child.on('close',code=>{clearTimeout(timer);code===0?done():fail(new Error('子进程 '+tag+' 退出码 '+code+'：'+err))})
    t.after(()=>child.kill())
  }))
  await Promise.all(kids)
  const all=gov.audit(cwd,{limit:100})
  assert.deepEqual(all.map(e=>e.id).sort(),['丙-0','丙-1','丙-2','丙-3','乙-0','乙-1','乙-2','乙-3','甲-0','甲-1','甲-2','甲-3'].sort())
  assert.deepEqual(all.map(e=>e.seq).sort((a,b)=>a-b),[1,2,3,4,5,6,7,8,9,10,11,12])
  assert.deepEqual(gov.verifyChain(all),{ok:true,count:12,anchored:true,brokenAt:0,reason:''})
  assert.deepEqual(fs.readdirSync(govDir(root)).sort(),[auditName(cwd),'key'])
})