import {basename, join} from 'node:path'
import {appendFileSync, readFileSync} from 'node:fs'
import {related} from './rank.js'
import {search, labels, explain} from './store.js'
import {home} from './disk.js'
import {createJournal} from './journal.js'
import {inspect} from './doctor.js'
import {plan, applyPlan} from './consolidate.js'
import {modelStatus, startModelAction} from './model-panel.js'
import {createLessons} from './lessons.js'
import {createReview} from './review.js'

const text=(text,muted=false)=>({type:'text',text,...(muted?{tone:'muted'}:{})})
const buttons=(...items)=>({type:'actions',items})
const button=(label,id,args={},primary=false)=>({label,action:{id,args},style:primary?'primary':'plain'})
const page=(...children)=>({type:'stack',title:'知页记忆',children})

const tracks={project:'项目',user:'用户',global:'全局',session:'会话',daily:'每日'}
const options=map=>Object.entries(map).map(([value,label])=>({value,label}))
const warn=text=>({type:'callout',tone:'warn',text})
const clip=(s='',n=64)=>s.length>n?s.slice(0,n).replace(/[\uD800-\uDBFF]$/,'')+'…':s
const mark=({id,rev})=>({id,rev})
const stamp=r=>r.updated.slice(0,16).replace('T',' ')+' UTC · '+clip(r.source,40)
const back=button('返回','back')
const stale={toast:'条目已变化，请重新打开。',refresh:true}
// The new sections page eight rows at a time; session titles are read within a time budget.
const PAGE=8, RECENT=50, TIDY_DAYS=90, TITLE_BUDGET_MS=700
const roles={user:'我',assistant:'助手'}
const levels={bad:{icon:'error',tone:'bad'},warn:{icon:'warning',tone:'warn'},ok:{icon:'check',tone:'good'}}
const when=iso=>typeof iso==='string'&&iso.length>=16?iso.slice(0,16).replace('T',' ')+' UTC':''
const line=(s,n)=>clip(String(s??'').replace(/\s+/g,' ').trim(),n)
const size=bytes=>bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(1)+' KB':(bytes/1048576).toFixed(2)+' MB'
const offset=(start,total)=>Math.min(Math.max(0,Number.isInteger(start)?start:0),Math.max(0,Math.ceil(total/PAGE)-1)*PAGE)
const turnItem=t=>({title:(roles[t.role]||'消息')+' · '+when(t.t),subtitle:line(t.text,240),icon:t.role==='user'?'user':'bot'})
function pages(from,total,action,[prev,next]=['上一页','下一页']){
  const nav=[]
  if(from>0)nav.push(button(prev,action,{start:from-PAGE}))
  if(total>from+PAGE)nav.push(button(next,action,{start:from+PAGE}))
  return nav.length?[text('第 '+(from/PAGE+1)+' / '+Math.ceil(total/PAGE)+' 页',true),buttons(...nav)]:[]
}
function pkgVersion(){
  try{return JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version||''}catch{return ''}
}
const supportsTextForms=caps=>['form','textField'].every(type=>caps?.components?.includes(type))
const unsupportedForm=()=>page(text('请升级 App 或使用网页表单。'),buttons(back))
const modes={approve:'确认',replace:'替换',replaced:'被替换',edit:'编辑',pin:'调整置顶',archive:'归档',restore:'恢复',rollback:'回退',verify:'标记验证',doubt:'标记存疑'}

function settingsView(config){
  const children=[text('本项目设置')]
  for(const [key,title,help] of [
    ['capture','自动提议','按明确规则采集到待确认，不自动入库。'],
    ['autoRecall','自动召回','将相关的已确认资料摘录加入模型上下文。'],
    ['autoDigest','自动沉淀','助手回复里带结论、规则、路径等标志的短句自动进记忆；关掉后只留在对话日志。'],
    ['autoAccept','AI 自主入库','AI 提议与消息提议直接生效，不再逐条等确认；同事实键冲突时仍留待确认。']
  ]){
    children.push(text(title+' · '+(config[key]?'已开启':'已关闭')),text(help,true),
      buttons(button((config[key]?'关闭':'开启')+title,'configure',{key,enabled:!config[key]})))
  }
  children.push(text('语义模型'),text('本机向量模型决定语义检索。关闭后只用关键词检索。',true),
    buttons(button('语义模型设置','model')))
  return page(...children,buttons(back))
}

