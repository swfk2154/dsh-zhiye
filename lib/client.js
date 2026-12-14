window.__ModuleLoader__.load({id:'dsh-zhiye',factory:(require)=>{
  const {createElement:h,useState,useEffect,useRef}=require('react')
  let icons={}
  try { icons=require('@deepseek-ai/dsh-client-ui-primitives') } catch {}
  const labels={all:'全部',pending:'待确认',active:'已确认',archived:'已归档'}
  const tracks={project:'项目',user:'用户',global:'全局',session:'会话',daily:'每日'}
  const issues={all:'全部标记',expired:'已过期',conflict:'有冲突',pinned:'已置顶'}
  const actions={propose:'新建',approve:'确认',replace:'替换',edit:'编辑',archive:'归档',restore:'恢复',pin:'置顶切换',rollback:'回退',import:'导入',verify:'标记验证',doubt:'标记存疑'}
  const tones={all:'indigo',pending:'amber',active:'blue',archived:'slate'}
  const defaults={query:'',state:'all',page:0,track:'all',issue:'all',since:'',until:''}
  const pageSize=12
  const TOKEN_KEY='dsh-zhiye.token'
  const iconOf=name=>icons['Icon'+name+'OutlineRegular']||icons['Icon'+name+'Outline16']||null
  const glyph=(name,size=16)=>{const I=iconOf(name);return I?h(I,{size,'aria-hidden':true}):null}
  // Retire the old persistent key without reusing it in a new tab.
  try{window.localStorage.removeItem(TOKEN_KEY)}catch{}
  let fallbackToken=''
  const readToken=()=>{try{return window.sessionStorage.getItem(TOKEN_KEY)||fallbackToken}catch{return fallbackToken}}
  function writeToken(value){
    fallbackToken=value
    try{
      if(value)window.sessionStorage.setItem(TOKEN_KEY,value)
      else window.sessionStorage.removeItem(TOKEN_KEY)
      fallbackToken=''
    }catch{}
  }

  // Indigo / blue / amber / rose only. No green anywhere: success states reuse the
  // confirmed blue, and every tint is derived with color-mix so light and dark
  // host themes both stay readable.
  const style=`
    .zy-panel{--line:color-mix(in srgb,currentColor 14%,transparent);--line2:color-mix(in srgb,currentColor 26%,transparent);
      --wash:color-mix(in srgb,currentColor 4%,transparent);--wash2:color-mix(in srgb,currentColor 9%,transparent);
      --indigo:#4f46e5;--indigo2:#6366f1;--indigo3:#4338ca;--blue:#3b82f6;--amber:#d97706;--rose:#dc2626;
      --indigo-wash:color-mix(in srgb,#6366f1 9%,transparent);--blue-wash:color-mix(in srgb,#3b82f6 13%,transparent);
      --amber-wash:color-mix(in srgb,#d97706 14%,transparent);--rose-wash:color-mix(in srgb,#dc2626 11%,transparent);
      --r:14px;--r2:10px;
      height:100%;min-height:0;overflow:auto;font:inherit;color:inherit;line-height:1.55;overflow-wrap:anywhere;
      -webkit-font-smoothing:antialiased}
    .zy-settings .zy-panel{height:auto;overflow:visible;overscroll-behavior:auto}
    .zy-settings{width:100%;min-width:0;overflow:visible}
    .zy-settings .zy-panel main{padding-inline:0}
    .zy-panel *{box-sizing:border-box;min-width:0}
    .zy-panel main{max-width:920px;margin:0 auto;padding:22px clamp(12px,3%,26px) 48px;font-size:14px}
    .zy-panel :is(main,.stack){display:flex;flex-direction:column;gap:14px}
    .zy-panel .bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .zy-panel .fill{flex:1 1 140px;min-width:0}
    .zy-panel .grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(min(100%,170px),1fr))}
    .zy-panel .head{align-items:flex-start;gap:12px}
    .zy-panel .head-title{flex:1 1 240px}
    .zy-panel h2{font-size:21px;font-weight:680;letter-spacing:.01em;margin:0;display:flex;align-items:center;gap:9px}
    .zy-panel h2::before{content:'';height:16px;width:4px;border-radius:3px;background:linear-gradient(180deg,#818cf8,#4f46e5)}
    .zy-panel .sub-title{font-size:12.5px;opacity:.72;margin:3px 0 0 13px}
    .zy-panel small,.zy-panel .meta{font-size:12px;opacity:.74}
    .zy-panel .path{font-size:12px;opacity:.62;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
    .zy-panel p{white-space:pre-wrap;line-height:1.72;margin:0}
    .zy-panel .zy-text{font-size:14.5px}
    .zy-panel .zy-key{font-size:12px;opacity:.8;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
    .zy-panel :is(article,.box){border:1px solid var(--line);border-radius:var(--r);padding:clamp(13px,2%,18px)}
    .zy-panel .box{background:var(--wash)}
    .zy-panel article{transition:border-color .18s ease,box-shadow .18s ease}
    .zy-panel article:hover{border-color:color-mix(in srgb,var(--indigo2) 42%,transparent);
      box-shadow:0 14px 30px -22px color-mix(in srgb,currentColor 55%,transparent)}
    .zy-panel article.stack{gap:10px}
    .zy-panel article.pinned{box-shadow:inset 3px 0 0 var(--indigo2);background:var(--indigo-wash)}
    .zy-panel article.pinned:hover{box-shadow:inset 3px 0 0 var(--indigo2),0 14px 30px -22px color-mix(in srgb,currentColor 55%,transparent)}
    .zy-panel .badge-row{gap:6px}
    .zy-panel .badge{display:inline-flex;align-items:center;gap:5px;font-size:12px;line-height:1.5;border-radius:999px;
      padding:2px 9px;background:var(--wash);border:1px solid var(--line);white-space:nowrap}
    .zy-panel .dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
    .zy-panel .d-indigo{color:var(--indigo2)}.zy-panel .d-blue{color:var(--blue)}
    .zy-panel .d-amber{color:var(--amber)}.zy-panel .d-slate{opacity:.5}
    .zy-panel .b-indigo{background:var(--indigo-wash);border-color:color-mix(in srgb,var(--indigo2) 34%,transparent)}
    .zy-panel .b-blue{background:var(--blue-wash);border-color:color-mix(in srgb,var(--blue) 32%,transparent)}
    .zy-panel .b-amber{background:var(--amber-wash);border-color:color-mix(in srgb,var(--amber) 34%,transparent)}
    .zy-panel .b-rose{background:var(--rose-wash);border-color:color-mix(in srgb,var(--rose) 32%,transparent)}
    .zy-panel .time{margin-left:auto;font-size:12px;opacity:.62;white-space:nowrap;font-variant-numeric:tabular-nums}
    .zy-panel .note{padding:10px 13px;border-radius:var(--r2);font-size:13px;border:1px solid transparent}
    .zy-panel .n-blue{background:var(--blue-wash);border-color:color-mix(in srgb,var(--blue) 26%,transparent)}
    .zy-panel .n-amber{background:var(--amber-wash);border-color:color-mix(in srgb,var(--amber) 28%,transparent)}
    .zy-panel .n-rose{background:var(--rose-wash);border-color:color-mix(in srgb,var(--rose) 30%,transparent)}
    .zy-panel .n-indigo{background:var(--indigo-wash);border-color:color-mix(in srgb,var(--indigo2) 28%,transparent)}
    .zy-panel :is(button,select,textarea,input){border:1px solid var(--line);border-radius:var(--r2);background:transparent;color:inherit;
      font:inherit;font-size:13px;line-height:1.5;padding:7px 11px;min-height:36px;max-width:100%;transition:background .15s ease,border-color .15s ease}
    .zy-panel :is(input:not([type=checkbox]),textarea,.grid select){width:100%}
    .zy-panel textarea{resize:vertical;font-size:14px;line-height:1.65}
    .zy-panel option{background:Canvas;color:CanvasText}
    .zy-panel label{font-size:13px}
    .zy-panel label.stack{gap:5px}
    .zy-panel input[type=checkbox]{accent-color:var(--indigo);width:17px;min-height:17px;cursor:pointer}
    .zy-panel :is(select,button,summary){cursor:pointer}
    .zy-panel :focus-visible{outline:2px solid var(--indigo2);outline-offset:2px}
    .zy-panel button{display:inline-flex;gap:6px;align-items:center;justify-content:center}
    .zy-panel button:enabled:hover{background:var(--wash2);border-color:var(--indigo2)}
    .zy-panel button.primary{background:var(--indigo);color:#fff;border-color:transparent;font-weight:600;
      box-shadow:0 1px 2px color-mix(in srgb,var(--indigo) 36%,transparent),0 8px 18px -10px color-mix(in srgb,var(--indigo) 70%,transparent)}
    .zy-panel button.primary:enabled:hover{background:var(--indigo3);border-color:transparent}
    .zy-panel button.danger{color:var(--rose);border-color:color-mix(in srgb,var(--rose) 38%,transparent)}
    .zy-panel button.danger:enabled:hover{background:var(--rose-wash);border-color:var(--rose)}
    .zy-panel button.icon{min-height:36px;padding:7px 9px}
    .zy-panel :disabled{opacity:.55;cursor:default}
    .zy-panel .stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
    .zy-panel .stat{display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:10px 13px;border-radius:var(--r2);
      border:1px solid var(--line);background:var(--wash);text-align:left}
    .zy-panel .stat b{font-size:21px;font-weight:660;line-height:1.25;font-variant-numeric:tabular-nums}
    .zy-panel .stat span{display:flex;align-items:center;gap:6px;font-size:12px;opacity:.8}
    .zy-panel .stat[aria-pressed=true]{border-color:var(--indigo2);background:var(--indigo-wash);box-shadow:inset 0 -2px 0 var(--indigo2)}
    .zy-panel .stat[aria-pressed=true] b{color:var(--indigo2)}
    .zy-panel .search{position:relative;display:flex;align-items:center}
    .zy-panel .search .lead{position:absolute;left:11px;display:flex;opacity:.6;pointer-events:none}
    .zy-panel .search input{padding-left:34px;padding-right:36px;min-height:40px;font-size:14px}
    .zy-panel .search .clear{position:absolute;right:4px;border:0;background:transparent;min-height:30px;padding:4px 7px;opacity:.7}
    .zy-panel .section{border:1px solid var(--line);border-radius:var(--r);background:var(--wash);overflow:hidden}
    .zy-panel .section-head{width:100%;border:0;border-radius:0;background:transparent;padding:11px 14px;justify-content:flex-start;text-align:left;font-weight:560}
    .zy-panel .section-head .chev{margin-left:auto;display:flex;opacity:.6;transition:transform .18s ease}
    .zy-panel .section.open .section-head .chev{transform:rotate(180deg)}
    .zy-panel .section-body{padding:2px 14px 14px;display:flex;flex-direction:column;gap:11px}
    .zy-panel .sub{font-size:13px;margin:2px 0 2px;border-left:2px solid var(--line);padding-left:12px}
    .zy-panel .sub.stack{gap:8px}
    .zy-panel .sub button{justify-content:flex-start;text-align:left;width:100%}
    .zy-panel .empty{padding:38px 16px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:8px;opacity:.78}
    .zy-panel .empty .big{display:flex;opacity:.5}
    .zy-panel footer{justify-content:center}
    .zy-panel .verify-box{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:10px;border-radius:var(--r2);
      background:var(--indigo-wash);border:1px solid color-mix(in srgb,var(--indigo2) 26%,transparent)}
    .zy-panel .verify-box input{flex:1 1 220px}
    .zy-panel .switch{display:flex;align-items:center;gap:8px;padding:8px 11px;border:1px solid var(--line);border-radius:var(--r2);background:var(--wash)}
    .zy-panel .tabs{display:flex;gap:6px;flex-wrap:wrap;padding:4px;border:1px solid var(--line);border-radius:var(--r2);background:var(--wash)}
    .zy-panel .tab{flex:1 1 auto;min-height:34px;padding:6px 11px;border-color:transparent}
    .zy-panel .tab[aria-pressed=true]{background:var(--indigo-wash);border-color:color-mix(in srgb,var(--indigo2) 34%,transparent);
      color:var(--indigo2);font-weight:600}
    .zy-panel .msg,.zy-panel .row{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border:1px solid var(--line);
      border-radius:var(--r2);background:var(--wash)}
    .zy-panel .msg.from-user{box-shadow:inset 3px 0 0 var(--indigo2)}
    .zy-panel .msg.from-assistant{box-shadow:inset 3px 0 0 var(--blue)}
    .zy-panel .sub button[aria-pressed=true]{border-color:var(--indigo2);background:var(--indigo-wash)}
    .zy-panel .stat.text b{font-size:14px;font-weight:600}
    /* The host draws resize handles across full-width tabs; hide them while a
       Zhiye panel is mounted so the header stays clickable. */
    [data-phase]:has(.zy-panel) [data-width-handle]{display:none}
    @media(max-width:650px){.zy-panel main{padding:14px 10px 52px}
      .zy-panel .head-title{flex:1 1 100%}
      .zy-panel :is(button,select,input:not([type=checkbox])){min-height:44px}
      .zy-panel .stats{grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
      .zy-panel .stat{padding:8px 9px}
      .zy-panel .stat b{font-size:18px}
      .zy-panel .stat span{font-size:11.5px;gap:4px}
      .zy-panel .search{position:sticky;top:0;z-index:2;background:Canvas;color:CanvasText;padding-block:4px}
      .zy-panel .time{margin-left:0}}
  `
  if(typeof document!=='undefined'&&!document.getElementById('dsh-zhiye-style')){
    const el=document.createElement('style');el.id='dsh-zhiye-style';el.textContent=style
    ;(document.head||document.documentElement).appendChild(el)
  }

  async function request(sessionId,params){
    const headers={'Content-Type':'application/json','X-Zhiye':'1'}
    const token=readToken()
    if(token)headers['X-Zhiye-Token']=token
    const response=await fetch('/dsh-zhiye/api',{method:'POST',headers,body:JSON.stringify({...params,...(sessionId?{sessionId}:{}),...(params&&params.cwd?{cwd:params.cwd}:{})})})
    let result
    try { result=await response.json() } catch {
      if(response.status!==403)throw new Error('服务器返回的数据无法读取，请刷新页面。')
    }
    if(!response.ok){
      const error=new Error(result?.error||'操作失败，请刷新后重试。')
      if(response.status===403)error.token=true
      throw error
    }
    return result
  }
  function validDate(value){
    if(!value)return true
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false
    const [year,month,day]=value.split('-').map(Number)
    const date=new Date(Date.UTC(year,month-1,day))
    return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day
  }
  function tagsValue(value){
    if(Array.isArray(value))return value.map(tag=>typeof tag==='string'?tag.trim():'').filter(Boolean)
    return typeof value==='string'?value.split(/[,，]/).map(tag=>tag.trim()).filter(Boolean):[]
  }
  function Section({title,icon,badge,children,open:initial=false}){
    const [open,setOpen]=useState(initial)
    return h('section',{className:'section'+(open?' open':'')},
      h('button',{type:'button',className:'section-head','aria-expanded':open,onClick:()=>setOpen(!open)},
        glyph(icon),h('span',{className:'fill'},title),badge&&h('span',{className:'badge'},badge),
        h('span',{className:'chev'},glyph('ChevronDown'))),
      open&&h('div',{className:'section-body'},children))
  }
  const badge=(text,tone,key)=>h('span',{key,className:'badge'+(tone?' b-'+tone:'')},tone&&h('i',{className:'dot'}),text)
  function TokenPrompt({retry,busy}){
    const [token,setToken]=useState(readToken)
    return h('div',{className:'note n-amber',role:'alert'},
      h('strong',null,'需要访问令牌'),h('p',null,'请输入服务端配置的 ZHIYE_API_TOKEN。令牌仅在当前标签页保留。'),
      h('div',{className:'bar'},h('input',{type:'password',autoComplete:'off',className:'fill',value:token,placeholder:'X-Zhiye-Token',onChange:e=>setToken(e.target.value)}),
        h('button',{type:'button',className:'primary',disabled:busy||!token.trim(),onClick:()=>{writeToken(token.trim());retry()}},glyph('Check'),'保存令牌'),
        h('button',{type:'button',disabled:busy,onClick:()=>{setToken('');writeToken('')}},glyph('Close'),'清除')))
  }
  // ── 五个分区共用的小工具 ──
  const SYNC_PATH='/dsh-zhiye/sync'
  const partitions=[['memory','记忆','Database'],['journal','对话日志','NewChat'],['graph','关联图','Hub'],['consolidate','整理','Layers'],['doctor','体检','Inspect'],['sync','同步','RemoteConnection']]
  const mergeSize=10
  const num=(value,fallback=0)=>Number.isFinite(value)?value:fallback
  const listOf=value=>Array.isArray(value)?value:[]
  const clipText=(value,size=160)=>{const text=typeof value==='string'?value:'';return text.length>size?text.slice(0,size)+'…':text}
  const shortId=id=>typeof id==='string'&&id.length>12?id.slice(0,8)+'…':(id||'未知')
  const when=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():'时间未知'
  const stateTone=state=>state==='active'?'blue':state==='pending'?'amber':'slate'
  const ownOrigin=()=>{try{return window.location.origin||new URL(window.location.href).origin}catch{return ''}}
  function act(label,onClick,options={},icon){
    const I=iconOf(icon)
    return h('button',{type:'button',title:label,disabled:options.disabled,...options,onClick},I?h(I,{size:16,'aria-hidden':true}):null,label)
  }
  function field(label,control){return h('label',{className:'stack'},h('small',null,label),control)}
  const stat=(label,value,key,text)=>h('div',{key,className:'stat'+(text?' text':'')},h('b',null,String(value)),h('span',null,label))
  function alerts(error,notice,tokenAsk,busy,retry){
    const out=[]
    if(tokenAsk)out.push(h(TokenPrompt,{key:'token',busy,retry}))
    if(notice)out.push(h('p',{key:'notice',className:'note n-blue','aria-live':'polite'},notice))
    if(error)out.push(h('p',{key:'error',className:'note n-rose',role:'alert'},error))
    return out.length?out:null
  }
  function Pager({page,total,size=pageSize,onPage,disabled}){
    if(total<=size)return null
    const pages=Math.max(1,Math.ceil(total/size))
    return h('footer',{className:'bar'},
      act('上一页',()=>onPage(page-1),{disabled:disabled||page<=0},'ChevronLeft'),
      h('small',null,(page+1)+' / '+pages+' 页 · '+total+' 条'),
      act('下一页',()=>onPage(page+1),{disabled:disabled||page+1>=pages},'ChevronRight'))
  }
  // 请求返回前组件可能已卸载，或已被更新的请求取代：只让最后一次结果落地。
  function useLatest(){
    const seq=useRef(0),alive=useRef(true)
    useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
    return {next:()=>++seq.current,current:ticket=>alive.current&&ticket===seq.current}
  }
  // 关联图与整理方案只带编号；每个编号用一次 list 把正文取回来。
  async function fetchRows(send,ids){
    const found={}
    await Promise.all([...new Set(ids.filter(id=>typeof id==='string'&&id))].slice(0,48).map(async id=>{
      try{
        const data=await send({action:'list',state:'all',memoryId:id})
        const row=listOf(data?.rows)[0]
        if(row&&typeof row.id==='string')found[row.id]=row
      }catch{}
    }))
    return found
  }
  function useRowTexts(send,ids){
    const cache=useRef({}),[,bump]=useState(0),guard=useLatest()
    const key=ids.join('\u0000')
    useEffect(()=>{
      const missing=[...new Set(key.split('\u0000'))].filter(id=>id&&!cache.current[id]).slice(0,48)
      if(!missing.length)return
      const ticket=guard.next()
      fetchRows(send,missing).then(found=>{
        if(!guard.current(ticket))return
        cache.current={...cache.current,...found}
        bump(value=>value+1)
      })
    },[key])
    return cache.current
  }
  // 同步走 /dsh-zhiye/sync；本机与远端用同一套请求头。
  async function postSync(url,body,token,own){
    const headers={'Content-Type':'application/json','X-Zhiye':'1'}
    if(token)headers['X-Zhiye-Token']=token
    let response
    try{response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body)})}
    catch{throw new Error(own?'无法连接本机同步接口，请刷新后重试。':'无法连接远端：地址不可达，或浏览器拦截了跨域请求。')}
    let result
    try{result=await response.json()}catch{}
    if(!response.ok){
      const error=new Error(result?.error||('同步接口返回 '+response.status+'。'))
      if(own&&response.status===403)error.token=true
      if(!own)error.remote=true
      throw error
    }
    return result
  }
  function endpoint(raw,here){
    const text=typeof raw==='string'?raw.trim():''
    if(!text)throw new Error('请填写同步地址。')
    let parsed
    try{parsed=new URL(text,here||'http://localhost/')}catch{throw new Error('同步地址格式不正确。')}
    if(parsed.protocol!=='https:'&&parsed.protocol!=='http:')throw new Error('同步地址必须使用 https（本机回环地址可用 http）。')
    if(parsed.protocol==='http:'&&!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(parsed.hostname))throw new Error('同步地址必须使用 https（本机回环地址可用 http）。')
    if(parsed.pathname==='/')parsed.pathname=SYNC_PATH
    return {href:parsed.href,origin:parsed.origin}
  }
  function Conflicts({items}){
    const list=listOf(items)
    if(!list.length)return null
    return h('div',{className:'stack'},
      list.slice(0,20).map((item,index)=>h('div',{key:(item?.id||'')+'-'+index,className:'note n-amber'},
        h('strong',null,'冲突 · '+shortId(item?.id)),
        h('p',null,item?.reason||'需要人工核对。'),
        h('small',null,'保留 '+(item?.kept||'未知')+' · 未写入 '+(item?.dropped||'未知')))),
      list.length>20&&h('small',{key:'more'},'另有 '+(list.length-20)+' 条冲突未显示。'))
  }
  function Applied({title,applied}){
    if(!applied||typeof applied!=='object')return null
    const conflicts=listOf(applied.conflicts)
    return h('div',{className:'box stack'},
      h('strong',null,title),
      h('div',{className:'bar badge-row'},
        badge('新增 '+num(applied.added),'blue','added'),badge('更新 '+num(applied.updated),'indigo','updated'),
        badge('日志会话 '+num(applied.journalSessions),null,'journal'),badge('冲突 '+conflicts.length,conflicts.length?'amber':'slate','conflicts')),
      h(Conflicts,{items:conflicts}))
  }

  // ── 对话日志 ──
  function JournalPanel({send}){
    const [sessions,setSessions]=useState([])
    const [current,setCurrent]=useState(null)
    const [hits,setHits]=useState(null)
    const [query,setQuery]=useState('')
    const [summary,setSummary]=useState('')
    const [shown,setShown]=useState(40)
    const [asking,setAsking]=useState(false)
    const [error,fault]=useState(''),[notice,setNotice]=useState('')
    const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[tokenAsk,setTokenAsk]=useState(false)
    const [reload,setReload]=useState(0)
    const list=useLatest(),detail=useLatest()
    const fail=e=>{fault(e.message);if(e.token)setTokenAsk(true)}
    const refresh=()=>{setTokenAsk(false);fault('');setReload(value=>value+1)}
    useEffect(()=>{
      const ticket=list.next()
      ;(async()=>{
        setLoading(true)
        try{
          const data=await send({action:'journal-sessions',limit:50})
          if(!list.current(ticket))return
          setSessions(listOf(data?.sessions).filter(s=>s&&typeof s.id==='string'))
          fault('');setTokenAsk(false)
        }catch(e){if(list.current(ticket))fail(e)}
        finally{if(list.current(ticket))setLoading(false)}
      })()
    },[reload])
    async function open(id){
      const ticket=detail.next()
      setBusy(true);fault('');setNotice('')
      try{
        const data=await send({action:'journal-session',id})
        if(!detail.current(ticket))return
        const session=data&&typeof data.session==='object'?data.session:null
        setCurrent(session);setSummary(typeof session?.summary==='string'?session.summary:'')
        setShown(40);setAsking(false)
        if(!session)fault('没有这个会话的记录。')
      }catch(e){if(detail.current(ticket))fail(e)}
      finally{if(detail.current(ticket))setBusy(false)}
    }
    async function runSearch(){
      const text=query.trim()
      if(!text){fault('请输入要查找的关键词。');return}
      const ticket=detail.next()
      setBusy(true);fault('');setNotice('')
      try{
        const data=await send({action:'journal-search',query:text,limit:50})
        if(!detail.current(ticket))return
        setHits(listOf(data?.hits).filter(hit=>hit&&typeof hit==='object'))
      }catch(e){if(detail.current(ticket))fail(e)}
      finally{if(detail.current(ticket))setBusy(false)}
    }
    async function saveSummary(){
      const text=summary.trim()
      if(!current)return
      if(!text||text.length>1200){fault('摘要需为 1 至 1200 字。');return}
      const ticket=detail.next(),id=current.id
      setBusy(true);fault('');setNotice('')
      try{
        const data=await send({action:'journal-summarize',id,summary:text})
        if(!detail.current(ticket))return
        const saved=typeof data?.summary==='string'?data.summary:text
        setCurrent(old=>old&&old.id===id?{...old,summary:saved,summarizedAt:new Date().toISOString()}:old)
        setSessions(old=>old.map(s=>s.id===id?{...s,hasSummary:true}:s))
        setNotice('摘要已写入。')
      }catch(e){if(detail.current(ticket))fail(e)}
      finally{if(detail.current(ticket))setBusy(false)}
    }
    async function clearAll(){
      const ticket=detail.next()
      setBusy(true);fault('');setNotice('')
      try{
        const data=await send({action:'journal-clear',confirm:true})
        if(!detail.current(ticket))return
        setSessions([]);setCurrent(null);setHits(null);setSummary('');setAsking(false)
        setNotice('已清空对话日志：删除 '+num(data?.removedSessions)+' 个会话、'+num(data?.removedTurns)+' 条消息。')
      }catch(e){if(detail.current(ticket))fail(e)}
      finally{if(detail.current(ticket))setBusy(false)}
    }
    const turns=listOf(current?.turns)
    const visible=turns.slice(-shown)
    const roleBadge=(role,key)=>badge(role==='user'?'用户':role==='assistant'?'助手':'未知',role==='user'?'indigo':'blue',key)
    const sessionRow=s=>h('button',{key:s.id,type:'button','aria-pressed':current?.id===s.id,disabled:busy,onClick:()=>open(s.id)},
      glyph('NewChat'),h('span',{className:'fill'},'会话 '+shortId(s.id)),
      badge(num(s.turnCount)+' 条消息','indigo','count'),s.hasSummary&&badge('有摘要','blue','sum'),
      h('span',{className:'time'},when(s.updated)))
    const hitRow=(hit,index)=>h('div',{key:(hit.sessionId||'')+'-'+(hit.t||'')+'-'+index,className:'msg '+(hit.role==='user'?'from-user':'from-assistant')},
      h('div',{className:'bar badge-row'},roleBadge(hit.role,'role'),badge('会话 '+shortId(hit.sessionId),null,'sid'),
        h('small',null,'第 '+(num(hit.turn)+1)+' 轮'),h('span',{className:'time'},when(hit.t))),
      h('p',{className:'zy-text'},clipText(hit.text,300)),
      h('div',{className:'bar'},act('查看所在会话',()=>open(hit.sessionId),{disabled:busy},'Eye')))
    return h('div',{className:'stack'},
      h('header',{className:'bar head'},
        h('div',{className:'head-title'},h('h2',null,'对话日志'),h('p',{className:'sub-title'},'原始对话全量留底，可按关键词翻查；它永不当作事实')),
        act('刷新',refresh,{},'Refresh'),
        act('清空日志',()=>setAsking(true),{className:'danger',disabled:busy||!sessions.length},'Trash')),
      alerts(error,notice,tokenAsk,busy,refresh),
      asking&&h('div',{key:'ask',className:'note n-rose',role:'alert'},
        h('strong',null,'确认清空当前项目的全部对话日志？'),
        h('p',null,'将删除 '+sessions.length+' 个会话的全部原始消息，删除后无法恢复；已经提炼出的记忆不受影响。'),
        h('div',{className:'bar'},act('确认清空',clearAll,{className:'danger',disabled:busy},'Trash'),act('取消',()=>setAsking(false),{disabled:busy},'Close'))),
      h('div',{className:'box stack'},
        h('div',{className:'search'},
          h('span',{className:'lead'},glyph('Search')),
          h('input',{type:'search','aria-label':'搜索对话日志',placeholder:'按关键词翻查以前的聊天记录',maxLength:120,value:query,
            onChange:e=>setQuery(e.target.value),onKeyDown:e=>{if(e.key==='Enter')runSearch()}}),
          query&&h('button',{type:'button',className:'clear',title:'清空搜索','aria-label':'清空搜索',onClick:()=>{setQuery('');setHits(null)}},glyph('Close'))),
        h('div',{className:'bar'},
          h('small',{className:'fill'},'多个词用空格分隔，需同时命中；最多返回 50 条。'),
          hits&&act('收起结果',()=>setHits(null),{disabled:busy},'ChevronUp'),
          act('搜索',runSearch,{className:'primary',disabled:busy||!query.trim()},'Search')),
        hits&&(hits.length?h('div',{key:'hits',className:'stack'},hits.map(hitRow)):h('p',{key:'hits',className:'empty'},h('span',{className:'big'},glyph('Search',28)),'对话记录里没有匹配的内容。'))),
      h(Section,{title:'会话列表',icon:'NewChat',badge:sessions.length?String(sessions.length):'暂无',open:true},
        loading&&!sessions.length?h('small',null,'正在载入会话…'):
        sessions.length?h('div',{className:'sub stack'},sessions.map(sessionRow)):h('small',null,'这个项目还没有对话记录。')),
      current&&h('section',{key:'current',className:'box stack','aria-label':'会话消息'},
        h('div',{className:'bar'},glyph('NewChat'),h('strong',{className:'fill'},'会话 '+shortId(current.id)),
          badge(turns.length+' 条消息','indigo','count'),h('span',{className:'time'},'最后活跃 '+when(current.updated)),
          act('关闭',()=>setCurrent(null),{disabled:busy},'Close')),
        h('div',{className:'sub stack'},h('small',null,'会话标识 · '+current.id),h('small',null,'开始于 · '+when(current.started))),
        h('div',{className:'stack'},visible.map((turn,index)=>h('div',{key:(turn.t||'')+'-'+index,className:'msg '+(turn.role==='user'?'from-user':'from-assistant')},
          h('div',{className:'bar badge-row'},roleBadge(turn.role,'role'),h('small',null,'第 '+(num(turn.turn)+1)+' 轮'),h('span',{className:'time'},when(turn.t))),
          h('p',{className:'zy-text'},turn.text)))),
        turns.length>shown&&act('显示更早的 '+(turns.length-shown)+' 条',()=>setShown(value=>value+40),{key:'earlier',disabled:busy},'ChevronUp'),
        current.summary?h('div',{className:'note n-indigo'},h('strong',null,'摘要'),h('p',null,current.summary),current.summarizedAt&&h('small',null,'写入于 '+when(current.summarizedAt))):h('small',null,'这个会话还没有摘要。'),
        h('label',{className:'stack'},h('small',null,'写入摘要（1 至 1200 字）'),
          h('textarea',{rows:3,maxLength:1200,placeholder:'用一两句话概括这次会话',value:summary,onChange:e=>setSummary(e.target.value)})),
        h('div',{className:'bar'},h('small',{className:'fill'},summary.length+' / 1200'),
          act('写入摘要',saveSummary,{className:'primary',disabled:busy||!summary.trim()},'Save'))))
  }

  // ── 关联图 ──
  function GraphPanel({send,onLocate}){
    const [graph,setGraph]=useState(null)
    const [nodePage,setNodePage]=useState(0),[edgePage,setEdgePage]=useState(0)
    const [track,setTrack]=useState('all'),[minWeight,setMinWeight]=useState('all')
    const [error,fault]=useState('')
    const [loading,setLoading]=useState(true),[tokenAsk,setTokenAsk]=useState(false)
    const [reload,setReload]=useState(0)
    const guard=useLatest()
    const fail=e=>{fault(e.message);if(e.token)setTokenAsk(true)}
    const refresh=()=>{setTokenAsk(false);fault('');setReload(value=>value+1)}
    useEffect(()=>{
      const ticket=guard.next()
      ;(async()=>{
        setLoading(true)
        try{
          const data=await send({action:'graph'})
          if(!guard.current(ticket))return
          setGraph(data&&Array.isArray(data.nodes)&&Array.isArray(data.edges)?data:{nodes:[],edges:[]})
          setNodePage(0);setEdgePage(0);fault('');setTokenAsk(false)
        }catch(e){if(guard.current(ticket))fail(e)}
        finally{if(guard.current(ticket))setLoading(false)}
      })()
    },[reload])
    const nodes=listOf(graph?.nodes).filter(node=>node&&typeof node.id==='string')
    const edges=listOf(graph?.edges).filter(edge=>edge&&typeof edge.from==='string'&&typeof edge.to==='string')
    const picked=nodes.filter(node=>track==='all'||node.track===track)
      .sort((a,b)=>num(b.weight)-num(a.weight)||(a.id<b.id?-1:a.id>b.id?1:0))
    const links=edges.filter(edge=>minWeight==='all'||num(edge.weight)>=Number(minWeight))
    const nodeSlice=picked.slice(nodePage*pageSize,nodePage*pageSize+pageSize)
    const edgeSlice=links.slice(edgePage*pageSize,edgePage*pageSize+pageSize)
    const texts=useRowTexts(send,[...nodeSlice.map(node=>node.id),...edgeSlice.flatMap(edge=>[edge.from,edge.to])])
    const line=(id,size)=>texts[id]?clipText(texts[id].text,size):shortId(id)
    const linked=nodes.filter(node=>num(node.weight)>0).length
    const top=nodes.reduce((most,node)=>Math.max(most,num(node.weight)),0)
    const nodeRow=node=>h('div',{key:node.id,className:'row'},
      h('div',{className:'bar badge-row'},
        badge(tracks[node.track]||node.track||'未标记','indigo','track'),
        badge(labels[node.state]||node.state||'状态未知',stateTone(node.state),'state'),
        node.pin&&badge('已置顶','indigo','pin'),node.key&&badge('键 · '+node.key,null,'key'),
        badge('权重 '+num(node.weight),num(node.weight)>0?'blue':'slate','weight'),
        h('span',{className:'time'},shortId(node.id))),
      h('p',{className:'zy-text'},texts[node.id]?clipText(texts[node.id].text,160):'（正文尚未载入）'),
      listOf(node.tags).length>0&&h('div',{className:'bar badge-row'},listOf(node.tags).map((tag,index)=>h('span',{key:tag+'-'+index,className:'badge'},'# '+tag))),
      h('div',{className:'bar'},act('在记忆中查看',()=>onLocate(node.id),{},'Eye')))
    const edgeRow=edge=>h('div',{key:edge.from+'>'+edge.to,className:'row'},
      h('div',{className:'bar badge-row'},badge('权重 '+num(edge.weight),'indigo','weight'),
        listOf(edge.reasons).map((reason,index)=>badge(String(reason),null,'reason'+index))),
      h('p',{className:'zy-text'},line(edge.from,70)+' ↔ '+line(edge.to,70)),
      h('div',{className:'bar'},act('查看起点',()=>onLocate(edge.from),{},'Eye'),act('查看终点',()=>onLocate(edge.to),{},'Eye')))
    return h('div',{className:'stack'},
      h('header',{className:'bar head'},
        h('div',{className:'head-title'},h('h2',null,'关联图'),h('p',{className:'sub-title'},'同事实键、共享标签与正文重合把记忆连在一起；召回时沿这些连线扩散')),
        act('刷新',refresh,{},'Refresh')),
      alerts(error,'',tokenAsk,false,refresh),
      loading&&!graph?h('p',{key:'loading',className:'empty'},h('span',{className:'big'},glyph('Hub',28)),'正在计算关联图…'):null,
      graph&&h('div',{key:'stats',className:'stats',role:'group','aria-label':'关联图统计'},
        stat('节点',nodes.length,'nodes'),stat('连线',edges.length,'edges'),stat('有连线的节点',linked,'linked'),stat('最高权重',top,'top')),
      graph&&h('div',{key:'lists',className:'box stack'},
        h('div',{className:'grid'},
          field('节点轨道',h('select',{value:track,onChange:e=>{setTrack(e.target.value);setNodePage(0)}},
            [h('option',{key:'all',value:'all'},'全部轨道'),...Object.entries(tracks).map(([id,label])=>h('option',{key:id,value:id},label))])),
          field('连线最低权重',h('select',{value:minWeight,onChange:e=>{setMinWeight(e.target.value);setEdgePage(0)}},
            [['all','全部连线'],['3','权重 ≥ 3（共享标签）'],['6','权重 ≥ 6'],['10','权重 ≥ 10（同事实键）']].map(([id,label])=>h('option',{key:id,value:id},label))))),
        h(Section,{title:'节点',icon:'Hub',badge:String(picked.length),open:true},
          nodeSlice.length?h('div',{className:'stack'},nodeSlice.map(nodeRow)):h('small',null,'这个筛选下没有节点。'),
          h(Pager,{page:nodePage,total:picked.length,onPage:setNodePage,disabled:loading})),
        h(Section,{title:'连线',icon:'Link',badge:String(links.length),open:true},
          edgeSlice.length?h('div',{className:'stack'},edgeSlice.map(edgeRow)):h('small',null,'这个筛选下没有连线。'),
          h(Pager,{page:edgePage,total:links.length,onPage:setEdgePage,disabled:loading}))))
  }

  // ── 整理 ──
  function ConsolidatePanel({send,onChanged}){
    const [plan,setPlan]=useState(null)
    const [picked,setPicked]=useState({})
    const [days,setDays]=useState('90')
    const [result,setResult]=useState(null)
    const [mergePage,setMergePage]=useState(0)
    const [staleShown,setStaleShown]=useState(20),[conflictShown,setConflictShown]=useState(20)
    const [error,fault]=useState(''),[notice,setNotice]=useState('')
    const [busy,setBusy]=useState(false),[tokenAsk,setTokenAsk]=useState(false)
    const guard=useLatest()
    const fail=e=>{fault(e.message);if(e.token)setTokenAsk(true)}
    const merges=listOf(plan?.merges).filter(merge=>merge&&typeof merge.keep==='string')
    const stale=listOf(plan?.stale).filter(id=>typeof id==='string')
    const conflicts=listOf(plan?.conflicts).filter(item=>item&&typeof item==='object')
    const mergeSlice=merges.slice(mergePage*mergeSize,mergePage*mergeSize+mergeSize)
    const texts=useRowTexts(send,[...mergeSlice.flatMap(merge=>[merge.keep,...listOf(merge.drop)]),...stale.slice(0,staleShown),...conflicts.slice(0,conflictShown).flatMap(item=>[item.a,item.b])])
    const textOf=id=>texts[id]?clipText(texts[id].text,200):'（正文尚未载入）'
    const parseDays=()=>{const value=Number(days);return days.trim()!==''&&Number.isSafeInteger(value)&&value>=1&&value<=3650?value:null}
    const dropIds=merges.filter(merge=>picked[merge.keep]).flatMap(merge=>listOf(merge.drop).filter(id=>typeof id==='string'))
    const setAll=flag=>setPicked(flag?Object.fromEntries(merges.map(merge=>[merge.keep,true])):{})
    async function generate(){
      const staleDays=parseDays()
      if(staleDays===null){fault('未更新天数需为 1 至 3650 的整数。');return}
      const ticket=guard.next()
      setBusy(true);fault('');setNotice('')
      try{
        const data=await send({action:'consolidate-plan',staleDays})
        if(!guard.current(ticket))return
        setPlan(data);setPicked({});setResult(null);setMergePage(0);setStaleShown(20);setConflictShown(20);setTokenAsk(false)
        setNotice('方案已生成：可合并 '+listOf(data?.merges).length+' 组，建议归档 '+num(data?.stats?.duplicates)+' 条；另有 '+listOf(data?.stale).length+' 条长期未更新、'+listOf(data?.conflicts).length+' 组同 key 冲突，只报告不处理。')
      }catch(e){if(guard.current(ticket))fail(e)}
      finally{if(guard.current(ticket))setBusy(false)}
    }
    async function apply(){
      if(!dropIds.length){fault('请先勾选要执行的合并。');return}
      const staleDays=parseDays()??90
      const ticket=guard.next()
      setBusy(true);fault('');setNotice('')
      try{
        const data=await send({action:'consolidate-apply',ids:dropIds,staleDays})
        if(!guard.current(ticket))return
        const archived=listOf(data?.archived),failed=listOf(data?.failed)
        setResult({archived,failed})
        if(onChanged)onChanged()
        setNotice('已归档 '+archived.length+' 条'+(failed.length?'，'+failed.length+' 条未成功':'')+'。归档的记忆可在记忆页「已归档」里恢复。')
        const fresh=await send({action:'consolidate-plan',staleDays})
        if(!guard.current(ticket))return
        setPlan(fresh);setPicked({});setMergePage(0);setStaleShown(20);setConflictShown(20)
      }catch(e){if(guard.current(ticket))fail(e)}
      finally{if(guard.current(ticket))setBusy(false)}
    }
    const mergeRow=merge=>h('div',{key:merge.keep,className:'row'},
      h('label',{className:'switch'},h('input',{type:'checkbox',checked:!!picked[merge.keep],disabled:busy,onChange:e=>setPicked(old=>({...old,[merge.keep]:e.target.checked}))}),
        h('span',null,'归档这组里的 '+listOf(merge.drop).length+' 条')),
      h('small',null,merge.reason||'建议归档重复条目。'),
      h('div',{className:'sub stack'},
        h('div',{className:'stack'},badge('保留','blue','keep'),h('p',{className:'zy-text'},textOf(merge.keep))),
        listOf(merge.drop).map(id=>h('div',{key:id,className:'stack'},badge('归档','amber','drop'),h('p',{className:'zy-text'},textOf(id))))))
    return h('div',{className:'stack'},
      h('header',{className:'bar head'},
        h('div',{className:'head-title'},h('h2',null,'整理'),h('p',{className:'sub-title'},'合并重复、标出陈旧；只建议归档，永不产出删除动作'))),
      alerts(error,notice,tokenAsk,busy,()=>{setTokenAsk(false);fault('')}),
      h('div',{className:'box stack'},
        h('div',{className:'bar'},
          field('长期未更新天数',h('input',{type:'number',min:1,max:3650,step:1,value:days,style:{maxWidth:'150px'},onChange:e=>setDays(e.target.value)})),
          h('small',{className:'fill'},'超过这个天数没更新的已确认且未置顶记忆，会列入「长期未更新」，只报告不处理。')),
        h('div',{className:'bar'},act(plan?'重新生成方案':'生成方案',generate,{className:'primary',disabled:busy},'Refresh'),
          h('small',{className:'fill'},'方案只读当前记忆库，不会改动任何条目。'))),
      result&&h('div',{key:'result',className:'note '+(listOf(result.failed).length?'n-amber':'n-blue'),role:'status'},
        h('strong',null,'上次执行：已归档 '+listOf(result.archived).length+' 条'+(listOf(result.failed).length?'，未成功 '+listOf(result.failed).length+' 条':'')),
        listOf(result.failed).slice(0,10).map((item,index)=>h('small',{key:(item?.id||'')+'-'+index,style:{display:'block'}},shortId(item?.id)+' · '+(item?.error||'未知原因')))),
      plan&&h('div',{key:'stats',className:'stats',role:'group','aria-label':'整理方案统计'},
        stat('已扫描',num(plan.stats?.scanned),'scanned'),stat('可合并组',merges.length,'groups'),
        stat('建议归档',num(plan.stats?.duplicates),'drops'),stat('长期未更新',stale.length,'stale')),
      plan&&h(Section,{key:'merges',title:'可合并（勾选后归档）',icon:'Layers',badge:String(merges.length),open:true},
        merges.length?[
          h('div',{key:'pick',className:'bar'},act('全选',()=>setAll(true),{disabled:busy},'Check'),act('取消全选',()=>setAll(false),{disabled:busy},'Close'),
            h('small',{className:'fill'},'已选 '+merges.filter(merge=>picked[merge.keep]).length+' 组，将归档 '+dropIds.length+' 条'),
            act('执行归档',apply,{className:'primary',disabled:busy||!dropIds.length},'Archive')),
          h('div',{key:'rows',className:'stack'},mergeSlice.map(mergeRow)),
          h(Pager,{key:'pager',page:mergePage,total:merges.length,size:mergeSize,onPage:setMergePage,disabled:busy})
        ]:h('small',null,'没有可合并的重复记忆。')),
      plan&&h(Section,{key:'stale',title:'长期未更新（只报告）',icon:'Clock',badge:String(stale.length)},
        stale.length?[
          h('div',{key:'rows',className:'stack'},stale.slice(0,staleShown).map(id=>h('div',{key:id,className:'row'},
            h('p',{className:'zy-text'},textOf(id)),h('small',null,'ID · '+id)))),
          stale.length>staleShown&&act('显示更多',()=>setStaleShown(value=>value+20),{key:'more'},'ChevronDown')
        ]:h('small',null,'没有长期未更新的记忆。')),
      plan&&h(Section,{key:'conflicts',title:'同 key 冲突（需人工核对）',icon:'WarningTriangle',badge:String(conflicts.length)},
        conflicts.length?[
          h('div',{key:'rows',className:'stack'},conflicts.slice(0,conflictShown).map((item,index)=>h('div',{key:(item.a||'')+'>'+(item.b||'')+'-'+index,className:'row'},
            h('small',null,item.reason||'同 key 但正文不同。'),
            h('p',{className:'zy-text'},textOf(item.a)),h('p',{className:'zy-text'},textOf(item.b))))),
          conflicts.length>conflictShown&&act('显示更多',()=>setConflictShown(value=>value+20),{key:'more'},'ChevronDown')
        ]:h('small',null,'没有同 key 冲突。')))
  }

  // ── 体检 ──
  function DoctorPanel({send}){
    const [report,setReport]=useState(null)
    const [error,fault]=useState('')
    const [loading,setLoading]=useState(true),[tokenAsk,setTokenAsk]=useState(false)
    const [reload,setReload]=useState(0)
    const guard=useLatest()
    const fail=e=>{fault(e.message);if(e.token)setTokenAsk(true)}
    const refresh=()=>{setTokenAsk(false);fault('');setReload(value=>value+1)}
    useEffect(()=>{
      const ticket=guard.next()
      ;(async()=>{
        setLoading(true)
        try{
          const data=await send({action:'doctor'})
          if(!guard.current(ticket))return
          setReport(data&&Array.isArray(data.checks)?data:{ok:false,checks:[],stats:{}})
          fault('');setTokenAsk(false)
        }catch(e){if(guard.current(ticket))fail(e)}
        finally{if(guard.current(ticket))setLoading(false)}
      })()
    },[reload])
    const checks=listOf(report?.checks)
    const stats=report&&typeof report.stats==='object'&&report.stats?report.stats:{}
    const levels={ok:'正常',warn:'提醒',bad:'异常'},tones={ok:'blue',warn:'amber',bad:'rose'}
    const locks={none:'无残留',active:'写入中',residual:'有残留',blocked:'被阻塞',unchecked:'未确认'}
    const cells=[
      ['记忆总数',num(stats.rows),'rows'],['待确认',num(stats.pending),'pending'],['已确认',num(stats.active),'active'],['已归档',num(stats.archived),'archived'],
      ['过期未处理',num(stats.expired),'expired'],['置顶',num(stats.pinned),'pinned'],['事实键',num(stats.keys),'keys'],['同 key 多值',num(stats.multiKeyGroups)+' 组','multi'],
      ['疑似重复',num(stats.duplicateGroups)+' 组','dups'],['长期未更新',num(stats.stale),'stale'],
      ['日志体积',Number.isFinite(stats.journalBytes)?(stats.journalBytes/1048576).toFixed(2)+' MB':'未提供','bytes',true],
      ['日志会话',num(stats.journalSessions),'sessions'],['日志消息',num(stats.journalTurns),'turns'],
      ['锁状态',locks[stats.lock]||stats.lock||'未知','lock',true],['关闭的自动项',num(stats.autoOff),'autoOff'],['版本',stats.version||'缺失','version',true]]
    const warn=checks.filter(item=>item?.level==='warn').length,bad=checks.filter(item=>item?.level==='bad').length
    return h('div',{className:'stack'},
      h('header',{className:'bar head'},
        h('div',{className:'head-title'},h('h2',null,'体检'),h('p',{className:'sub-title'},'只读检查，不改动任何数据')),
        act('重新体检',refresh,{},'Refresh')),
      alerts(error,'',tokenAsk,false,refresh),
      loading&&!report?h('p',{key:'loading',className:'empty'},h('span',{className:'big'},glyph('Inspect',28)),'正在体检…'):null,
      report&&h('div',{key:'summary',className:'bar badge-row'},
        badge(bad?'有 '+bad+' 项异常':warn?'有 '+warn+' 项提醒':'全部正常',bad?'rose':warn?'amber':'blue','summary'),
        badge('共 '+checks.length+' 项检查',null,'count'),h('span',{className:'time'},when(stats.at))),
      report&&h('div',{key:'stats',className:'stats',role:'group','aria-label':'体检统计'},cells.map(([label,value,key,text])=>stat(label,value,key,text))),
      report&&h('div',{key:'checks',className:'stack'},checks.map((item,index)=>h('article',{key:item?.id||index,className:'stack'},
        h('div',{className:'bar'},h('strong',{className:'fill'},(index+1)+'. '+(item?.title||item?.id||'检查项')),
          badge(levels[item?.level]||item?.level||'未知',tones[item?.level]||'slate','level')),
        h('p',null,item?.detail||'（没有说明）')))))
  }

  // ── 同步 ──
  function SyncPanel({onChanged}){
    const [url,setUrl]=useState(()=>{const origin=ownOrigin();return origin?origin+SYNC_PATH:''})
    const [token,setToken]=useState('')
    const [result,setResult]=useState(null)
    const [error,fault]=useState(''),[notice,setNotice]=useState('')
    const [busy,setBusy]=useState(false),[tokenAsk,setTokenAsk]=useState(false),[last,setLast]=useState('')
    const guard=useLatest()
    const here=ownOrigin()
    async function run(kind){
      let to
      try{to=endpoint(url,here)}catch(e){fault(e.message);return}
      const ticket=guard.next()
      setLast(kind);setBusy(true);fault('');setNotice('');setTokenAsk(false);setResult(null)
      try{
        const data=await postSync(SYNC_PATH,{action:'sync-relay',direction:kind,url:to.href,token:token.trim()},readToken(),true)
        if(!guard.current(ticket))return
        if(kind==='push'){
          setResult({kind:'push',sent:num(data?.sent),accepted:num(data?.accepted),conflicts:listOf(data?.conflicts)})
          setNotice('推送完成。')
        }else{
          setResult({kind:'pull',added:num(data?.added),updated:num(data?.updated),conflicts:listOf(data?.conflicts),sessions:num(data?.journalSessions)})
          setNotice('拉取完成。')
        }
        if(typeof onChanged==='function')onChanged()
      }catch(e){fault(e.message);if(e.token)setTokenAsk(true)}finally{setBusy(false)}
    }
    return h('div',{className:'stack'},
      h('header',{className:'bar head'},
        h('div',{className:'head-title'},h('h2',null,'同步'),h('p',{className:'sub-title'},'与另一台主机的记忆和对话日志互相并入；只合并，不删除'))),
      alerts(error,notice,tokenAsk,busy,()=>{setTokenAsk(false);fault('');if(last)run(last)}),
      h('div',{className:'box stack'},
        h('div',{className:'grid'},
          field('另一台主机',h('input',{type:'url',inputMode:'url',placeholder:'https://主机:端口/dsh-zhiye/sync',value:url,onChange:e=>setUrl(e.target.value)})),
          field('远端令牌（可选）',h('input',{type:'password',autoComplete:'off',placeholder:'远端的 X-Zhiye-Token',value:token,onChange:e=>setToken(e.target.value)}))),
        h('small',null,'由本机服务端代为请求远端，浏览器不直接跨域；令牌只在这一次请求里使用。远端设置了 ZHIYE_API_TOKEN 时才需要填。'),
        h('div',{className:'bar'},
          act('拉取远端',()=>run('pull'),{className:'main',disabled:busy||!url.trim()},'Download'),
          act('推送到远端',()=>run('push'),{disabled:busy||!url.trim()},'Upload')),
        result&&h('div',{className:'box stack'},
          h('div',{className:'bar badge-row'},
            badge(result.kind==='push'?'推送':'拉取','indigo','kind'),
            result.sent!==undefined&&badge('发出 '+result.sent,null,'sent'),
            result.accepted!==undefined&&badge('已接受 '+result.accepted,'blue','accepted'),
            result.added!==undefined&&badge('新增 '+result.added,'blue','added'),
            result.updated!==undefined&&badge('更新 '+result.updated,null,'updated'),
            result.sessions!==undefined&&badge('日志会话 '+result.sessions,null,'sessions')),
          listOf(result.conflicts).length?h('div',{className:'stack'},h('small',null,'冲突（未自动覆盖）'),h('div',{className:'sub stack'},listOf(result.conflicts).slice(0,8).map((c,i)=>h('small',{key:c?.id||i},(c?.id||'')+' '+(c?.reason||''))))):null)))
  }

  async function request(sessionId,params){
    const headers={'Content-Type':'application/json','X-Zhiye':'1'}
    const token=readToken()
    if(token)headers['X-Zhiye-Token']=token
    const response=await fetch('/dsh-zhiye/api',{method:'POST',headers,body:JSON.stringify({...params,...(sessionId?{sessionId}:{}),...(params&&params.cwd?{cwd:params.cwd}:{})})})
    let result
    try{result=await response.json()}catch{throw new Error('服务器返回的数据无法读取，请刷新页面。')}
    if(!response.ok){
      const error=new Error(result?.error||'操作失败，请刷新后重试。')
      if(response.status===403)error.token=true
      throw error
    }
    return result
  }

  function MemoryPanel({sessionId,cwd}){
    // One place that knows the scope: a conversation tab passes its session id,
    // the Settings page passes a workspace path instead.
    const send=(params)=>request(sessionId,{...params,...(cwd?{cwd}:{})})
    const [filter,setFilter]=useState({...defaults})
    const [data,setData]=useState(null),[draft,setDraft]=useState(null)
    const [error,fault]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true)
    const [reload,setReload]=useState(0),[importTrack,setImportTrack]=useState('project')
    const [importFile,setImportFile]=useState(null)
    const [verifying,setVerifying]=useState(''),[basis,setBasis]=useState('')
    const [tokenAsk,setTokenAsk]=useState(false)
    const importRef=useRef(null)
    const seq=useRef(0)
    const setFilterField=(patch)=>{setNotice('');setFilter(old=>({...old,memoryId:undefined,...patch}))}
    const dateError=!validDate(filter.since)?'开始日期格式无效，请使用 YYYY-MM-DD。':!validDate(filter.until)?'结束日期格式无效，请使用 YYYY-MM-DD。':filter.since&&filter.until&&filter.since>filter.until?'开始日期不可晚于结束日期。':''
    const report=e=>{fault(e.message);if(e.token)setTokenAsk(true)}
    useEffect(()=>{
      const ticket=++seq.current
      if(dateError){setLoading(false);return ()=>{seq.current++}}
      async function load(){
        setLoading(true)
        try{
          const next=await send({action:'list',...filter})
          if(ticket===seq.current){setData(next);fault('');setTokenAsk(false)}
        }catch(e){if(ticket===seq.current){setData(null);report(e)}}
        finally{if(ticket===seq.current)setLoading(false)}
      }
      const timer=setTimeout(load,filter.query?180:0)
      return ()=>{clearTimeout(timer);seq.current++}
    },[sessionId,filter,reload])
    function scrollTop(){
      const panel=document.getElementById('zy-'+sessionId)
      if(cwd)panel?.scrollIntoView({block:'start'})
      else panel?.scrollTo(0,0)
    }
    function beginNew(){
      setNotice('');fault('');setVerifying('')
      setDraft({text:'',track:'project',branch:'',key:'',tags:[],expires:''})
      scrollTop()
    }
    function beginEdit(row){
      setNotice('');fault('');setVerifying('')
      setDraft({...row,tags:tagsValue(row.tags),key:row.key||'',expires:row.expires||'',branch:row.branch||''})
      scrollTop()
    }
    function payloadFor(form){
      const tags=tagsValue(form.tags)
      const expires=typeof form.expires==='string'?form.expires.trim():''
      if(typeof form.text!=='string'||!form.text.trim()||form.text.trim().length>1500)throw new Error('记忆正文需为 1 至 1500 个字符。')
      if(!validDate(expires))throw new Error('到期日期无效，请使用 YYYY-MM-DD。')
      if(tags.length>12||tags.some(tag=>tag.length>32))throw new Error('标签最多 12 项，每项最多 32 个字符。')
      const payload={text:form.text.trim(),key:typeof form.key==='string'?form.key.trim():'',tags,expires}
      if(!form.id)payload.track=tracks[form.track]?form.track:'project'
      if((form.id?form.track:payload.track)==='project')payload.branch=typeof form.branch==='string'?form.branch.trim():''
      return payload
    }
    async function change(action,row={},fields={}){
      if(action==='delete'&&!window.confirm('永久删除这条归档记忆？此操作不可撤销。'))return
      if(action==='replace'&&!window.confirm('确认替换这条冲突记录？旧记录会自动归档，当前记忆会作为新确认记录入库。\n\n旧记录预览：\n'+(row.conflict||'（暂无冲突预览）')))return
      if(action==='rollback'&&!window.confirm('确认将当前记忆退回到版本 '+fields.version+'？回退后的条目将重新进入待确认。'))return
      setBusy(true);fault('');setNotice('');seq.current++
      try{
        const result=await send({action,id:row.id,rev:row.rev,...fields,confirm:action==='delete'})
        const isSave=action==='edit'||action==='propose'
        if(isSave)setDraft(null)
        setVerifying('');setBasis('')
        setNotice(action==='replace'?'替换完成：旧记录已归档，新记录已确认。':action==='rollback'?'已退回所选版本，等待确认。':action==='delete'?'归档记录已永久删除。':action==='archive'?'记忆已归档。':action==='pin'?'置顶状态已更新。':action==='approve'?'记忆已确认。':action==='restore'?'已恢复为待确认。':action==='verify'?'已标记为已验证。':action==='doubt'?'已撤销验证，标记为存疑。':isSave?'已保存并提交审核。':'操作已完成。')
        if(isSave)setFilter({...defaults,state:'pending',track:result.row?.track||row.track||'all',memoryId:result.row?.id||row.id})
        else if(filter.memoryId&&['approve','replace','archive','restore','delete','rollback'].includes(action))setFilter({...defaults})
        setReload(value=>value+1)
      }catch(e){report(e)}finally{setBusy(false)}
    }
    async function saveSettings(field,value){
      setBusy(true);fault('');setNotice('')
      try{
        const saved=await send({action:'settings',[field]:value})
        setData(old=>old?{...old,capture:saved.capture??old.capture,autoRecall:saved.autoRecall??old.autoRecall,[field]:saved[field]??value}:old)
        setNotice('设置已保存。')
      }catch(e){report(e)}finally{setBusy(false)}
    }
    async function importMarkdown(){
      if(!importFile)return fault('请先选择 Markdown 文件。')
      setBusy(true);fault('');setNotice('')
      try{
        const markdown=await importFile.text()
        if(markdown.length>100000)throw new Error('Markdown 文件超过 100000 个字符，请拆分后导入。')
        if(!markdown.trim())throw new Error('所选文件为空。')
        const result=await send({action:'import',markdown,track:tracks[importTrack]?importTrack:'project'})
        setNotice('导入完成：新增 '+(Number(result.added)||0)+' 条，跳过 '+(Number(result.skipped)||0)+' 条。')
        setImportFile(null)
        if(importRef.current)importRef.current.value=''
        setReload(value=>value+1)
      }catch(e){report(e)}finally{setBusy(false)}
    }
    async function exportMarkdown(){
      setBusy(true);fault('');setNotice('')
      try{
        const result=await send({action:'export',...filter})
        if(typeof result.markdown!=='string')throw new Error('服务器未返回 Markdown 导出内容。')
        const blob=new Blob([result.markdown],{type:'text/markdown;charset=utf-8'})
        const url=URL.createObjectURL(blob),link=document.createElement('a')
        link.href=url;link.download='zhiye-memory.md';link.style.display='none';document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url)
        setNotice('Markdown 已导出。')
      }catch(e){report(e)}finally{setBusy(false)}
    }
    function button(label,onClick,options={},icon){
      const I=iconOf(icon)
      return h('button',{type:'button',title:label,disabled:busy,onClick,...options},I?h(I,{size:16,'aria-hidden':true}):null,label)
    }
    function field(label,control){return h('label',{className:'stack'},h('small',null,label),control)}
    function updateDraft(key,value){setDraft(old=>({...old,[key]:value}))}
    const editor=draft&&h('section',{className:'box stack','aria-label':draft.id?'编辑记忆':'新建记忆'},
      h('div',{className:'bar'},glyph('Edit'),h('strong',{className:'fill'},draft.id?'编辑记忆':'新建记忆'),draft.id&&badge('轨道不可更改'),button('关闭编辑',()=>setDraft(null),{},'Close')),
      !draft.id&&field('保存到轨道',h('select',{value:draft.track||'project',onChange:e=>updateDraft('track',e.target.value)},Object.entries(tracks).filter(([key])=>!cwd||key!=='session').map(([track,label])=>h('option',{key:track,value:track},label)))),
      (draft.id?draft.track:draft.track||'project')==='project'&&field('分支（留空表示全部）',h('input',{type:'text',maxLength:120,placeholder:'当前分支或留空',value:draft.branch||'',onChange:e=>updateDraft('branch',e.target.value)})),
      field('事实键（可选）',h('input',{type:'text',maxLength:80,placeholder:'用于在同轨道分支中标识同一事实',value:draft.key||'',onChange:e=>updateDraft('key',e.target.value)})),
      field('记忆正文',h('textarea',{rows:4,autoFocus:true,maxLength:1500,placeholder:'清晰记录一条可验证的事实或约定',value:draft.text||'',onChange:e=>updateDraft('text',e.target.value)})),
      h('div',{className:'grid'},field('标签（逗号分隔）',h('input',{type:'text',maxLength:1000,placeholder:'架构, 部署',value:Array.isArray(draft.tags)?draft.tags.join(', '):draft.tags,onChange:e=>updateDraft('tags',e.target.value)})),field('到期日期（可选）',h('input',{type:'date',value:draft.expires||'',onChange:e=>updateDraft('expires',e.target.value)}))),
      h('div',{className:'bar'},h('small',{className:'fill'},(draft.text||'').length+' / 1500'),button('取消',()=>setDraft(null)),button(draft.id?'保存并重新审核':'创建待确认条目',()=>{
        try{const fields=payloadFor(draft);change(draft.id?'edit':'propose',draft,fields)}catch(e){fault(e.message)}
      },{className:'primary',disabled:busy||!(draft.text||'').trim()},'Check')))
    function historyPanel(row){
      const history=Array.isArray(row.history)?row.history:[]
      return h(Section,{title:'版本历史',icon:'Clock',badge:history.length?String(history.length):'暂无'},
        history.length?h('div',{className:'sub stack'},history.map((version,index)=>{
          const rev=Number(version?.rev)
          const timestamp=version?.updated?new Date(version.updated).toLocaleString():'时间未知'
          return h('div',{key:String(version?.rev??index),className:'stack'},
            h('small',null,'版本 '+(Number.isFinite(rev)?rev:'?')+' · '+(actions[version?.action]||version?.action||'更新')+' · '+timestamp+(version?.source?' · '+version.source:'')),
            h('p',null,version?.text||'（无正文）'),
            Number.isSafeInteger(rev)&&rev>0&&button('回退到版本 '+rev,()=>change('rollback',row,{version:rev}),{},'Refresh'))
        })):h('small',null,'尚无可查看的历史版本。'))
    }
    function relatedPanel(row){
      const related=Array.isArray(row.related)?row.related:[]
      return h(Section,{title:'关联记忆',icon:'Link',badge:related.length?String(related.length):'无'},
        related.length?h('div',{className:'sub stack'},related.map((item,index)=>h('button',{key:item?.id||index,type:'button',disabled:busy||!item?.id,onClick:()=>{setFilterField({...defaults,memoryId:item.id});scrollTop()}},h('span',null,item?.text||'（无正文）'),h('small',null,item?.id||'')))):h('small',null,'暂无关联条目。'))
    }
    function entry(row){
      const tags=tagsValue(row.tags)
      const stamp=row.updated&&Number.isFinite(Date.parse(row.updated))?new Date(row.updated).toLocaleString():'时间未知'
      const source=row.source||'来源未记录'
      const trackName=tracks[row.track]||row.track||'未标记'
      const trackDetail=trackName+(row.track==='project'?' · '+(row.branch||'全部分支'):'')
      const verified=row.verified==='verified'
      const summary=h('div',{className:'bar badge-row'},
        badge(trackDetail,'indigo','track'),
        badge(labels[row.state]||row.state||'状态未知',row.state==='active'?'blue':row.state==='pending'?'amber':'slate','state'),
        row.pin&&badge('置顶','indigo','pin'),
        badge(verified?'已验证':row.verified==='doubted'?'存疑':'未验证',verified?'blue':row.verified==='doubted'?'amber':'slate','verify'),
        row.expired&&badge('已过期','amber','expired'),
        row.conflict&&badge('有冲突','amber','conflict'),
        row.hits>0&&badge('重复提议 ×'+(row.hits+1),'indigo','hits'),
        h('span',{className:'time'},stamp))
      const conflict=row.conflict&&h('div',{className:'note n-amber',role:'status'},h('strong',null,'冲突条目 · 确认替换后旧记录会归档'),h('p',null,row.conflict))
      const primary=row.expired?null:row.state==='pending'&&row.conflict
        ?button('确认替换并归档旧条目',()=>change('replace',row,{conflictRev:row.conflictRev}),{className:'primary'},'Check')
        :row.state==='pending'?button('确认入库',()=>change('approve',row),{className:'primary'},'Check'):null
      const actionsBar=h('div',{className:'bar'},primary,
        row.state==='active'&&(!row.expired||verified)&&button(verified?'撤销验证':'标记已验证',()=>{
          if(verified)return change('doubt',row)
          setVerifying(row.id);setBasis('')
        },{},'Shield'),
        row.state==='active'&&(!row.expired||row.pin)&&button(row.pin?'取消置顶':'置顶',()=>change('pin',row),{},'Pin'),
        row.state!=='archived'&&button('编辑',()=>beginEdit(row),{},'Edit'),
        row.state==='archived'?button('恢复待确认',()=>change('restore',row),{},'Unarchive'):button('归档',()=>change('archive',row),{},'Archive'),
        row.state==='archived'&&button('永久删除',()=>change('delete',row),{className:'danger'},'Trash'))
      const verifyBox=row.state==='active'&&!row.expired&&!verified&&verifying===row.id&&h('div',{className:'verify-box'},
        h('input',{type:'text',maxLength:200,autoFocus:true,placeholder:'验证依据（可选）：例如 curl 实测返回 200',value:basis,onChange:e=>setBasis(e.target.value)}),
        button('确认已验证',()=>change('verify',row,{basis:basis.trim()}),{className:'primary'},'Check'),
        button('取消',()=>{setVerifying('');setBasis('')},{},'Close'))
      return h('article',{key:row.id,className:'stack'+(row.pin?' pinned':'')},
        summary,
        row.key&&h('div',{className:'zy-key'},'键 · '+row.key),
        h('p',{className:'zy-text'},row.text||'（无正文）'),
        tags.length>0&&h('div',{className:'bar badge-row'},tags.map((tag,index)=>h('span',{key:tag+'-'+index,className:'badge'},'# '+tag))),
        row.expires&&h('small',null,'到期 · '+row.expires),
        row.reason&&h('small',null,'命中原因 · '+row.reason),
        verified&&h('small',null,'验证依据 · '+(row.basis||'未填写')+(row.checked?' · '+new Date(row.checked).toLocaleString():'')),
        row.expired&&row.state!=='archived'&&h('small',null,'已过期，请编辑并更新或清除到期日期。'),
        conflict,
        verifyBox,
        h(Section,{title:'来源与记录信息',icon:'Info'},
          h('div',{className:'sub stack'},h('small',null,'来源 · '+source),h('small',null,'轨道 · '+trackDetail),h('small',null,'ID · '+(row.id||'未知')+' · 版本 · '+(row.rev??'未知')),row.session&&h('small',null,'会话 · '+row.session))),
        historyPanel(row),relatedPanel(row),actionsBar)
    }
    const rows=Array.isArray(data?.rows)?data.rows:[]
    const page=Number.isSafeInteger(data?.page)?data.page:0
    const total=Number.isFinite(data?.total)?data.total:rows.length
    const counts=data?.counts||{}
    const maxPage=Math.max(1,Math.ceil(total/pageSize))
    const activeFilters=[filter.track!=='all',filter.issue!=='all',!!filter.since,!!filter.until].filter(Boolean).length
    return h('div',{className:'zy-panel',id:'zy-'+sessionId},h('main',null,
      h('header',{className:'bar head'},
        h('div',{className:'head-title'},h('h2',null,'知页记忆'),h('p',{className:'sub-title'},'多轨事实库 · 可检索、复核与追溯')),
        button('刷新',()=>{fault('');setReload(value=>value+1)},{},'Refresh'),
        !draft&&button('新建记忆',beginNew,{className:'primary'},'Plus')),
      h('div',{className:'bar'},badge('分支 · '+(data?.branch||'未标记'),'indigo','branch'),h('span',{className:'path fill'},data?.cwd||'')),
      editor,
      tokenAsk&&h(TokenPrompt,{busy,retry:()=>{setTokenAsk(false);fault('');setReload(value=>value+1)}}),
      h('div',{className:'stats',role:'group','aria-label':'按状态筛选'},
        Object.entries(labels).map(([state,label])=>h('button',{key:state,type:'button',className:'stat','aria-pressed':state===filter.state,onClick:()=>setFilterField({state,page:0})},
          h('b',null,String(counts[state]??0)),h('span',null,h('i',{className:'dot d-'+tones[state]}),label)))),
      h('div',{className:'box stack'},
        filter.memoryId&&h('div',{className:'bar'},h('small',{className:'fill'},'定位 ID · '+filter.memoryId),button('清除定位',()=>setFilterField(defaults),{},'Close')),
        h('div',{className:'search'},
          h('span',{className:'lead'},glyph('Search')),
          h('input',{type:'search','aria-label':'搜索记忆',placeholder:'搜索正文、事实键、标签和来源',maxLength:120,value:filter.query,onChange:e=>setFilterField({query:e.target.value,page:0})}),
          filter.query&&h('button',{type:'button',className:'clear',title:'清空搜索','aria-label':'清空搜索',onClick:()=>setFilterField({query:'',page:0})},glyph('Close'))),
        h(Section,{title:'更多筛选',icon:'SlidersTwo',badge:activeFilters?String(activeFilters):''},
          h('div',{className:'grid'},
            field('轨道',h('select',{value:filter.track,onChange:e=>setFilterField({track:e.target.value,page:0})},[h('option',{key:'all',value:'all'},'全部轨道'),...Object.entries(tracks).filter(([key])=>!cwd||key!=='session').map(([track,label])=>h('option',{key:track,value:track},label))])),
            field('状态',h('select',{value:filter.state,onChange:e=>setFilterField({state:e.target.value,page:0})},Object.entries(labels).map(([state,label])=>h('option',{key:state,value:state},label)))),
            field('问题标记',h('select',{value:filter.issue,onChange:e=>setFilterField({issue:e.target.value,page:0})},Object.entries(issues).map(([issue,label])=>h('option',{key:issue,value:issue},label)))),
            field('开始日期',h('input',{type:'date',value:filter.since,onChange:e=>setFilterField({since:e.target.value,page:0})})),
            field('结束日期',h('input',{type:'date',value:filter.until,onChange:e=>setFilterField({until:e.target.value,page:0})}))),
          dateError&&h('small',{role:'alert'},dateError))),
      h(Section,{title:'自动采集与自动召回',icon:'Settings'},
        h('div',{className:'bar'},
          h('label',{className:'switch'},h('input',{type:'checkbox',checked:data?.capture===true,disabled:busy||!data,onChange:e=>saveSettings('capture',e.target.checked)}),h('span',null,'允许自动采集')),
          h('label',{className:'switch'},h('input',{type:'checkbox',checked:data?.autoRecall===true,disabled:busy||!data,onChange:e=>saveSettings('autoRecall',e.target.checked)}),h('span',null,'允许自动召回')),
          h('label',{className:'switch'},h('input',{type:'checkbox',checked:data?.autoAccept===true,disabled:busy||!data,onChange:e=>saveSettings('autoAccept',e.target.checked)}),h('span',null,'AI 自主入库'))),
        h('small',null,'关闭任一项即可停用对应行为。开启「AI 自主入库」后，AI 提议与消息自动提议直接生效，不再逐条等你确认；同一事实键已有确认值时仍留在待确认，由你核对替换。')),
      h(Section,{title:'Markdown 导入与导出',icon:'Download'},
        h('div',{className:'bar'},h('input',{ref:importRef,type:'file',accept:'.md,.markdown,text/markdown,text/plain','aria-label':'选择 Markdown 文件',disabled:busy,onChange:e=>setImportFile(e.target.files?.[0]||null)}),h('small',null,importFile?importFile.name+' · '+(importFile.size||0)+' 字节':'选择本地 Markdown 文件（上限 100000 字符）')),
        h('div',{className:'bar'},field('导入到轨道',h('select',{value:importTrack,disabled:busy,onChange:e=>setImportTrack(e.target.value)},Object.entries(tracks).filter(([key])=>!cwd||key!=='session').map(([track,label])=>h('option',{key:track,value:track},label)))),
          button('导入所选文件',importMarkdown,{className:'primary',disabled:busy||!importFile},'Upload'),
          button('导出筛选结果',exportMarkdown,{disabled:busy},'Download'))),
      notice&&h('p',{className:'note n-blue','aria-live':'polite'},notice),error&&h('p',{className:'note n-rose',role:'alert'},error),
      data&&h('div',{className:'bar'},h('small',{className:'fill'},loading?'正在更新…':'找到 '+total+' 条记忆'),h('small',null,(page+1)+' / '+maxPage+' 页')),
      dateError?null:loading&&!data&&!error?h('p',{className:'empty'},h('span',{className:'big'},glyph('Database',28)),'正在载入记忆…'):null,
      !loading&&error&&!data?null:data&&(rows.length?rows.map(entry):h('p',{className:'empty box'},h('span',{className:'big'},glyph('Search',28)),filter.query?'没有匹配的记忆。':'此筛选下暂无记忆。')),
      data&&total>pageSize&&h('footer',{className:'bar'},button('上一页',()=>setFilterField({page:Math.max(0,page-1)}),{disabled:busy||page===0},'ChevronLeft'),h('small',null,(page+1)+' / '+maxPage+' 页 · '+total+' 条'),button('下一页',()=>setFilterField({page:page+1}),{disabled:busy||page+1>=maxPage},'ChevronRight'))))
  }

  function SettingsSection(){
    const [projects,setProjects]=useState(null)
    const [picked,setPicked]=useState(null)
    const [err,fault]=useState(null),[reload,setReload]=useState(0)
    useEffect(()=>{
      let alive=true
      ;(async()=>{
        try{
          const data=await request('',{action:'projects'})
          if(!alive)return
          setProjects(data.projects||[]);if(data.projects?.length===1)setPicked(data.projects[0].cwd)
        }catch(e){if(alive)fault(e)}
      })()
      return ()=>{alive=false}
    },[reload])
    if(err) return h('div',{className:'zy-panel'},h('main',null,
      h('div',{className:'bar'},h('h2',{className:'fill'},'知页记忆')),
      h('p',{className:'note n-rose',role:'alert'},err.message||'无法连接服务器，请刷新重试。'),
      err.token&&h(TokenPrompt,{retry:()=>{fault(null);setReload(value=>value+1)}})))
    if(projects===null) return h('div',{className:'zy-panel'},h('main',null,h('p',{className:'empty'},h('span',{className:'big'},glyph('Database',28)),'正在载入…')))
    if(picked) return h('div',null,
      h('div',{className:'zy-panel',style:{height:'auto',flexShrink:0}},h('main',{style:{paddingBottom:'6px'}},
        h('div',{className:'bar'},h('span',{className:'path fill'},'库 · '+picked),
          h('button',{type:'button',onClick:()=>setPicked(null)},'切换项目')))),
      h(MemoryPanel,{key:picked,sessionId:'',cwd:picked}))
    if(!projects.length) return h('div',{className:'zy-panel'},h('main',null,
      h('div',{className:'bar'},h('h2',{className:'fill'},'知页记忆')),
      h('p',{className:'empty'},h('span',{className:'big'},glyph('Database',28)),'还没有任何项目记忆库。'),
      h('p',null,h('small',null,'在任意对话里打开「知页」页签新建一条记忆，这个项目就会出现在这里。'))))
    return h('div',{className:'zy-panel'},h('main',null,
      h('div',{className:'bar head'},h('h2',{className:'fill'},'知页记忆'),badge(projects.length+' 个记忆库','indigo','count')),
      h('p',null,h('small',null,'选择要给哪个项目查看和审核记忆。也可以直接从对话右侧抽屉的「知页」页签进入。')),
      h('div',{className:'stack'},projects.map(pr=>h('button',{
        key:pr.cwd,type:'button',className:'box bar',style:{textAlign:'left',justifyContent:'flex-start',padding:'12px'},
        onClick:()=>setPicked(pr.cwd)
      },glyph('FolderOpen'),h('span',{className:'fill',style:{overflowWrap:'anywhere'}},pr.cwd),
        h('small',null,'打开记忆库'))))))
  }
  function Root({sessionId,cwd}){
    const [tab,setTab]=useState('memory')
    const [locate,setLocate]=useState('')
    const [bump,setBump]=useState(0)
    const send=(params)=>request(sessionId,{...params,...(cwd?{cwd}:{})})
    const onChanged=()=>setBump(value=>value+1)
    const body=tab==='memory'?h(MemoryPanel,{key:sessionId+':'+locate,sessionId,cwd})
      :tab==='journal'?h(JournalPanel,{key:'j'+bump,send})
      :tab==='graph'?h(GraphPanel,{key:'g'+bump,send,onLocate:(id)=>{setLocate(id||'');setTab('memory')}})
      :tab==='consolidate'?h(ConsolidatePanel,{key:'c'+bump,send,onChanged})
      :tab==='doctor'?h(DoctorPanel,{key:'d'+bump,send})
      :h(SyncPanel,{key:'s'+bump,onChanged})
    return h('div',{className:'zy-panel'},
      h('style',null,style),
      h('main',null,
        h('nav',{className:'tabs',role:'tablist','aria-label':'知页分区'},
          partitions.map(([id,label,icon])=>h('button',{
            key:id,type:'button',role:'tab','aria-selected':tab===id,
            className:'tab'+(tab===id?' on':''),onClick:()=>{setLocate('');setTab(id)}
          },glyph(icon,14),label))),
        body))
  }

  // 设置页「知页记忆」入口是否注册。Web 宿主需要网页管理界面（关联图、合并建议、
  // Markdown 导入导出、备份），此处关闭：设置页不再出现「知页记忆」一行。
  // 手机上仍有原生面板（输入框胶囊 + 对话详情页签），功能不受影响。
  const WEB_SETTINGS_ENABLED = false
  return {inject:['slots'],apply(ctx){
    ctx.effect(()=>ctx.slots.inject('conversation.view',()=>ctx.slots.register({
      name:'conversation.view',id:'dsh-zhiye-library',label:()=> '知页',order:25
    },props=>h(Root,{key:props.sessionId,sessionId:props.sessionId}))), 'zhiye: tab')
    // 设置页「知页记忆」入口：手机上有原生面板（输入框上方胶囊 + 对话详情页签），
    // 这个 Web 设置项在手机上重复，默认不注册。需要 Web 管理界面（图谱、合并建议、
    // Markdown 导入导出、备份）时，把下面的 ZHIYE_WEB_SETTINGS 改回 true 即可恢复。
    if (WEB_SETTINGS_ENABLED) ctx.effect(()=>ctx.slots.inject('settings.section',()=>ctx.slots.register({
      name:'settings.section',id:'dsh-zhiye',order:5,label:()=> '知页记忆'
    },()=>h('div',{className:'zy-settings'},h(SettingsSection,null)))), 'zhiye: settings section')
    if (WEB_SETTINGS_ENABLED) ctx.effect(()=>ctx.slots.inject('settings.section.icon',()=>ctx.slots.register({
      name:'settings.section.icon',id:'dsh-zhiye'
    },(owner={})=>{
      const I=iconOf('Database')||iconOf('Book')
      return I?h(I,{size:owner.size??16}):h('span',{'aria-hidden':true},'知')
    })), 'zhiye: settings icon')
  }}
}})
