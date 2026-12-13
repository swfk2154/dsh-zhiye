import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {spawn} from 'node:child_process'
import {createJournal,journalName} from './lib/journal.js'
import {Notice,withLock} from './lib/disk.js'

// 只在 os.tmpdir() 下建临时库；DSH_HOME 一并指向临时目录，
// 即使有代码走默认根目录也碰不到 ~/.dsh/zhiye。
const MAX_BYTES=8*1024*1024
function fixture(t){
  const root=fs.mkdtempSync(join(tmpdir(),'zhiye-journal-'))
  const prev=process.env.DSH_HOME
  process.env.DSH_HOME=join(root,'home')
  t.after(()=>{
    if(prev===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=prev
    assert.equal(dirname(root),resolve(tmpdir()))
    assert.match(basename(root),/^zhiye-journal-/)
    fs.rmSync(root,{recursive:true,force:true})
  })
  return root
}
const fileOf=(root,cwd)=>join(root,journalName(cwd))
const rawOf=(root,cwd)=>fs.readFileSync(fileOf(root,cwd),'utf8')
const dbOf=(root,cwd)=>JSON.parse(rawOf(root,cwd))
const loneSurrogate=s=>/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)
// 固定时间戳，避免测试依赖真实时钟与毫秒巧合。
function restamp(root,cwd,offsets){
  const file=fileOf(root,cwd),db=JSON.parse(fs.readFileSync(file,'utf8')),base=Date.parse('2026-01-01T00:00:00.000Z')
  for(const [id,[from,to]] of Object.entries(offsets)){
    const s=db.sessions[id]
    s.started=new Date(base+from).toISOString()
    s.updated=new Date(base+to).toISOString()
    s.turns.forEach((t,i)=>{t.t=new Date(base+from+i*1000).toISOString()})
  }
  fs.writeFileSync(file,JSON.stringify(db))
}

test('追加与截断：文件结构、角色与轮次校验、返回副本',t=>{
  const root=fixture(t),cwd=join(root,'proj'),j=createJournal(root),sid='s-1'
  const a=j.append(cwd,sid,{role:'user',text:'  你好，帮我查一下端口  ',turn:3})
  assert.deepEqual(Object.keys(a).sort(),['role','t','text','turn'])
  assert.equal(a.text,'你好，帮我查一下端口')
  const b=j.append(cwd,sid,{role:'assistant',text:'端口是 9000。'})
  assert.equal(b.turn,3,'省略轮次时沿用当前轮次')
  // 文件名与结构严格按契约
  assert.match(journalName(cwd),/^[a-f0-9]{64}\.journal\.json$/)
  const db=dbOf(root,cwd)
  assert.deepEqual(Object.keys(db).sort(),['cwd','sessions','version'])
  assert.equal(db.version,1)
  assert.equal(db.cwd,cwd)
  assert.deepEqual(Object.keys(db.sessions),[sid])
  const s=db.sessions[sid]
  assert.deepEqual(Object.keys(s).sort(),['id','started','summarizedAt','summary','turn','turns','updated'])
  assert.equal(s.id,sid)
  assert.equal(s.turn,3)
  assert.equal(s.turns.length,2)
  assert.deepEqual(Object.keys(s.turns[0]).sort(),['role','t','text','turn'])
  assert.deepEqual(s.turns[0],a)
  assert.equal(s.summary,'')
  assert.equal(s.summarizedAt,'')
  assert.equal(s.started,a.t)
  assert.equal(s.updated,b.t)
  assert.equal(fs.statSync(fileOf(root,cwd)).mode&0o600,0o600)
  // 4000 字以内原样保留，超过截断并加后缀
  const exact=j.append(cwd,sid,{role:'user',text:'甲'.repeat(4000),turn:4})
  assert.equal(exact.text,'甲'.repeat(4000))
  const long=j.append(cwd,sid,{role:'user',text:'乙'.repeat(5000),turn:5})
  assert.equal(long.text,'乙'.repeat(4000)+'…（已截断）')
  assert.equal(long.text.length,4006)
  // 切口不劈开代理对
  const emoji=j.append(cwd,sid,{role:'user',text:'丙'.repeat(3999)+'😀'+'丁'.repeat(50),turn:6})
  assert.equal(emoji.text,'丙'.repeat(3999)+'…（已截断）')
  assert.equal(loneSurrogate(emoji.text),false)
  // 会话轮次取最大值
  j.append(cwd,sid,{role:'assistant',text:'好的',turn:2})
  assert.equal(j.session(cwd,sid).turn,6)
  // 非法输入一律抛 Notice，且不产生文件
  for(const bad of [
    ()=>j.append(cwd,sid,{role:'system',text:'x',turn:1}),
    ()=>j.append(cwd,sid,{role:'user',text:'   ',turn:1}),
    ()=>j.append(cwd,sid,{role:'user',text:42,turn:1}),
    ()=>j.append(cwd,sid,{role:'user',text:'x',turn:-1}),
    ()=>j.append(cwd,sid,{role:'user',text:'x',turn:1.5}),
    ()=>j.append(cwd,sid,{role:'user',text:'x',turn:'1'}),
    ()=>j.append(cwd,sid,null),
    ()=>j.append(cwd,'',{role:'user',text:'x',turn:1}),
    ()=>j.append(cwd,'__proto__',{role:'user',text:'x',turn:1}),
    ()=>j.append(cwd,'constructor',{role:'user',text:'x',turn:1}),
    ()=>j.append(cwd,'x'.repeat(129),{role:'user',text:'x',turn:1}),
    ()=>j.append('relative/path',sid,{role:'user',text:'x',turn:1}),
    ()=>j.append('',sid,{role:'user',text:'x',turn:1}),
    ()=>j.append(undefined,sid,{role:'user',text:'x',turn:1}),
  ])assert.throws(bad,Notice)
  assert.equal(j.session(cwd,sid).turns.length,6)
  assert.deepEqual(Object.keys(dbOf(root,cwd).sessions),[sid])
  // 返回的是副本，改它不影响库
  const copy=j.session(cwd,sid)
  copy.turns[0].text='被改坏了'
  copy.turns.length=0
  copy.summary='伪造摘要'
  assert.equal(j.session(cwd,sid).turns[0].text,'你好，帮我查一下端口')
  assert.equal(j.session(cwd,sid).turns.length,6)
  assert.equal(j.session(cwd,sid).summary,'')
  assert.equal(j.session(cwd,'不存在的会话'),null)
  assert.deepEqual(fs.readdirSync(root),[journalName(cwd)],'不应留下锁目录或临时文件')
})

