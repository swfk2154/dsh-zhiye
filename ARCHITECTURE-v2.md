# 知页 v2.0 模块契约（实现依据）

现状：lib/{disk,store,rank,capture,backup,index,client,mobile}.js，RC.11，39 项测试通过。
磁盘布局：~/.dsh/zhiye/ 下 shared.json（global/user 轨）+ <sha256(cwd)>.json（项目分区，rows）。
所有新模块：纯标准库、ESM、零依赖、错误用 disk.js 的 Notice/guard，文案中文、全角标点。
不得修改未分配的文件。不得写正式数据（~/.dsh/zhiye），测试只用 os.tmpdir() 下的临时目录。

## 1. lib/journal.js — 对话日志（跨会话原始记忆）

文件：~/.dsh/zhiye/<sha256(cwd)>.journal.json，独占写入用 disk.withLock(root, fn)。

    { version:1, cwd, sessions:{ [sessionId]: {
        id, started, updated, turn:number,
        turns:[{ t:ISO, role:'user'|'assistant', text:string, turn:number }],
        summary:string, summarizedAt:ISO } } }

导出 createJournal(root = home())，返回：
- append(cwd, sessionId, {role, text, turn}) — 单条 text 超 4000 字符截断并加「…（已截断）」；角色只收 user/assistant。
- session(cwd, sessionId) → 会话对象或 null（返回副本，可安全改）
- sessions(cwd, {limit=20}) → [{id, started, updated, turnCount, hasSummary}]，按 updated 倒序
- search(cwd, query, {limit=10}) → [{sessionId, t, role, text, turn}]，用 rank.js 的 search 思路做中文/英文匹配，命中才返回
- summarize(cwd, sessionId, summary) — 写入外部（AI）给的摘要，≤1200 字
- autosummarize(cwd, sessionId) — 抽取式摘要：取首条用户消息 + 最长的 2 条用户消息 + 最后一条用户消息，去重拼成 ≤600 字；已有摘要则不覆盖
- prune(cwd, {maxSessions=30, maxTurns=400}) → {removedSessions, removedTurns}，只删最旧的
- stats(cwd) → {sessions, turns, bytes, oldest, newest}
- clear(cwd) → 删除该项目的全部日志（需调用方确认后调用）
容量硬上限：单文件 > 8 MB 时 prune 到上限以下。

## 2. lib/graph.js — 记忆关联图（纯函数，不落盘）

- buildGraph(rows) → {nodes:[{id,track,state,pin,key,tags,weight}], edges:[{from,to,weight,reasons:[]}]}
  边来源：同 key（权重 10）、共享标签（每个标签 3，上限 9）、正文相邻字重合 ≥2（每处 1，上限 5）。
  只在 state==='active' 且未过期的行之间建边；rows 需已带 expired 字段。
- neighbors(graph, id, {depth=1, limit=10}) → [{id, weight, path:[ids]}]
- spread(rows, seedIds, {limit=6, depth=2}) → [{id, score, via}]  沿边扩散并衰减，供召回补充
- clusters(graph) → [[ids]]  连通分量，按大小倒序

## 3. lib/consolidate.js — 整理（睡眠）

- plan(rows, {now=Date.now(), staleDays=90, minSimilarity}) → { merges:[{keep, drop:[ids], reason}], stale:[ids], conflicts:[{a,b,reason}], stats:{scanned, duplicates, stale} }
  merges 只处理「同范围同 key 的多条已确认」或「规范化正文完全相同」；keep 取 updated 最新者。
  stale：active 且 updated 早于 staleDays 且未置顶。
  conflicts：同 key 但正文不同（已由 store 冲突机制覆盖，这里只报告）。
  永不产出删除动作，只建议归档。
- applyPlan(store, cwd, plan, {source, sid}) → {archived:[ids], failed:[{id,error}]}
  用 store.change(cwd,{action:'archive',id,rev},source,sid) 逐条归档 drop；stale 不自动归档，只返回列表。

## 4. lib/doctor.js — 体检（纯函数）

inspect({rows, journalStats, settings, lockPath, now, version}) → {ok:boolean, checks:[{id, level:'ok'|'warn'|'bad', title, detail}], stats}
必查项：待确认积压（>20 warn）、过期未处理、置顶预算占用（>80% warn）、同 key 多值、疑似重复、长期未更新（stale）、
日志体积（>6 MB warn）、锁目录残留（存在且无 owner warn）、自动入库与自动召回是否同时关闭（warn）、版本号缺失（warn）。
每项 detail 要给出具体数字或条目数，不要空话。

## 5. lib/sync.js — 多主机同步

- exportBundle({root, cwd}) → {format:'zhiye-sync-v1', at, partitions:[{name, data}]}  复用 backup.js 的读取逻辑，包含 journal 文件（kind:'journal'）
- mergeRows(current, incoming) → {rows, conflicts:[{id, kept, dropped, reason}]}
  规则：id 相同比 rev，高者胜；id 不同按现有去重键判重，重复者保留 updated 新的；冲突不删除，只报告。
- pull({url, token, cwd, fetchImpl=fetch}) → {added, updated, conflicts, journalSessions}
- push({url, token, cwd, fetchImpl=fetch}) → {sent, accepted, conflicts}
  远端协议：POST {url}（形如 https://host/dsh-zhiye/api），头 X-Zhiye-Token，body {action:'sync-pull'|'sync-push', bundle}。
  只接受 https；非 2xx 或格式不符要抛 Notice，中文说明。默认不启用，由调用方显式调用。

## 6. 集成约定（由主实现者完成，子模块不要碰）

store.js 增加 links 可选字段与 remember() 便捷方法；index.js 增加工具 zhiye 的 journal/consolidate/doctor/sync 动作与
/api 的对应 action；capture.js 记录 user 与 assistant 消息到 journal；recall 由 index.js 组装。