// 语义模型页：状态是快照，动作在后台跑，跑完点刷新看结果。
function modelView(status){
  const backend={onnx:'本机 ONNX',ollama:'本机 Ollama 服务',off:'已关闭'}[status.backend]||status.backend
  const state=status.busy?'进行中':status.ready?'就绪':status.backend==='off'?'已关闭':'未就绪'
  const children=[
    text('语义模型'),
    text('推理后端 · '+backend),
    text('模型 · '+(status.model||'—')),
    text('状态 · '+state),
    text(status.message,true)
  ]
  if(status.locked)children.push(text('当前由环境变量锁定，页面内不能更改后端。',true))
  children.push(text('测试只做一次本机推理，不会发送记忆内容。',true))
  children.push(buttons(
    button('刷新','reload'),
    button('测试','model-act',{action:'test'},false)
  ))
  if(!status.locked){
    const switches=[
      ['onnx','使用本机 ONNX',status.backend==='onnx'],
      ['ollama','使用本机 Ollama',status.backend==='ollama'],
      ['off','关闭语义检索',status.backend==='off']
    ]
    for(const [action,label,on] of switches){
      children.push(buttons(button(on?'当前 · '+label:label,'model-act',{action},!on&&action!=='off')))
    }
    children.push(text('切换前会先验证模型，验证不通过就保留原设置。',true))
    // 安装要联网，必须显式确认一次。
    children.push(buttons(button('安装本机 ONNX 模型','model-install')))
  }
  return page(...children,buttons(back))
}

function historyView(row,version){
  const history=row.history||[], past=history.find(h=>h.rev===version)
  const title=h=>'版本 '+h.rev+' · '+(modes[h.action]||'变更')+'前'
  if(past)return page(text(title(past)),text(stamp(past),true),text(past.text),
    text([past.key,past.branch,...(past.tags||[]),past.expires].filter(Boolean).join(' · ')||'无附加信息',true),
    warn('回退将取消置顶并重新等待确认。'),
    buttons(back,button('回退到此版','rollback',{...mark(row),version},true)))
  return page(text('版本历史 · 当前版本 '+row.rev),history.length?{type:'list',items:history.slice(0,12).map(h=>({
    title:title(h),subtitle:stamp(h)+' · '+clip(h.text,68),icon:'history',action:{id:'version',args:{...mark(row),version:h.rev}}
  }))}:text('暂无历史版本。',true),buttons(back))
}

function detailView(row,rows,{textForms,editForms}){
  const args=mark(row), commands=[back], more=[]
  const verdict=row.verified==='verified'?'已验证':row.verified==='doubted'?'存疑':'未验证'
  const children=[text([tracks[row.track],labels[row.state],row.pin?'已置顶':'',verdict,'版本 '+row.rev].filter(Boolean).join(' · ')),
    text(row.text),text(stamp(row),true)]
  if(row.session)children.push(text('来源会话 · '+clip(row.session,96),true))
  if(row.track==='project')children.push(text('分支 · '+(clip(row.branch,160)||'全部'),true))
  if(row.key)children.push(text('事实键 · '+row.key))
  if(row.tags?.length)children.push(text(row.tags.map(t=>'#'+t).join('  '),true))
  if(row.expired)children.push(warn('已过期 · '+row.expires+' UTC，修订日期后可重新确认。'))
  else if(row.expires)children.push(text('有效至 '+row.expires+' UTC',true))
  if(row.conflict)children.push(warn('同名事实冲突 · 已确认：'+clip(row.conflict,140)))
  if(row.state==='pending'&&!row.expired)commands.push(row.conflict?
    button('核对替换','review',{...args,conflictRev:row.conflictRev}):button('确认入库','approve',args,true))
  if(row.verified==='verified')children.push(text('验证依据 · '+(clip(row.basis,160)||'未填写'),true))
  if(row.checked)children.push(text('验证时间 · '+row.checked.slice(0,16).replace('T',' ')+' UTC',true))
  if(row.state==='active'&&(!row.expired||row.pin))commands.push(button(row.pin?'取消置顶':'置顶','pin',args,true))
  if(row.state==='active'){
    if(row.verified==='verified')commands.push(button('撤销验证','doubt',args))
    else if(textForms&&!row.expired)commands.push(button('标记已验证','verify',args))
  }
  commands.push(row.state==='archived'?button('恢复待确认','restore',args):button('归档','archive',args))
  if(editForms)more.push(button('编辑','edit',args))
  more.push(button('历史版本','history',args),button('刷新','reload'))
  if(row.state==='archived')more.push(button('永久删除','remove',args))
  children.push(buttons(...commands),buttons(...more))
  const links=row.related??related(row,rows)
  if(links.length)children.push(text('关联记忆',true),{type:'list',items:links.slice(0,3).map(r=>({
    title:clip(r.text,64),icon:'link',action:{id:'select',args:{id:r.id}}
  }))})
  return page(...children)
}