test('会话列表：按 updated 倒序、上限、字段与项目隔离',t=>{
  const root=fixture(t),cwd=join(root,'proj'),j=createJournal(root)
  assert.deepEqual(j.sessions(cwd),[])
  for(const id of ['s1','s2','s3'])j.append(cwd,id,{role:'user',text:'来自 '+id,turn:0})
  j.append(cwd,'s1',{role:'assistant',text:'回复 s1',turn:1})
  j.summarize(cwd,'s2','第二个会话的摘要')
  restamp(root,cwd,{s1:[0,30000],s2:[1000,10000],s3:[2000,20000]})
  const list=j.sessions(cwd)
  assert.deepEqual(list.map(x=>x.id),['s1','s3','s2'])
  assert.deepEqual(Object.keys(list[0]).sort(),['hasSummary','id','started','turnCount','updated'])
  assert.deepEqual(list[0],{id:'s1',started:'2026-01-01T00:00:00.000Z',updated:'2026-01-01T00:00:30.000Z',turnCount:2,hasSummary:false})
  assert.equal(list[2].hasSummary,true)
  assert.deepEqual(j.sessions(cwd,{limit:2}).map(x=>x.id),['s1','s3'])
  for(const bad of [0,-1,1.5,'2',null,NaN,501])assert.throws(()=>j.sessions(cwd,{limit:bad}),Notice)
  assert.deepEqual(j.sessions(cwd,null).map(x=>x.id),['s1','s3','s2'])
  // 另一个项目互不影响
  const other=join(root,'other')
  j.append(other,'s1',{role:'user',text:'另一个项目',turn:0})
  assert.deepEqual(j.sessions(other).map(x=>x.id),['s1'])
  assert.deepEqual(j.sessions(cwd).map(x=>x.id),['s1','s3','s2'])
})

