import {normal} from './disk.js'

// One cutting rule for the whole engine. Before this file existed, rank.js,
// recall.js and graph.js each carried a private copy, so "搜索找得到" and
// "自动召回找不到" drifted apart. Every caller now shares these helpers.
//
// 规则：汉字段切成相邻二字组合（"生图预算" → 生图/图预/预算），其他字母数字
// 串整段保留。单字在跨条比较时没有区分度，由调用方自行过滤。

export const HAN=/\p{Script=Han}+/u
const HAN_RUN=/\p{Script=Han}+/gu
const RUN=/\p{Script=Han}+|[\p{Letter}\p{Number}]+/gu
export const WORD=/[\p{Script=Latin}\p{Number}][\p{Script=Latin}\p{Number}._-]*/gu

/** 不加过滤的切词，用于索引与相似度计算。 */
export const tokenize=s=>{
  const out=[]
  for(const seq of String(s??'').match(RUN)||[]){
    if(!HAN.test(seq)||seq.length===1)out.push(seq)
    else for(let i=1;i<seq.length;i++)out.push(seq.slice(i-1,i+1))
  }
  return out
}

// 由虚词拼出的二字组合没有意义（"的电""卡是"），召回阶段直接丢弃。
const STOP=/^(?:的|了|是|在|我|你|他|她|它|这|那|有|和|就|都|而|及|与|或|把|被|让|给|请|帮|吗|呢|吧|啊|哦|嗯|什么|怎么|可以|需要|一下|一个|这个|那个|我们|你们|他们|如果|因为|所以|但是|然后|现在|今天|明天|昨天)$/
const NOISE=/[的了吗呢吧啊哦嗯是我你他她它这那在有和就都而及与或把被让给请帮什怎可需]/
const DETAIL=/具体|详细|原文|原话|怎么说|具体内容|展开|细节|完整/

export const isDetailQuery=t=>DETAIL.test(String(t??''))

/**
 * 一句话提供给记忆的线索词：中文二字组合（去虚词）+ 字母/数字词。
 * 与 tokenize 的区别是这里做停用词过滤，用于「这句话提到了什么」。
 */
export function cues(text,limit=24){
  const s=String(text||'').normalize('NFKC').toLowerCase()
  const out=[]
  // 必须用全局匹配：标点、空格、英文会把消息切成多段，只取第一段会丢掉后半句线索。
  for(const seq of s.match(HAN_RUN)||[]){
    if(seq.length===1)continue
    for(let i=1;i<seq.length;i++){
      const t=seq.slice(i-1,i+1)
      if(!STOP.test(t)&&!NOISE.test(t)&&!out.includes(t))out.push(t)
    }
  }
  for(const w of s.match(WORD)||[]){if(w.length>=2&&!STOP.test(w)&&!out.includes(w))out.push(w)}
  return out.slice(0,limit)
}

/** 只保留有区分度的检索词：去掉虚词拼出的二字组合与单字（「的电」「卡是」）。 */
export const contentOf=terms=>terms.filter(t=>!STOP.test(t)&&!NOISE.test(t))

// ── 同义词族 ───────────────────────────────────────────────────────────────
// 显式、可审计、可扩展：每个数组是一族等价说法，命中任意一个即视为同义。
// 刻意不做自动扩展——把查询扩张成"最近的记忆"会让召回跑偏且无法解释。
// 一族只放真正可以互换的说法：显存（VRAM）不是显卡，归档（archive）不是备份
// （backup），主机也不是服务器；近义但不等价的说法宁可分开，由字面匹配处理。
// 新词族直接往下加，不需要改动检索逻辑。
export const SYNONYM_GROUPS=[
  ['生图','画图','出图','绘图','配图','文生图','生成图片','图像生成','做图'],
  ['开机自启','系统启动时自动运行','开机自动启动','开机启动','自启动','自启'],
  ['数据库','database','db'],
  ['端口','port'],
  ['显卡','gpu'],
  ['显存','vram'],
  ['处理器','cpu'],
  ['备份','backup'],
  ['归档','archive'],
  ['部署','deploy','上线'],
  ['偏好','喜好'],
  ['服务器','server'],
  ['模型','model'],
  ['插件','plugin'],
  ['记忆','memory'],
  ['报错','错误','异常','err','error'],
  ['依赖','dependency','deps'],
]

const norm=x=>String(x??'').normalize('NFKC').toLowerCase()

/** 字面包含判断：纯 ASCII 词按词边界，中文按子串。 */
export const has=(s,t)=>{
  const x=String(t??''),src=String(s??'')
  // 只有纯字母数字才算"整词"，其余（含 . _ - 的标识符、中文）一律按子串，
  // 否则 postgresql 会匹配不到 postgresql.conf。
  if(!/^[a-z0-9]+$/.test(x))return src.includes(x)
  return new RegExp('(?:^|[^a-z0-9])'+x+'(?![a-z0-9])').test(src)
}

/** 一个说法命中的所有同义词族（每族是完整数组）。 */
export const groupsOf=phrase=>{
  const p=norm(phrase)
  if(!p)return []
  return SYNONYM_GROUPS.filter(g=>g.some(x=>has(p,norm(x))))
}

/** 同义词族里除自身外的其他写法，已归一化。 */
export const aliasesOf=phrase=>{
  const p=norm(phrase)
  return [...new Set(groupsOf(phrase).flat().map(norm))].filter(x=>x!==p&&!has(p,x))
}

/**
 * 把一个查询扩成「本词 + 同义词族其他成员」的检索项。
 * 返回的词按族聚拢，调用方可以按需降权。
 */
export function expand(phrase){
  const own=norm(phrase)
  return [{term:own,weight:1},...aliasesOf(phrase).map(term=>({term,weight:0.7}))]
}

export {STOP,NOISE}