function listView(cwd,rows,{track='all',state='all',query='',start=0},{textForms,createForms}){
  const result=search(track==='all'?rows:rows.filter(r=>r.track===track),query,state)
  const from=Math.min(Math.max(0,Number.isInteger(start)?start:0),Math.max(0,Math.ceil(result.length/8)-1)*8)
  const tools=[button('设置','settings'),button('刷新','reload')]
  if(textForms)tools.unshift(button('搜索','find'))
  if(createForms)tools.unshift(button('新建','new',{},true))
  const children=[text(clip(basename(cwd)||cwd,60)+' · '+result.length+' 条'),buttons(...tools),
    buttons(button('对话日志','journal'),button('体检','doctor'),button('整理','tidy')),
    buttons(button('经验教训','lessons'),button('自审','selfreview')),
    {type:'options',id:'track',selected:track,options:options({all:'全部轨道',...tracks})},
    buttons(...Object.entries({all:'全部',...labels}).map(([k,v])=>button(v,'filter',{state:k},state===k)))]
  if(!textForms)children.push(text('当前 App 不支持原生表单。可升级 App，或在网页新建、搜索、编辑和核实。',true))
  if(query)children.push(text('搜索 · '+query),buttons(button('清空搜索','clear')))
  if(result.length)children.push({type:'list',items:result.slice(from,from+8).map(r=>({
    title:clip(r.text,56),subtitle:[tracks[r.track],labels[r.state],r.expired?'已过期':'',r.conflict?'冲突':'',
      clip(r.branch,20),clip(r.reason||r.key||r.source,48)].filter(Boolean).join(' · '),
    icon:r.expired||r.conflict?'warning':r.pin?'pin':'note',action:{id:'select',args:{id:r.id}}
  }))})
  else children.push(text(query?'没有匹配的记忆。':'当前筛选下没有记忆。',true))
  const nav=[]
  if(from>0) nav.push(button('上一页','move',{start:from-8}))
  if(result.length>from+8) nav.push(button('下一页','move',{start:from+8}))
  if(nav.length)children.push(text('第 '+(from/8+1)+' / '+Math.ceil(result.length/8)+' 页',true),buttons(...nav))
  return page(...children)
}

function formView(nav){
  const find=nav.mode==='find'||nav.mode==='jfind', editing=nav.mode==='edit', verifying=nav.mode==='verify'
  const input=(key,label,maxLength,extra={})=>({type:'textField',bind:'data.'+key,label,maxLength,...extra})
  const fields=find?[input('query',nav.mode==='jfind'?'搜索对话记录里的关键词':'搜索正文、事实键、标签或来源',120)]
    :verifying?[input('basis','验证依据（可选）',200,{placeholder:'例如 curl 实测返回 200'})]
    :[
    input('text','记忆正文',1500,{multiline:true,maxLines:6,required:true}),
    input('key','事实键（同轨同分支唯一）',80),input('tags','标签（逗号分隔，最多 12 个）',408),
    input('expires','有效至（UTC，留空不限期）',10,{placeholder:'YYYY-MM-DD'})]
  if(nav.branch&&!find&&!verifying)fields.push({type:'toggle',bind:'data.bound',label:'仅限当前分支 · '+clip(nav.branch,80)})
  const title=find?(nav.mode==='jfind'?'搜索对话日志':'搜索'):verifying?'标记已验证':(editing?'编辑':'新建')+' · '+tracks[nav.target]
  const form={type:'form',children:fields,submit:{id:'submit',args:{mode:nav.mode,...nav.mark}},submitLabel:find?'搜索':verifying?'确认已验证':'保存到待确认'}
  const notes=find?[]:verifying?[text('依据会随条目保存，随时可以撤销验证。',true)]:[text('表单限 4 KiB。长文请用网页编辑。',true)]
  if(editing)notes.push(warn('修改将取消置顶并重新等待确认。'))
  return {v:2,...page(text(title),...notes,form,buttons(back))}
}

// 对话日志：只读。原始对话仅供翻查，不写回日志，也不当作事实。
function journalView(cwd,sid,nav,{journal,textForms}){
  const query=nav.jquery||''
  const children=[text('对话日志 · 仅供翻查，不会当作事实。',true),
    buttons(...(textForms?[button('搜索日志','jfind'),button('刷新','reload'),back]:[button('刷新','reload'),back]))]
  if(query){
    const hits=journal.search(cwd,query,{limit:RECENT}),from=offset(nav.jstart,hits.length)
    children.push(text('搜索 · '+clip(query,60)+' · '+hits.length+(hits.length>=RECENT?'+':'')+' 条命中'),buttons(button('清空搜索','jclear')))
    if(hits.length)children.push({type:'list',items:hits.slice(from,from+PAGE).map(h=>({...turnItem(h),action:{id:'jsession',args:{id:h.sessionId}}}))},...pages(from,hits.length,'jmove'))
    else children.push(text('对话记录里没有匹配的内容。',true))
    return page(...children)
  }
  const list=journal.sessions(cwd,{limit:RECENT}),stats=journal.stats(cwd)
  children.push(text(stats.sessions+' 个会话 · '+stats.turns+' 条消息 · '+size(stats.bytes)))
  if(!list.length){children.push(text('还没有对话日志。在对话里发送消息后会自动记录。',true));return page(...children)}
  const from=offset(nav.jstart,list.length),deadline=Date.now()+TITLE_BUDGET_MS
  children.push({type:'list',items:list.slice(from,from+PAGE).map(s=>{
    // Each session read parses the whole journal file, so stop once the budget is spent.
    const full=Date.now()<deadline?journal.session(cwd,s.id):null
    const title=line(full?.summary||full?.turns[0]?.text,40)
    return {title:(s.id===sid?'当前对话 · ':'')+(title||when(s.updated)),subtitle:title?when(s.updated)+' · '+s.turnCount+' 条消息':s.turnCount+' 条消息',
      icon:'chat',action:{id:'jsession',args:{id:s.id}}}
  })},...pages(from,list.length,'jmove'))
  if(stats.sessions>list.length)children.push(text('仅显示最近 '+RECENT+' 个会话。',true))
  return page(...children)
}