test('搜索：中文相邻字、英文整词、命中才返回',t=>{
  const root=fixture(t),cwd=join(root,'proj'),j=createJournal(root)
  j.append(cwd,'a',{role:'user',text:'把项目数据库迁移到 PostgreSQL 16，备份用 rsync。',turn:0})
  j.append(cwd,'a',{role:'assistant',text:'好的，我先看看 postgresql.conf。',turn:0})
  j.append(cwd,'b',{role:'user',text:'今天天气不错，出去散步。',turn:0})
  j.append(cwd,'b',{role:'assistant',text:'数量很多，据说库存也够。',turn:0})
  j.append(cwd,'c',{role:'user',text:'数据同步完成，迁移脚本已就绪。',turn:0})
  const ids=hits=>hits.map(h=>h.sessionId+':'+h.role).sort()
  // 整句命中排在只靠相邻字命中的前面
  const hit=j.search(cwd,'数据库')
  assert.deepEqual(ids(hit),['a:user','c:user'])
  assert.equal(hit[0].sessionId,'a')
  assert.deepEqual(Object.keys(hit[0]).sort(),['role','sessionId','t','text','turn'])
  assert.equal(hit[0].text,'把项目数据库迁移到 PostgreSQL 16，备份用 rsync。')
  assert.equal(hit[0].turn,0)
  assert.equal(hit[0].t,dbOf(root,cwd).sessions.a.turns[0].t)
  // 相邻字：「数据」「迁移」两处命中算命中；「数」「据」不相邻不算
  assert.deepEqual(ids(j.search(cwd,'数据')),['a:user','c:user'])
  assert.deepEqual(ids(j.search(cwd,'数据库迁移')),['a:user','c:user'])
  assert.deepEqual(ids(j.search(cwd,'库存')),['b:assistant'])
  assert.deepEqual(ids(j.search(cwd,'天气')),['b:user'])
  // 英文按整词：postgresql 命中，post 不命中
  assert.deepEqual(ids(j.search(cwd,'postgresql')),['a:assistant','a:user'])
  assert.deepEqual(j.search(cwd,'post'),[])
  assert.deepEqual(ids(j.search(cwd,'rsync')),['a:user'])
  // 没命中就什么都不返回
  assert.deepEqual(j.search(cwd,'量子力学'),[])
  for(const q of ['', '   ', undefined, null, 42])assert.deepEqual(j.search(cwd,q),[])
  assert.deepEqual(j.search(cwd,'数据',{limit:1}),[j.search(cwd,'数据')[0]])
  assert.throws(()=>j.search(cwd,'字'.repeat(121)),Notice)
  for(const bad of [0,-1,1.5,'2',null,NaN,501])assert.throws(()=>j.search(cwd,'数据',{limit:bad}),Notice)
  // 结果是副本
  const first=j.search(cwd,'数据库')[0]
  first.text='被改坏了'
  assert.equal(j.search(cwd,'数据库')[0].text,'把项目数据库迁移到 PostgreSQL 16，备份用 rsync。')
  assert.deepEqual(j.search(join(root,'别处'),'数据'),[])
})

