const injected = /【知页\s*·|<system-reminder|Current runtime context|^\[dsh-ui reply\]/im
const stop = /^(?:好(?:的)?|现在|先|请)*(?:停|停止|暂停|停下|算了|取消|不用了|别继续|不要继续|到此为止|换个话题|stop|cancel)(?:吧|了)?$/i
const chat = /^(?:你好|您好|嗨|哈喽|在吗|早安|晚安|早上好|谢谢|多谢|辛苦了|再见|好的?|嗯+|哦+|哈哈+|收到|行|可以|hi|hello|thanks|ok)(?:呀|啊|啦|的)?$/i
const follow = /^(?:好的?|请|帮我|再)*(?:继续(?:做|说|执行|验证)?|接着(?:来|做|说)?|来吧|来|再来|再试|验证|检查|测试|试试|下一步|然后呢|continue|again|verify)(?:一下|一次|一遍|下)?(?:吧|啊)?$/i

const progress = /^(?:现在)?(?:进度如何|进度呢|(?:进度)?(?:咋样|怎么样)了?|(?:好|可以|(?:弄|搞|做|装|安装|重启)(?:好|完))了?(?:吗|没|没有))[呀啊呢嘛]?$/
const completed = /^(?:我)?(?:已经|已)?(?:可以|好|重启(?:完|好|完成)?|(?:弄|搞|做|装|安装)(?:好|完|完成)|打开|开启|搞定)(?:了[呀啊呢哦吧]?|啦)$/

function classify(text) {
  if (!text || injected.test(text)) return 'ignore'
  const key = text.replace(/[\s，。！？、,.!?~～…]/g, '')
  if (stop.test(key.replace(/^(?:可以|好)[了啦]/, ''))) return 'stop'
  if (progress.test(key) || completed.test(key)) return 'follow'
  if (!/[\p{L}\p{N}]/u.test(key) || chat.test(key)) return 'ignore'
  return follow.test(key) ? 'follow' : 'topic'
}

// Only an explicit follow-up opens the journal. The current turn is already appended.
export function autoQuery(text, sid, loadSession) {
  const kind = classify(text)
  if (kind === 'topic') return text
  if (kind !== 'follow' || !sid) return ''
  const session = loadSession(sid)
  if (session?.id !== sid || !Array.isArray(session.turns)) return ''
  let remaining = 6
  for (let i = session.turns.length - 1; i >= 0 && remaining; i--) {
    const turn = session.turns[i]
    if (turn?.role !== 'user' || typeof turn.text !== 'string') continue
    remaining--
    const previous = classify(turn.text)
    if (previous === 'stop') break
    if (previous === 'topic') return turn.text.trim().slice(0, 120)
  }
  return ''
}