function sessionView(cwd,sid,nav,{journal}){
  const s=journal.session(cwd,nav.jsession)
  if(!s)return page(warn('这个会话的记录已不存在。'),buttons(back))
  const turns=[...s.turns].reverse(),from=offset(nav.jstart,turns.length)
  const children=[text((s.id===sid?'当前对话':'历史会话')+' · '+turns.length+' 条消息 · 最新在前'),
    text(when(s.started)+' 至 '+when(s.updated),true)]
  if(s.summary)children.push(text('摘要'),text(s.summary))
  children.push({type:'list',items:turns.slice(from,from+PAGE).map(turnItem)},...pages(from,turns.length,'jmove',['更新的','更早的']),buttons(back))
  return page(...children)
}

// 经验教训：只读浏览，生效/已归档切换；写入由模型在自审时完成。
function lessonsView(lessonsCtl,nav){
  const state=nav.lstate==='archived'?'archived':'active'
  const list=lessonsCtl.list({state,limit:RECENT})
  const children=[text('经验教训 · 踩过的坑与规则，命中时自动提醒。',true),
    buttons(button(state==='active'?'看已归档':'看生效中','lessons',{state:state==='active'?'archived':'active'}),button('刷新','reload'),back)]
  if(!list.length)children.push(text(state==='active'?'还没有经验教训。出错或被纠正后，助手会在自审时记下来。':'没有已归档的教训。',true))
  else{
    const from=offset(nav.lstart,list.length)
    children.push({type:'list',items:list.slice(from,from+PAGE).map(l=>({
      title:line(l.rule||l.symptom,60),
      subtitle:line([l.verified==='verified'?'已核实':'未核实','用 '+l.uses+' 次',l.symptom].join(' · '),100),
      icon:'warning'
    }))},...pages(from,list.length,'lmore'))
  }
  return page(...children)
}

// 自审：看本会话离下次自审还差几轮、有没有待复盘的失败或纠正，以及最近反思。
function reviewView(reviewCtl,sid){
  const st=reviewCtl.status(sid),refs=reviewCtl.reflections({limit:5})
  const children=[text('自审 · 每 '+st.interval+' 轮一次'+(st.due?' · 已到期':' · 未到期'),true),
    text('本会话未自审 '+st.sinceReview+' 轮 · 待复盘工具失败 '+st.pendingErrors.length+' 条 · 被纠正 '+st.corrections.length+' 条',true)]
  if(refs.length)children.push(text('最近反思',true),{type:'list',items:refs.map(r=>({
    title:line(r.topic||r.summary,60),subtitle:when(r.t)+' · '+line(r.improvement||r.summary,100),icon:'note'}))})
  else children.push(text('还没有反思记录。',true))
  return page(...children,buttons(button('刷新','reload'),back))
}

function doctorView(store,cwd,sid,{journal,lockPath,version,caps}){
  const {rows,settings}=store.view(cwd,sid)
  let journalStats=null
  try{journalStats=journal.stats(cwd)}catch{}
  const report=inspect({rows,journalStats,settings,lockPath,now:Date.now(),version})
  const order={bad:0,warn:1,ok:2},checks=[...report.checks].sort((a,b)=>order[a.level]-order[b.level])
  const count=level=>checks.filter(c=>c.level===level).length
  const [warns,bads,oks]=[count('warn'),count('bad'),count('ok')]
  const summary=caps?.components?.includes('metric')&&caps?.components?.includes('row')
    ?{type:'row',children:[{type:'metric',label:'提醒',value:warns,tone:warns?'warn':'good'},{type:'metric',label:'异常',value:bads,tone:bads?'bad':'good'},{type:'metric',label:'通过',value:oks,tone:'good'}]}
    :text('提醒 '+warns+' 项 · 异常 '+bads+' 项 · 通过 '+oks+' 项',true)
  return page(text(report.ok?'体检通过 · '+checks.length+' 项检查全部正常。':'体检 · 提醒 '+warns+' 项、异常 '+bads+' 项。'),summary,
    {type:'list',items:checks.map(c=>({title:c.title,subtitle:line(c.detail,400),...levels[c.level]}))},
    buttons(button('刷新','reload'),back))
}