test('摘要写入与自动摘要：外部摘要可覆盖，自动摘要不覆盖且不超 600 字',t=>{
  const root=fixture(t),cwd=join(root,'proj'),j=createJournal(root)
  j.append(cwd,'s',{role:'user',text:'第一条：项目用 PostgreSQL。',turn:0})
  j.append(cwd,'s',{role:'assistant',text:'助手回复不应进入抽取式摘要。',turn:0})
  j.append(cwd,'s',{role:'user',text:'第二条：'+'长'.repeat(50),turn:1})
  j.append(cwd,'s',{role:'user',text:'第三条：'+'中'.repeat(30),turn:2})
  j.append(cwd,'s',{role:'user',text:'最后一条：收工。',turn:3})
  // 外部（AI）摘要：去首尾空白、≤1200 字、可覆盖
  const stored=j.summarize(cwd,'s','  外部给的摘要。  ')
  assert.equal(stored,'外部给的摘要。')
  const s=j.session(cwd,'s')
  assert.equal(s.summary,'外部给的摘要。')
  assert.equal(Number.isFinite(Date.parse(s.summarizedAt)),true)
  assert.equal(s.updated,s.turns.at(-1).t,'写摘要不改动会话的 updated')
  assert.equal(j.summarize(cwd,'s','字'.repeat(1200)).length,1200)
  j.summarize(cwd,'s','新的摘要')
  assert.equal(j.session(cwd,'s').summary,'新的摘要')
  for(const bad of ['','   ','字'.repeat(1201),42,null,undefined,{}])assert.throws(()=>j.summarize(cwd,'s',bad),Notice)
  assert.throws(()=>j.summarize(cwd,'没有这个会话','x'),Notice)
  assert.throws(()=>j.summarize(join(root,'从未写过'),'s','x'),Notice)
  // 已有摘要时自动摘要不覆盖，文件逐字节不变
  const before=rawOf(root,cwd)
  assert.equal(j.autosummarize(cwd,'s'),'新的摘要')
  assert.equal(rawOf(root,cwd),before)
  // 首条 + 最长的两条 + 末条用户消息，去重
  j.append(cwd,'auto',{role:'user',text:'首条：我们要做日志模块。',turn:0})
  j.append(cwd,'auto',{role:'assistant',text:'明白。',turn:0})
  j.append(cwd,'auto',{role:'user',text:'最长一：'+'甲'.repeat(40),turn:1})
  j.append(cwd,'auto',{role:'user',text:'最长二：'+'乙'.repeat(30),turn:2})
  j.append(cwd,'auto',{role:'user',text:'中间：略过。',turn:3})
  j.append(cwd,'auto',{role:'user',text:'末条：今天到这里。',turn:4})
  const auto=j.autosummarize(cwd,'auto')
  assert.deepEqual(auto.split('；'),['首条：我们要做日志模块。','最长一：'+'甲'.repeat(40),'最长二：'+'乙'.repeat(30),'末条：今天到这里。'])
  assert.equal(auto.includes('中间'),false)
  assert.equal(auto.includes('助手'),false)
  assert.ok(auto.length<=600)
  assert.equal(j.session(cwd,'auto').summary,auto)
  assert.equal(Number.isFinite(Date.parse(j.session(cwd,'auto').summarizedAt)),true)
  const raw1=rawOf(root,cwd)
  assert.equal(j.autosummarize(cwd,'auto'),auto)
  assert.equal(rawOf(root,cwd),raw1,'已有摘要则不覆盖')
  // 重复文本去重
  j.append(cwd,'dup',{role:'user',text:'重复的话',turn:0})
  j.append(cwd,'dup',{role:'user',text:'重复的话',turn:1})
  j.append(cwd,'dup',{role:'user',text:'别的话',turn:2})
  assert.equal(j.autosummarize(cwd,'dup'),'重复的话；别的话')
  // 只有一条用户消息时不重复拼
  j.append(cwd,'one',{role:'user',text:'唯一的一条用户消息。',turn:0})
  assert.equal(j.autosummarize(cwd,'one'),'唯一的一条用户消息。')
  // 多行压成一行
  j.append(cwd,'ws',{role:'user',text:'多行\n消息\t带空白',turn:0})
  assert.equal(j.autosummarize(cwd,'ws'),'多行 消息 带空白')
  // 四条长短不一：短的完整保留，长的按预算截断，总长恰为 600，且不留孤立代理
  j.append(cwd,'long',{role:'user',text:'甲',turn:0})
  j.append(cwd,'long',{role:'user',text:'乙'.repeat(3000),turn:1})
  j.append(cwd,'long',{role:'user',text:'丙'.repeat(2500),turn:2})
  j.append(cwd,'long',{role:'user',text:'丁'.repeat(20),turn:3})
  const long=j.autosummarize(cwd,'long')
  assert.equal(long.length,600)
  const pieces=long.split('；')
  assert.equal(pieces.length,4)
  assert.deepEqual([pieces[0],pieces[3]],['甲','丁'.repeat(20)])
  assert.deepEqual([pieces[1],pieces[2]],['乙'.repeat(287)+'…','丙'.repeat(287)+'…'])
  assert.equal(loneSurrogate(long),false)
  assert.equal(j.session(cwd,'long').summary.length,600)
  // 等长时「最长的两条」取最早的两条，其中一条与首条重复被去重
  for(const ch of ['甲','乙','丙','丁'])j.append(cwd,'tie',{role:'user',text:ch.repeat(2000),turn:0})
  const tie=j.autosummarize(cwd,'tie')
  assert.equal(tie.split('；').length,3)
  assert.equal(tie.length,600)
  assert.equal(tie.includes('丙'),false)
  assert.equal(tie.split('；').every(p=>p.endsWith('…')),true)
  // 没有用户消息就不写摘要
  j.append(cwd,'bot',{role:'assistant',text:'只有助手消息',turn:0})
  assert.equal(j.autosummarize(cwd,'bot'),'')
  assert.equal(j.session(cwd,'bot').summary,'')
  assert.equal(j.session(cwd,'bot').summarizedAt,'')
  assert.throws(()=>j.autosummarize(cwd,'没有这个会话'),Notice)
  assert.throws(()=>j.autosummarize(join(root,'从未写过'),'s'),Notice)
  assert.equal(fs.existsSync(fileOf(join(root,'从未写过'),cwd)),false)
})

