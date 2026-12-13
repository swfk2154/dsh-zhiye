import {project} from './store.js'

const sensitive=/密码|密钥|验证码|口令|令牌|token|password|api[_ -]?key|secret|-----BEGIN|https?:\/\/|[A-Za-z0-9_-]{32}|\d{11}/i
const textOf=data=>{
  if(!data)return ''
  if(Array.isArray(data.content))return data.content.filter(x=>x?.type==='text').map(x=>x.text||'').join('\n').trim()
  return typeof data.text==='string'?data.text.trim():''
}
// Explicit, short, human statements worth keeping. Long or sensitive text is
// never turned into a memory; the journal keeps the conversation itself.
export function candidate(text){
  const s=text.trim()
  if(s.length>360 || /[\r\n?？]/.test(s)||sensitive.test(s))return ''
  const direct=s.match(/^(?:请|帮我|请帮我)?(?:记住|记一下|记下来|记下|牢记|remember\b)[：:，,\s]*(.+)/i)
  return direct?.[1]?.trim() || (/^(?:我偏好|我习惯|我喜欢|我不喜欢|我用的是|我的电脑|项目约定[：:]|最终决定[：:]|以后请|禁止|必须)/.test(s)?s:'')
}
export function attach(ctx,store,journal){
  const latest=new WeakMap()
  const turns=new WeakMap()
  if(typeof ctx.on!=='function')return ()=>''
  const warn=e=>{if(!/相同|正在写入/.test(String(e?.message)))ctx.logger?.warn?.('知页未能处理本次消息，请检查记忆库。')}
  ctx.on('session/event',(session,event)=>{
    if(!session?.header||session.header.origin==='subagent'||session.header.delegationDepth>0)return
    const data=event.data
    if(event.type==='user/message'){
      latest.delete(session)
      if(data?.source?.kind!=='user')return
      const text=textOf(data)
      // Sensitive text never reaches the journal, the recall cache or a memory.
      if(!text||sensitive.test(text))return
      try{
        const cwd=project({session}),cfg=store.settings(cwd),sid=session.id
        const turn=(turns.get(session)||0)+1
        turns.set(session,turn)
        if(cfg.journal!==false)journal?.append(cwd,sid,{role:'user',text,turn})
        if(cfg.autoRecall && text.length<=120)latest.set(session,{text,cwd})
        const excerpt=cfg.capture && candidate(text)
        if(excerpt)store.change(cwd,{action:'propose',text:excerpt},'用户消息 · 自动提议',sid)
      }catch(e){warn(e)}
      return
    }
    if(event.type==='assistant/message'){
      const text=textOf(data)
      if(!text||sensitive.test(text))return
      try{
        const cwd=project({session})
        if(store.settings(cwd).journal!==false)journal?.append(cwd,session.id,{role:'assistant',text,turn:turns.get(session)||0})
      }catch(e){warn(e)}
      return
    }
    if(event.type==='turn/end'){
      try{
        const cwd=project({session})
        if(store.settings(cwd).journal===false)return
        const current=journal?.session(cwd,session.id)
        if(current&&!current.summary&&current.turns.length>=6)journal.autosummarize(cwd,session.id)
      }catch(e){warn(e)}
    }
  },{global:true})
  return (session,cwd)=>latest.get(session)?.cwd===cwd?latest.get(session).text:''
}
