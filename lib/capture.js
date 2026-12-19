import {project} from './store.js'
import {normal} from './disk.js'

const sensitive=/密码|密钥|验证码|口令|令牌|token|password|api[_ -]?key|secret|-----BEGIN|https?:\/\/|[A-Za-z0-9_-]{32}|\d{11}/i
const MAX_DIGEST_PER_SESSION=12
// 助手回复里带这些标志的句子才算「值得沉淀」，其余都留在对话日志里。
const DIGEST_SIGNAL=/(?:结论|决定|约定|注意|最终|方案|端口|版本|路径|目录|命令|配置|默认|不要再|以后|必须|禁止|根因|原因|修复|解决|验证|实测|确认|要点|记住|规则|教训|发现)/
const textOf=data=>{
  if(!data)return ''
  // user/message 的 data 就是消息本身；assistant/message 与 tool/result 的
  // 消息挂在 data.message 下面。两种形状都要认，否则对话日志只剩用户那一半。
  const m=data.message&&typeof data.message==='object'?data.message:data
  if(Array.isArray(m.content))return m.content.filter(x=>x?.type==='text').map(x=>x.text||'').join('\n').trim()
  return typeof m.text==='string'?m.text.trim():''
}
// Explicit, short, human statements worth keeping. Long or sensitive text is
// never turned into a memory; the journal keeps the conversation itself.
export function candidate(text){
  const s=text.trim()
  if(s.length>360 || /[\r\n?？]/.test(s)||sensitive.test(s))return ''
  const direct=s.match(/^(?:请|帮我|请帮我)?(?:记住|记一下|记下来|记下|牢记|remember\b)[：:，,\s]*(.+)/i)
  return direct?.[1]?.trim() || (/^(?:我偏好|我习惯|我喜欢|我不喜欢|我用的是|我的电脑|项目约定[：:]|最终决定[：:]|以后请|禁止|必须)/.test(s)?s:'')
}
// 自动沉淀：从助手回复里挑出最多两条带结论/配置/规则标志的句子。
// 只收短句、跳过代码块与引用、敏感内容一律不要；抽不到就返回空数组。
export function digest(text){
  const s=String(text||'').trim()
  if(s.length<60||s.length>12000)return []
  const out=[],seen=new Set()
  let fence=false
  for(const raw of s.split(/\r?\n/)){
    const t=raw.trim()
    if(/^```/.test(t)){fence=!fence;continue}
    if(fence||!t)continue
    if(/^\s{2,}|^[#>|]|^【知页|^<|^\[dsh-ui/.test(raw))continue
    const line=t.replace(/^(?:[-*+•]|\d+[.、)])\s+/,'').trim()
    if(line.length<16||line.length>200)continue
    if(sensitive.test(line)||/[?？]$/.test(line))continue
    if(!DIGEST_SIGNAL.test(line))continue
    const key=normal(line)
    if(seen.has(key))continue
    seen.add(key);out.push(line)
    if(out.length>=2)break
  }
  return out
}

export function attach(ctx,store,journal){
  const latest=new WeakMap()
  const turns=new WeakMap()
  const digests=new Map()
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
        const cwd=project({session}),cfg=store.settings(cwd)
        if(cfg.journal!==false)journal?.append(cwd,session.id,{role:'assistant',text,turn:turns.get(session)||0})
        // 自动沉淀只在显式开启 autoDigest 时做，且每个会话有上限，避免把整库塞满。
        if(cfg.autoDigest!==false){
          const used=digests.get(session)||0
          if(used<MAX_DIGEST_PER_SESSION){
            for(const line of digest(text)){
              try{
                store.change(cwd,{action:'propose',text:line,gist:line.slice(0,80)},'助手回复 · 自动摘要',session.id)
                digests.set(session,(digests.get(session)||0)+1)
              }catch{ /* 重复或冲突的摘要跳过，不打断回合 */ }
            }
          }
          if(digests.size>200)digests.delete(digests.keys().next().value)
        }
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