test('prune：只删最旧的会话与消息，并守住默认上限',t=>{
  const root=fixture(t),cwd=join(root,'proj'),j=createJournal(root)
  assert.deepEqual(j.prune(cwd),{removedSessions:0,removedTurns:0})
  assert.equal(fs.existsSync(fileOf(root,cwd)),false,'空项目不产生文件')
  for(const id of ['old','mid','new'])for(let i=0;i<10;i++)j.append(cwd,id,{role:i%2?'assistant':'user',text:id+' 第 '+i+' 条',turn:i})
  restamp(root,cwd,{old:[0,1000],mid:[5000,6000],new:[9000,10000]})
  const before=j.stats(cwd)
  assert.equal(before.sessions,3)
  assert.equal(before.turns,30)
  assert.equal(before.oldest,'2026-01-01T00:00:00.000Z')
  assert.equal(before.newest,'2026-01-01T00:00:18.000Z')
  // 每会话留 4 条（共丢 18 条），再丢最旧的会话（它剩下的 4 条一并计入）
  assert.deepEqual(j.prune(cwd,{maxSessions:2,maxTurns:4}),{removedSessions:1,removedTurns:22})
  const db=dbOf(root,cwd)
  assert.deepEqual(Object.keys(db.sessions).sort(),['mid','new'])
  for(const id of ['mid','new'])assert.deepEqual(db.sessions[id].turns.map(t=>t.text),[6,7,8,9].map(i=>id+' 第 '+i+' 条'))
  assert.equal(db.sessions.mid.turn,9)
  assert.equal(db.sessions.mid.updated,'2026-01-01T00:00:06.000Z')
  const after=j.stats(cwd)
  assert.equal(after.sessions,2)
  assert.equal(after.turns,8)
  assert.equal(before.turns-after.turns,22)
  assert.equal(after.oldest,'2026-01-01T00:00:11.000Z')
  assert.equal(after.newest,'2026-01-01T00:00:18.000Z')
  assert.deepEqual(j.prune(cwd,{maxSessions:2,maxTurns:4}),{removedSessions:0,removedTurns:0},'已在上限内则不再删除')
  // 默认上限：30 个会话
  const many=join(root,'many'),ids=Array.from({length:31},(_,i)=>'s'+String(i).padStart(2,'0'))
  const offsets={}
  for(const id of ids){j.append(many,id,{role:'user',text:'会话 '+id,turn:0});offsets[id]=[Number(id.slice(1))*1000,Number(id.slice(1))*1000]}
  restamp(root,many,offsets)
  assert.deepEqual(j.prune(many),{removedSessions:1,removedTurns:1})
  assert.deepEqual(j.sessions(many,{limit:50}).map(x=>x.id).sort(),ids.slice(1))
  // 默认上限：每会话 400 条
  const long=join(root,'long')
  for(let i=0;i<405;i++)j.append(long,'s',{role:'user',text:'第 '+i+' 条',turn:i})
  restamp(root,long,{s:[0,405000]})
  assert.deepEqual(j.prune(long),{removedSessions:0,removedTurns:5})
  const kept=j.session(long,'s')
  assert.equal(kept.turns.length,400)
  assert.equal(kept.turns[0].text,'第 5 条')
  assert.equal(kept.turns.at(-1).text,'第 404 条')
  // 参数校验
  for(const bad of [0,-1,1.5,'2',null,NaN,1001])assert.throws(()=>j.prune(cwd,{maxSessions:bad}),Notice)
  for(const bad of [0,-1,2.5,'4',null,NaN,200001])assert.throws(()=>j.prune(cwd,{maxTurns:bad}),Notice)
  assert.equal(j.stats(cwd).turns,8,'prune 不碰别的项目')
})