const tidyPlan=rows=>plan(rows,{now:Date.now(),staleDays:TIDY_DAYS})
// The plan the user confirmed, compared with a fresh one before anything is archived.
const tidyPrint=p=>JSON.stringify(p.merges)
function tidyView(rows,nav,confirm){
  const p=tidyPlan(rows),byId=new Map(rows.map(r=>[r.id,r]))
  const textOf=id=>line(byId.get(id)?.text,56)||'（内容已变化）'
  const more=(n,unit)=>n>PAGE?[text('另有 '+(n-PAGE)+' '+unit+'。',true)]:[]
  if(confirm){
    if(!p.merges.length)return page(warn('整理方案已变化，没有可归档的重复项。'),buttons(back))
    const drops=p.merges.flatMap(m=>m.drop.map(id=>({id,keep:m.keep})))
    return page(warn('将归档 '+drops.length+' 条重复记忆，可在「已归档」中恢复，不会删除任何内容。'),
      {type:'list',items:drops.slice(0,PAGE).map(d=>({title:textOf(d.id),subtitle:'保留：'+line(byId.get(d.keep)?.text,40),icon:'archive'}))},
      ...more(drops.length,'条'),
      buttons(button('取消','back'),button('确认归档 '+drops.length+' 条','tidyapply',{confirmed:true},true)))
  }
  const drops=p.merges.reduce((n,m)=>n+m.drop.length,0)
  const children=[text('整理 · 扫描 '+p.stats.scanned+' 条 · 可归档 '+drops+' 条重复 · 长期未更新 '+p.stats.stale+' 条 · 冲突 '+p.conflicts.length+' 组')]
  if(!p.merges.length&&!p.stale.length&&!p.conflicts.length)children.push({type:'callout',tone:'good',text:'没有发现重复、长期未更新或冲突的记忆。'})
  if(p.merges.length){
    const from=offset(nav.tstart,p.merges.length)
    children.push(text('重复项',true),{type:'list',items:p.merges.slice(from,from+PAGE).map(m=>({title:textOf(m.keep),subtitle:'保留这一条，归档 '+m.drop.length+' 条 · '+line(m.reason,80),icon:'archive'}))},...pages(from,p.merges.length,'tmove'))
  }
  if(p.stale.length)children.push(text('长期未更新（超过 '+TIDY_DAYS+' 天，仅提醒，不会自动归档）',true),
    {type:'list',items:p.stale.slice(0,PAGE).map(id=>({title:textOf(id),subtitle:'更新于 '+when(byId.get(id)?.updated),icon:'time',tone:'muted'}))},...more(p.stale.length,'条'))
  if(p.conflicts.length)children.push(text('需要人工核对',true),
    {type:'list',items:p.conflicts.slice(0,PAGE).map(c=>({title:line(byId.get(c.a)?.text,40)+' ｜ '+line(byId.get(c.b)?.text,40),subtitle:line(c.reason,120),icon:'warning',tone:'warn'}))},...more(p.conflicts.length,'组'))
  children.push(buttons(...(p.merges.length?[button('归档重复项','tidyconfirm',{},true)]:[]),button('刷新','reload'),back))
  return page(...children)
}