test('容量上限：超过 8 MB 时只丢最旧的消息，摘要与最新消息保留',t=>{
  const root=fixture(t),cwd=join(root,'proj'),j=createJournal(root),file=fileOf(root,cwd)
  const N=2300,base=Date.parse('2026-01-01T00:00:00.000Z'),turns=[]
  for(let i=0;i<N;i++)turns.push({t:new Date(base+i*1000).toISOString(),role:i%2?'assistant':'user',text:String(i).padStart(4,'0')+'a'.repeat(3996),turn:i})
  const db={version:1,cwd,sessions:{big:{id:'big',started:turns[0].t,updated:turns.at(-1).t,turn:N-1,turns,summary:'会话摘要要保留。',summarizedAt:'2026-01-01T00:00:00.000Z'}}}
  fs.writeFileSync(file,JSON.stringify(db))
  assert.ok(fs.statSync(file).size>MAX_BYTES)
  assert.ok(j.stats(cwd).bytes>MAX_BYTES)
  // 追加触发硬上限
  const entry=j.append(cwd,'big',{role:'user',text:'追加后仍应在',turn:N})
  const size=fs.statSync(file).size
  assert.ok(size<=MAX_BYTES,'追加后应压回上限以内')
  const s=j.session(cwd,'big')
  assert.equal(s.summary,'会话摘要要保留。')
  assert.equal(s.turns.at(-1).text,'追加后仍应在')
  assert.equal(s.turns.at(-1).turn,N)
  const kept=s.turns.slice(0,-1).map(t=>Number(t.text.slice(0,4)))
  assert.equal(kept.at(-1),N-1,'最新的一条原始消息必须保留')
  assert.ok(kept.every((v,i)=>i===0||v===kept[i-1]+1),'保留的必须是最新的连续一段')
  assert.ok(kept.length<N-100)
  assert.equal(j.stats(cwd).bytes,size)
  assert.equal(j.stats(cwd).turns,kept.length+1)
  // 压回上限后仍可读写、可检索
  j.append(cwd,'big',{role:'assistant',text:'再追加一条',turn:N})
  assert.equal(j.session(cwd,'big').turns.at(-1).text,'再追加一条')
  assert.deepEqual(j.search(cwd,'追加后仍应在').map(h=>h.text),['追加后仍应在'])
  // prune 显式放宽上限时，硬上限仍然生效
  fs.writeFileSync(file,JSON.stringify(db))
  const out=j.prune(cwd,{maxSessions:1000,maxTurns:200000})
  assert.equal(out.removedSessions,0)
  assert.ok(out.removedTurns>0)
  assert.ok(fs.statSync(file).size<=MAX_BYTES)
  assert.equal(dbOf(root,cwd).sessions.big.summary,'会话摘要要保留。')
  // 写摘要同样受硬上限约束
  fs.writeFileSync(file,JSON.stringify(db))
  assert.equal(j.summarize(cwd,'big','外部摘要'),'外部摘要')
  assert.ok(fs.statSync(file).size<=MAX_BYTES)
  assert.equal(j.session(cwd,'big').turns.at(-1).text,String(N-1).padStart(4,'0')+'a'.repeat(3996))
  assert.deepEqual(fs.readdirSync(root),[journalName(cwd)])
})

test('损坏文件拒绝读写，且不改动原文件',t=>{
  const root=fixture(t),cwd=join(root,'proj'),j=createJournal(root),file=fileOf(root,cwd)
  const turn={t:'2026-01-01T00:00:00.000Z',role:'user',text:'原始内容',turn:0}
  const s={id:'s',started:turn.t,updated:'2026-01-01T00:00:01.000Z',turn:0,turns:[turn],summary:'',summarizedAt:''}
  const valid={version:1,cwd,sessions:{s}}
  const broken=[
    '',
    '{不是 JSON',
    'null',
    '[]',
    '42',
    '"字符串"',
    '\uFEFF'+JSON.stringify(valid),
    JSON.stringify({...valid,version:2}),
    JSON.stringify({...valid,version:'1'}),
    JSON.stringify({...valid,cwd:'/别处'}),
    JSON.stringify({version:1,cwd}),
    JSON.stringify({...valid,sessions:[]}),
    JSON.stringify({...valid,sessions:null}),
    JSON.stringify({...valid,sessions:'x'}),
    '{"version":1,"cwd":'+JSON.stringify(cwd)+',"sessions":{"__proto__":'+JSON.stringify(s)+'}}',
    JSON.stringify({...valid,sessions:{s:{...s,id:'别的'}}}),
    JSON.stringify({...valid,sessions:{s:null}}),
    JSON.stringify({...valid,sessions:{s:[s]}}),
    JSON.stringify({...valid,sessions:{s:{...s,started:'昨天'}}}),
    JSON.stringify({...valid,sessions:{s:{...s,updated:123}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turn:-1}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turn:1.5}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turn:'0'}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:{}}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[null]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[{...turn,role:'system'}]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[{...turn,text:''}]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[{...turn,text:'   '}]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[{...turn,text:5}]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[{...turn,text:'字'.repeat(4007)}]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[{...turn,t:'不是时间'}]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[{...turn,turn:-2}]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,turns:[{...turn,turn:0.5}]}}}),
    JSON.stringify({...valid,sessions:{s:{...s,summary:'有摘要但没有时间'}}}),
    JSON.stringify({...valid,sessions:{s:{...s,summary:'字'.repeat(1201),summarizedAt:turn.t}}}),
    JSON.stringify({...valid,sessions:{s:{...s,summarizedAt:turn.t}}}),
    JSON.stringify({...valid,sessions:{s:{...s,summary:1,summarizedAt:turn.t}}}),
  ]
  const ops={
    append:()=>j.append(cwd,'s',{role:'user',text:'新内容',turn:1}),
    session:()=>j.session(cwd,'s'),
    sessions:()=>j.sessions(cwd),
    search:()=>j.search(cwd,'原始'),
    summarize:()=>j.summarize(cwd,'s','新摘要'),
    autosummarize:()=>j.autosummarize(cwd,'s'),
    prune:()=>j.prune(cwd),
    stats:()=>j.stats(cwd),
    clear:()=>j.clear(cwd),
  }
  for(const content of broken){
    fs.writeFileSync(file,content)
    for(const [name,op] of Object.entries(ops)){
      assert.throws(op,Notice,name+' 应当拒绝：'+content.slice(0,48))
      assert.equal(rawOf(root,cwd),content,name+' 不应改动文件')
    }
    assert.deepEqual(fs.readdirSync(root),[journalName(cwd)],'不应留下锁目录或临时文件')
  }
  // 路径上是目录
  fs.rmSync(file)
  fs.mkdirSync(file)
  for(const [name,op] of Object.entries(ops))assert.throws(op,Notice,name+' 应当拒绝目录')
  assert.equal(fs.statSync(file).isDirectory(),true)
  fs.rmdirSync(file)
  // 体积保险丝：超过 64 MB 的文件不读进内存
  fs.writeFileSync(file,'')
  fs.truncateSync(file,64*1024*1024+1)
  for(const [name,op] of Object.entries(ops))assert.throws(op,Notice,name+' 应当拒绝超大文件')
  assert.equal(fs.statSync(file).size,64*1024*1024+1)
  // 换回合法文件后立即恢复可用
  fs.writeFileSync(file,JSON.stringify(valid))
  assert.equal(j.session(cwd,'s').turns[0].text,'原始内容')
  j.append(cwd,'s',{role:'assistant',text:'恢复后可用',turn:0})
  assert.equal(j.stats(cwd).turns,2)
  assert.deepEqual(fs.readdirSync(root),[journalName(cwd)])
})