export function registerMobile(go,store,resolve,deps={}) {
  // Navigation is ephemeral; keep no drafts or message bodies in the view state.
  const sessions=new Map()
  // The journal, lock path and version are only needed by the new sections, so
  // they are created on first use; a host may pass its own through `deps`.
  const extra=deps??{}
  const lazy=make=>{let value;return ()=>value??=make()}
  const journal=lazy(()=>extra.journal??createJournal())
  const lessons=lazy(()=>extra.lessons??createLessons())
  const review=lazy(()=>extra.review??createReview())
  const lockPath=lazy(()=>extra.lockPath??join(home(),'.writing'))
  const version=lazy(()=>extra.version??pkgVersion())
  function update(sessionId,patch) {
    const {track='all',state='all',detail=null,query='',start=0}=sessions.get(sessionId)||{}
    const next={track,state,detail,query,start,...patch}
    sessions.delete(sessionId)
    sessions.set(sessionId,next)
    if (sessions.size>64) sessions.delete(sessions.keys().next().value)
    return {refresh:true}
  }
  const safe=fn=>(scope,event)=>{
    try { return fn(scope.sessionId,resolve(scope.sessionId),scope,event?.value??{}) }
    catch(e) { return {toast:explain(e),refresh:true} }
  }
  const open={open:'panel:library'}
  go.on('inbox',()=>open)
  for (const [id,key,source] of [['collect','message','手机收藏'],['save','draft','手机草稿']]) {
    go.on(id,safe((sid,cwd,scope)=>{
      const row=store.change(cwd,{action:'propose',text:scope[key]},source,sid)
      update(sid,{detail:row.id,track:'project',query:'',state:'pending',start:0})
      return {toast:'已存入待确认',...open}
    }))
  }
  go.on('lookup',safe((sid,cwd,scope)=>{
    const query=scope.draft?.trim()||''
    if(!query || query.length>120) return {toast:'请在输入框写 1 至 120 字检索词。'}
    update(sid,{detail:null,query,track:'all',state:'all',start:0})
    return open
  }))
  function fields(nav,row){
    if(nav.mode==='find')return {query:nav.query||''}
    if(nav.mode==='jfind')return {query:nav.jquery||''}
    if(nav.mode==='verify')return {basis:''}
    if(nav.mode==='create'||nav.mode==='edit')return {text:row?.text||'',key:row?.key||'',tags:row?.tags?.join(', ')||'',expires:row?.expires||'',bound:!!row?.branch}
    return {}
  }
  function enterForm(sid,nav,row){
    const refresh=update(sid,nav)
    // Seed the current panel before rebuilding it. The data source also
    // provides the same initial values when the app re-subscribes.
    return [{patch:fields(sessions.get(sid),row)},refresh]
  }
  const actions={
    back:safe((sid,cwd)=>{
      const nav=sessions.get(sid)||{}
      if(nav.mode==='history'&&nav.version)return update(sid,{mode:'history',mark:nav.mark})
      if(nav.mode==='model')return update(sid,{mode:'settings'})
      if(nav.mode==='model-install')return update(sid,{mode:'model'})
      if(nav.mode==='create')return update(sid,{mode:'new'})
      if(nav.mode==='jsession'||nav.mode==='jfind')return update(sid,{mode:'journal',jquery:nav.jquery})
      if(nav.mode==='tidy-apply')return update(sid,{mode:'tidy'})
      if(nav.mode)return update(sid,{})
      const row=store.read(cwd,sid).find(r=>r.id===nav.detail)
      const changed=row&&nav.state&&nav.state!=='all'&&nav.state!==row.state
      return update(sid,{detail:null,...(changed?{state:row.state,start:0}:{})})
    }),
    reload:()=>({refresh:true}),
    select:safe((sid,cwd,scope,{id})=>typeof id==='string'?update(sid,{detail:id}):stale),
    filter:safe((sid,cwd,scope,{state})=>state==='all'||Object.hasOwn(labels,state)?update(sid,{state,start:0,detail:null}):stale),
    track:safe((sid,cwd,scope,{value})=>value==='all'||Object.hasOwn(tracks,value)?update(sid,{track:value,start:0,detail:null}):stale),
    clear:safe(sid=>update(sid,{query:'',start:0})),
    move:safe((sid,cwd,scope,{start})=>update(sid,{start})),
    settings:safe(sid=>update(sid,{mode:'settings'})),
    model:safe(sid=>sessions.get(sid)?.mode==='settings'?update(sid,{mode:'model'}):stale),
    // 后台任务只报告受理结果，真实状态下次刷新时读取。
    'model-act':safe((sid,cwd,scope,{action})=>{
      if(sessions.get(sid)?.mode!=='model')return stale
      return {...update(sid,{}),toast:startModelAction(action)}
    }),
    'model-install':safe((sid,cwd,scope,{confirmed})=>{
      if(sessions.get(sid)?.mode!=='model')return stale
      if(confirmed!==true)return update(sid,{mode:'model-install'})
      return {...update(sid,{}),toast:startModelAction('install')}
    }),
    configure:safe((sid,cwd,scope,{key,enabled})=>{
      if(sessions.get(sid)?.mode!=='settings'||!['autoRecall','capture','autoDigest'].includes(key)||typeof enabled!=='boolean')return stale
      store.configure(cwd,{[key]:enabled})
      return {refresh:true,toast:'项目设置已保存'}
    }),
    new:safe(sid=>update(sid,{mode:'new',detail:null})),
    create:safe((sid,cwd,scope,{value})=>{
      if(!Object.hasOwn(tracks,value)||(value==='session'&&!sid)||sessions.get(sid)?.mode!=='new')return stale
      return enterForm(sid,{mode:'create',target:value,branch:value==='project'?store.branch(cwd):''})
    }),
    find:safe(sid=>enterForm(sid,{mode:'find',detail:null})),
    submit:safe((sid,cwd,scope,input)=>{
      const nav=sessions.get(sid)||{}, submitted=input.values??input.data??input.value
      // App 提交表单时字段可能带 data. 前缀、或嵌在 data/values/value 里；
      // 统一展开成扁平字段名，否则 text/tags 取不到会被判成空表单。
      const flat=(o)=>{const out={};if(!o||typeof o!=='object'||Array.isArray(o))return out
        const put=(src)=>{if(!src||typeof src!=='object'||Array.isArray(src))return
          for(const [k,v] of Object.entries(src))out[k.startsWith('data.')?k.slice(5):k]=v}
        put(o);for(const n of ['data','values','value'])put(o[n])
        return out}
      try { appendFileSync('/tmp/zhiye-submit.log', `${new Date().toISOString()} keys=${JSON.stringify(Object.keys(input))} nested=${JSON.stringify(['data','values','value'].filter(n=>input[n]&&typeof input[n]==='object').map(n=>[n,Object.keys(input[n])]))}\n`) } catch {}
      if(input.mode!==undefined&&input.mode!==nav.mode)return stale
      const data=flat(submitted??input)
      if(nav.mode==='find'){
        if(typeof data.query!=='string'||data.query.length>120)return {toast:'搜索词最长 120 字。'}
        return update(sid,{query:data.query.trim(),start:0})
      }
      if(nav.mode==='jfind'){
        if(typeof data.query!=='string'||data.query.length>120)return {toast:'搜索词最长 120 字。'}
        return update(sid,{mode:'journal',jquery:data.query.trim()})
      }
      if(nav.mode==='verify'){
        if(input.id!==undefined&&(input.id!==nav.mark.id||input.rev!==nav.mark.rev))return stale
        if(submitted===undefined&&!Object.hasOwn(data,'basis'))return stale
        const {basis=''}=data
        if(typeof basis!=='string'||basis.length>200)return {toast:'验证依据最长 200 字。'}
        const row=store.change(cwd,{action:'verify',...nav.mark,basis},'手机',sid)
        return {...update(sid,{detail:row.id}),toast:'已标记为已验证'}
      }
      const editing=nav.mode==='edit'
      if(!editing&&nav.mode!=='create')return stale
      if(editing&&input.id!==undefined&&(input.id!==nav.mark.id||input.rev!==nav.mark.rev))return stale
      const {text,key='',tags='',expires='',bound}=data
      if(typeof text!=='string'||typeof tags!=='string')return {toast:'请检查表单后重试。'}
      if(nav.branch&&editing&&nav.bound&&typeof bound!=='boolean')return {toast:'请确认当前分支选项后重试。'}
      const change=editing?{action:'edit',...nav.mark}:{action:'propose',track:nav.target}
      const row=store.change(cwd,{...change,text,key,tags:tags.split(/[,，]/).map(t=>t.trim()).filter(Boolean),expires,branch:bound===true?(nav.branch||''):''},'手机',sid)
      return {...update(sid,{detail:row.id,...(editing?{}:{track:nav.target,state:'pending',query:'',start:0})}),toast:'已存入待确认'}
    }),
    // 对话日志：只读浏览最近会话、按关键词翻查，不改动日志。
    journal:safe(sid=>update(sid,{mode:'journal'})),
    jclear:safe(sid=>update(sid,{mode:'journal'})),
    jfind:safe(sid=>enterForm(sid,{mode:'jfind',jquery:sessions.get(sid)?.jquery})),
    jsession:safe((sid,cwd,scope,{id})=>{
      const nav=sessions.get(sid)||{}
      if(nav.mode!=='journal'||typeof id!=='string'||!id||id.length>128)return stale
      return update(sid,{mode:'jsession',jsession:id,jquery:nav.jquery})
    }),
    jmove:safe((sid,cwd,scope,{start})=>{
      const nav=sessions.get(sid)||{}
      if(!['journal','jsession'].includes(nav.mode)||!Number.isInteger(start)||start<0)return stale
      return update(sid,{mode:nav.mode,jsession:nav.jsession,jquery:nav.jquery,jstart:start})
    }),
    doctor:safe(sid=>update(sid,{mode:'doctor'})),
    lessons:safe((sid,cwd,scope,{state})=>update(sid,{mode:'lessons',lstate:state==='archived'?'archived':'active',lstart:0})),
    lmore:safe((sid,cwd,scope,{start})=>sessions.get(sid)?.mode==='lessons'&&Number.isInteger(start)&&start>=0?update(sid,{lstart:start}):stale),
    selfreview:safe(sid=>update(sid,{mode:'selfreview'})),
    // 整理：先看方案，再单独确认；确认后方案若有变化，重新核对，不归档。
    tidy:safe(sid=>update(sid,{mode:'tidy'})),
    tmove:safe((sid,cwd,scope,{start})=>sessions.get(sid)?.mode==='tidy'&&Number.isInteger(start)&&start>=0?update(sid,{mode:'tidy',tstart:start}):stale),
    tidyconfirm:safe((sid,cwd)=>{
      if(sessions.get(sid)?.mode!=='tidy')return stale
      const p=tidyPlan(store.view(cwd,sid).rows)
      if(!p.merges.length)return stale
      return update(sid,{mode:'tidy-apply',tidyPrint:tidyPrint(p)})
    }),
    tidyapply:safe((sid,cwd,scope,{confirmed})=>{
      const nav=sessions.get(sid)||{}
      if(nav.mode!=='tidy-apply'||confirmed!==true)return stale
      const fresh=tidyPlan(store.view(cwd,sid).rows),print=tidyPrint(fresh)
      if(!fresh.merges.length||print!==nav.tidyPrint)return {...update(sid,{mode:'tidy-apply',tidyPrint:print}),toast:'整理方案已变化，请重新核对。'}
      const {archived,failed}=applyPlan(store,cwd,fresh,{source:'手机整理',sid})
      return {...update(sid,{mode:'tidy'}),toast:'已归档 '+archived.length+' 条'+(failed.length?'，'+failed.length+' 条未处理':'')}
    }),
  }
  for(const mode of ['edit','history','version','review','remove','verify']){
    actions[mode]=safe((sid,cwd,scope,{id,rev,version,conflictRev})=>{
      if(sessions.get(sid)?.detail!==id)return stale
      const row=store.read(cwd,sid).find(r=>r.id===id&&r.rev===rev)
      if(!row)return stale
      const nav={mode,mark:mark(row)}
      if(mode==='edit'){
        nav.target=row.track
        nav.branch=row.track==='project'?store.branch(cwd):''
        nav.bound=!!row.branch
        return enterForm(sid,nav,row)
      }
      if(mode==='verify')return row.state==='active'&&!row.expired&&row.verified!=='verified'?enterForm(sid,nav):stale
      if(mode==='version'){
        if(!row.history.some(h=>h.rev===version))return stale
        nav.mode='history';nav.version=version
      }
      if(mode==='review'){
        if(!row.conflict||row.conflictRev!==conflictRev)return stale
        nav.conflictRev=conflictRev
      }
      return update(sid,nav)
    })
  }
  for(const action of ['approve','pin','archive','restore','replace','delete','rollback','doubt']) {
    actions[action]=safe((sid,cwd,scope,{id,rev,version,conflictRev,confirmed})=>{
      const nav=sessions.get(sid)
      if(!id||nav?.detail!==id||!Number.isInteger(rev))return stale
      const change={action,id,rev}
      if(action==='replace'||action==='delete'){
        if(confirmed!==true||nav.mode!==(action==='replace'?'review':'remove')||nav.mark.rev!==rev)return stale
        if(action==='replace'){
          if(!conflictRev||nav.conflictRev!==conflictRev)return stale
          change.conflictRev=conflictRev
        }
      }else if(action==='rollback'){
        if(nav.mode!=='history'||!Number.isInteger(version)||nav.version!==version||nav.mark.rev!==rev)return stale
        change.version=version
      }
      const row=store.change(cwd,change,'手机',sid)
      if(action==='delete')return {...update(sid,{detail:null}),toast:'已永久删除'}
      return {...update(sid,{detail:id}),toast:action==='pin'?(row.pin?'已置顶':'已取消置顶'):labels[row.state]}
    })
  }
  go.panel('library',{
    actions,
    data({sessionId:sid},emit){
      const nav=sessions.get(sid)||{}
      try{
        const row=nav.mode==='edit'?store.read(resolve(sid),sid).find(r=>r.id===nav.detail&&r.rev===nav.mark.rev):null
        emit(fields(nav,row))
      }catch{emit({})}
      return ()=>{}
    },
    view({sessionId:sid},caps){
      try {
        const cwd=resolve(sid), nav=sessions.get(sid)||{}, {mode,detail}=nav
        const textForms=supportsTextForms(caps), toggle=caps?.components?.includes('toggle')
        if(mode==='settings')return settingsView(store.settings(cwd))
        if(mode==='model'){
          try{return modelView(modelStatus())}catch{return page(text('暂时读不到模型状态，请稍后刷新。'),buttons(back))}
        }
        if(mode==='model-install'){
          return {...page(
            text('安装本机 ONNX 模型'),
            text('需要联网下载约 24 MB 模型和 Python 依赖，装到当前用户的模型目录。已有可用模型时不会重复下载。',true),
            {type:'confirm',id:'model-install',confirmLabel:'开始安装',cancelLabel:'取消'}
          )}
        }
        if(mode==='new'){
          if(!textForms||!toggle)return unsupportedForm()
          const available=options(tracks).filter(({value})=>value!=='session'||sid)
          return page(text('选择新记忆的轨道'),text(sid?'用户、全局轨道跨项目可见。会话轨道仅在当前对话可见。':'用户、全局轨道跨项目可见。要新建会话记忆，请从对话中打开知页。',true),
            {type:'options',id:'create',options:available},buttons(back))
        }
        if(mode==='journal')return journalView(cwd,sid,nav,{journal:journal(),textForms})
        if(mode==='jsession')return sessionView(cwd,sid,nav,{journal:journal()})
        if(mode==='doctor')return doctorView(store,cwd,sid,{journal:journal(),lockPath:lockPath(),version:version(),caps})
        if(mode==='lessons')return lessonsView(lessons(),nav)
        if(mode==='selfreview')return reviewView(review(),sid)
        if(mode==='tidy'||mode==='tidy-apply')return tidyView(store.view(cwd,sid).rows,nav,mode==='tidy-apply')
        const rows=store.read(cwd,sid),row=rows.find(r=>r.id===detail)
        if(nav.mark&&row?.rev!==nav.mark.rev)return page(warn('条目已变化，请返回重新核对。'),buttons(back))
        if(mode==='verify'&&row?.expired)return page(warn('条目已过期，请先修订有效期。'),buttons(back))
        if(['create','edit','find','verify','jfind'].includes(mode))return textForms&&(!nav.branch||toggle)?formView(nav):unsupportedForm()
        if(!row)return listView(cwd,rows,nav,{textForms,createForms:textForms&&toggle})
        if(mode==='history')return historyView(row,nav.version)
        if(mode==='review'){
          if(!row.conflict||row.conflictRev!==nav.conflictRev)return page(warn('旧事实已变化，请返回重新核对。'),buttons(back))
          return page(warn('确认后将归档旧事实，并立即确认新事实。'),text('事实键 · '+row.key),
            text('旧事实',true),text(row.conflict),text('新事实',true),text(row.text),
            buttons(button('取消','back'),button('归档旧条并确认新条','replace',{...mark(row),conflictRev:row.conflictRev,confirmed:true})))
        }
        if(mode==='remove')return page(warn('永久删除此条目及全部版本？此操作无法撤销。'),text(row.text),
          buttons(button('取消','back'),button('确认永久删除','delete',{...mark(row),confirmed:true})))
        return detailView(row,rows,{textForms,editForms:textForms&&(toggle||row.track!=='project')})
      } catch(e) {return page(text(explain(e)),buttons(button('刷新','reload'),back))}
    }
  })
}