test('stats 与 clear：统计范围与体积，只删本项目的日志',t=>{
  const root=fixture(t),a=join(root,'a'),b=join(root,'b'),j=createJournal(root)
  assert.deepEqual(j.stats(a),{sessions:0,turns:0,bytes:0,oldest:'',newest:''})
  j.append(a,'s1',{role:'user',text:'甲项目第一条',turn:0})
  j.append(a,'s1',{role:'assistant',text:'回复',turn:0})
  j.append(a,'s2',{role:'user',text:'甲项目第二条会话',turn:0})
  restamp(root,a,{s1:[0,2000],s2:[60000,60000]})
  const st=j.stats(a)
  assert.deepEqual(Object.keys(st).sort(),['bytes','newest','oldest','sessions','turns'])
  assert.equal(st.sessions,2)
  assert.equal(st.turns,3)
  assert.equal(st.bytes,fs.statSync(fileOf(root,a)).size)
  assert.equal(st.oldest,'2026-01-01T00:00:00.000Z')
  assert.equal(st.newest,'2026-01-01T00:01:00.000Z')
  j.append(b,'s',{role:'user',text:'乙项目',turn:0})
  assert.deepEqual(j.clear(a),{removedSessions:2,removedTurns:3})
  assert.equal(fs.existsSync(fileOf(root,a)),false)
  assert.equal(j.session(a,'s1'),null)
  assert.deepEqual(j.sessions(a),[])
  assert.deepEqual(j.stats(a),{sessions:0,turns:0,bytes:0,oldest:'',newest:''})
  assert.deepEqual(j.clear(a),{removedSessions:0,removedTurns:0})
  assert.equal(j.session(b,'s').turns[0].text,'乙项目')
  assert.deepEqual(fs.readdirSync(root).sort(),[journalName(b)])
})

test('默认根目录跟随 DSH_HOME，写入受 withLock 保护，多进程并发不丢消息',async t=>{
  const root=fixture(t),cwd=join(root,'proj'),home=join(root,'home','zhiye'),file=join(home,journalName(cwd))
  const j=createJournal()
  j.append(cwd,'s',{role:'user',text:'默认根目录',turn:0})
  assert.equal(fs.existsSync(file),true)
  assert.deepEqual(fs.readdirSync(home),[journalName(cwd)])
  // 持锁时写入全部被拒绝且文件不变；读不加锁，照常可用
  const before=fs.readFileSync(file,'utf8')
  withLock(home,()=>{
    for(const op of [
      ()=>j.append(cwd,'s',{role:'user',text:'并发写入',turn:1}),
      ()=>j.summarize(cwd,'s','并发摘要'),
      ()=>j.autosummarize(cwd,'s'),
      ()=>j.prune(cwd),
      ()=>j.clear(cwd),
    ])assert.throws(op,Notice)
    assert.equal(fs.readFileSync(file,'utf8'),before)
    assert.equal(j.session(cwd,'s').turns.length,1)
    assert.equal(j.stats(cwd).turns,1)
  })
  j.append(cwd,'s',{role:'assistant',text:'锁释放后可写',turn:0})
  // 三个进程各追加 4 条：锁忙时重试，最终一条都不能丢、不能重
  const script="import {createJournal} from '"+new URL('./lib/journal.js',import.meta.url).href+"';"+
    "const j=createJournal(process.argv[1]),tag=process.argv[3];"+
    "for(let i=0;i<4;i++){for(let n=0;n<3000;n++){try{j.append(process.argv[2],'s',{role:'user',text:tag+'-'+i,turn:i});break}"+
    "catch(e){if(!/正在写入/.test(String(e?.message)))throw e;await new Promise(r=>setTimeout(r,5))}}}"
  const kids=['甲','乙','丙'].map(tag=>new Promise((done,fail)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',script,home,cwd,tag],{stdio:['ignore','pipe','pipe']})
    let err=''
    child.stderr.on('data',d=>{err+=d})
    const timer=setTimeout(()=>{child.kill();fail(new Error('子进程 '+tag+' 超时：'+err))},30000)
    child.on('error',e=>{clearTimeout(timer);fail(e)})
    child.on('close',code=>{clearTimeout(timer);code===0?done():fail(new Error('子进程 '+tag+' 退出码 '+code+'：'+err))})
    t.after(()=>child.kill())
  }))
  await Promise.all(kids)
  const texts=j.session(cwd,'s').turns.map(x=>x.text)
  assert.equal(texts.filter(x=>x==='默认根目录').length,1)
  assert.equal(texts.filter(x=>x==='锁释放后可写').length,1)
  assert.deepEqual(texts.filter(x=>/^[甲乙丙]-/.test(x)).sort(),['丙-0','丙-1','丙-2','丙-3','乙-0','乙-1','乙-2','乙-3','甲-0','甲-1','甲-2','甲-3'].sort())
  assert.equal(j.stats(cwd).turns,14)
  assert.equal(j.stats(cwd).sessions,1)
  assert.deepEqual(fs.readdirSync(home),[journalName(cwd)])
})
