# 接口与工具

本文列出知页对外暴露的三个面：HTTP 接口、模型工具 `zhiye`、dsh-Go 原生界面。实现见 `lib/index.js`、`lib/mobile.js`、`lib/client.js`。

## 1. 环境变量

| 变量 | 作用 | 默认 |
|---|---|---|
| `DSH_HOME` | 库目录是 `$DSH_HOME/zhiye` | `~/.dsh` |
| `ZHIYE_API_TOKEN` | 设置后，HTTP 接口要求请求头 `X-Zhiye-Token` 与之相等 | 未设置（只接受未被代理改写的环回直连） |
| `ZHIYE_KIT` | 仅测试与检查器使用：指向 dsh-go 插件 kit 目录 | `$DSH_HOME/skills/dsh-go-plugin/kit` |

## 2. HTTP 接口

### 2.1 入口与信任校验

- `POST /dsh-zhiye/api`
- `POST /dsh-zhiye/sync`（同步动作；请求体上限更大）

路径比较忽略查询串与锚点。请求必须满足：

1. `Host` 头存在；带 `Origin` 时其主机名必须与 `Host` 相同；`Sec-Fetch-Site` 不能是 `cross-site`。
2. 方法是 POST，头 `X-Zhiye: 1`，`Content-Type` 以 `application/json` 开头。
3. 来源二选一：
   - 服务端设置了 `ZHIYE_API_TOKEN`：请求头 `X-Zhiye-Token` 与之相等（定长时间比较）。
   - 未设置：套接字远端地址是环回（`127.0.0.1`、`::1`、`::ffff:127.0.0.1`），且没有 `X-Forwarded-For`、`X-Real-IP`、`Forwarded` 头。

经反向代理对外提供时必须设置 `ZHIYE_API_TOKEN`，否则会被 403 拒绝。

### 2.2 请求与响应

请求体是 JSON。两种寻址方式：

- **按会话**：`{ "sessionId": "<id>", "action": "…", … }`。`sessionId` 必须是当前存在的会话，`cwd` 由会话的工作目录解析。
- **按项目**：`{ "cwd": "/abs/path", "action": "…", … }`。用于设置页：该项目必须已有记忆分区；此时不能带 `sessionId`，也不能操作 `track: "session"`。

响应是 JSON，带 `Cache-Control: no-store`。错误：

| 状态码 | 含义 |
|---|---|
| 400 | 请求格式不正确、参数被拒绝、操作不适用于当前状态（`{ "error": "中文说明" }`） |
| 403 | 来源未被信任 |
| 404 | 没有这个会话的日志 |
| 413 | 请求体超过 620000 字符（同步路径 16000000） |

业务失败一律是 400，错误文案是面向用户的中文。

### 2.3 只读动作

| 动作 | 参数 | 返回 |
|---|---|---|
| `projects` | 无 | `{ projects: [{ cwd }] }` |
| `list` | `query`、`state`、`track`、`memoryId`、`issue`（all／pinned／conflict／expired）、`since`、`until`、`page` | `{ cwd, rows, total, page, counts, …settings, branch }`。每页 12 条，每行附 `related`（最多 3 条） |
| `export` | 同 `list` 的筛选 | `{ markdown }`，首行是 `<!-- zhiye-markdown-v1 -->`，条目为 `- 正文` |
| `journal-sessions` | `limit`（默认 20，上限 100） | `{ sessions: [{ id, started, updated, turnCount, hasSummary }] }` |
| `journal-session` | `id` | `{ session }` 或 404 |
| `journal-search` | `query`、`limit`（默认 20，上限 100） | `{ hits: [{ sessionId, t, role, text, turn }] }` |
| `consolidate-plan` | `staleDays`（默认 90，上限 3650） | `{ merges: [{ keep, drop, reason, revs }], stale: [id], conflicts: [{ a, b, reason }], stats }` |
| `doctor` | 无 | `{ ok, checks: [{ id, level, title, detail }], stats }` |
| `graph` | 无 | `{ nodes: [{ id, track, state, pin, key, tags, weight }], edges: [{ from, to, weight, reasons }] }` |
| `skill-list` | `limit`（默认 50，上限 200） | `{ skills }`，只列 active |
| `todo-list` | `status`（open／done／cancelled／all，默认 open）、`project`、`limit`（默认 50，上限 200） | `{ items }` |
| `prompt-list` | `limit`（默认 50，上限 200） | `{ templates }` |
| `prompt-get` | `id` | `{ template }`，不存在时为 `null` |
| `prompt-versions` | `id` | `{ versions }`，当前版本在前、历史从新到旧 |
| `gov-roles` | 无 | `{ roles: { owner, admins, members }, grants }`，只列当前有效的显式授权 |
| `gov-audit` | `limit`（默认 50，上限 200） | `{ entries }`，最新在前 |
| `gov-verify` | `entries`（默认取最近 200 条）、`base`（前序锚点） | `{ ok, count, anchored, brokenAt, reason }` |
| `gov-export` | 无 | `{ json }`，格式 `zhiye-audit-v1`，条目正序并带锚点 |

`list` 的 `state` 取 all／pending／active／archived；`track` 取 all 或五条轨道之一。

### 2.4 写入动作

以下动作直接落到 `store.change`，来源记为「网页录入」，成功返回 `{ ok: true, row: { id, track } }`。除 `propose` 外都需要 `id` 与 `rev`（乐观并发：版本对不上就提示刷新）。

| 动作 | 额外参数 | 说明 |
|---|---|---|
| `propose` | `text`、`track`、`key`、`tags`、`expires`、`branch`、`gist` | 新建，进入待确认（网页录入不享受自动入库） |
| `edit` | 任意内容字段 | 取消置顶、回到待确认、核实作废 |
| `rollback` | `version` | 回到某个历史版本，同样回到待确认 |
| `approve` | — | 待确认 → 已确认 |
| `replace` | `conflictRev` | 与已确认事实冲突时，核对后归档旧条并确认新条 |
| `verify` | `basis`（≤200） | 标记已验证 |
| `doubt` | — | 标记存疑 |
| `link` | `links`（≤20） | 手工关联其他记忆 |
| `pin` | — | 切换置顶（受 2400 预算限制） |
| `archive` | — | 归档 |
| `restore` | — | 归档 → 待确认 |
| `delete` | `confirm: true` | 仅已归档条目可永久删除，不可撤销 |

| 其他动作 | 参数 | 返回 |
|---|---|---|
| `settings` | 七个布尔设置（`autoRecall`、`capture`、`autoAccept`、`journal`、`index`、`pinInject`、`governance`）中的任意布尔值 | `{ ok: true, …settings }` |
| `import` | `markdown`（≤100000 字符）、`track` | `{ added, skipped }`，全部进入待确认 |
| `journal-summarize` | `id`、`summary`（1–1200 字） | `{ ok: true, summary }` |
| `journal-clear` | `confirm: true` | `{ removedSessions, removedTurns }` |
| `consolidate-apply` | `ids`、`staleDays` | `{ archived: [id], failed: [{ id, error }] }`。重新生成方案，只执行你点选的条目 |

`settings` 可用的键：`autoRecall`、`capture`、`autoAccept`、`journal`、`index`、`pinInject`、`governance`，值必须是布尔。未知键会被忽略。默认值：前五个为 true，`pinInject` 与 `governance` 为 false。`pinInject` 打开后，提示块会多出一个「置顶记忆」块：已确认、未过期且置顶的条目按更新时间从新到旧，每条正文截到 600 字符，整块预算 1600 字符；这些置顶条目同时从摘要索引中剔除。关闭时置顶条目仍只给摘要。

### 2.5 扩展模块动作

以下动作写经验技能、待办、提示词模板与治理数据。它们不在备份与同步范围内；治理默认只追加台账，`governance=true` 时 HTTP 记忆写动作会先按角色判定（工具与手机面板的写入不经过治理判定）。

| 动作 | 参数 | 说明 |
|---|---|---|
| `skill-learn` | `skill: { name, title, when, steps, cues, sources }` | `{ ok, skill }`；同名再学是加固，不新建重复条目 |
| `skill-edit` | `id`、`patch` | `{ ok, skill }` |
| `skill-archive` / `skill-restore` | `id` | `{ ok, skill }` |
| `skill-remove` | `id` | `{ ok, removed }`；只能删除已归档的技能 |
| `todo-add` | `item: { text, note, project, due, priority }` | `{ ok, item }`；同项目同文本的未完成项合并、hits 加一 |
| `todo-update` | `id`、`op`（done／cancel／reopen）或 `patch` | `{ ok, item }` |
| `todo-remove` | `id` | `{ ok, removed }` |
| `prompt-save` | `template: { name, title, description, content, tags }` | `{ ok, template }`；同名且内容有变才升版 |
| `prompt-rollback` | `id`、`version` | `{ ok, template }`；回退也会存成新版本，历史不丢 |
| `prompt-toggle` | `id`、`enabled` | `{ ok, template }`；启用状态不算内容，不升版 |
| `prompt-remove` | `id` | `{ ok, removed }` |
| `gov-grant` | `grant: { actor, role, track?, by?, basis?, expires? }` | `{ ok, grant }`；`track` 为空是登记角色，`global`／`user` 是显式授权；只有 owner 能授权 |
| `gov-revoke` | `revoke: { actor, role?, track?, by?, basis? }` | `{ revoked }`；不给 role／track 时撤销该成员的全部授权，owner 不能撤销 |

治理的身份由调用方自报（`by` 缺省取当前 `sessionId`），模块不做认证。

### 2.6 同步

| 动作 | 请求体 | 返回 |
|---|---|---|
| `sync-pull` | `{ action, bundle?, cwd? }` | `{ bundle, applied }`：把请求里的 `bundle` 并入本机，再返回本机整包（可按 `cwd` 限定） |
| `sync-push` | `{ action, bundle, cwd? }` | `{ accepted, conflicts }` |
| `sync-relay` | `{ action, direction: 'pull'／'push', url, token?, cwd? }` | pull：`{ added, updated, conflicts, journalSessions }`；push：`{ sent, accepted, conflicts }` |

`sync-pull`／`sync-push` 是远端主机上的交换动作；`sync-relay` 是本机服务端的中继动作：浏览器面板把「拉取／推送」和远端地址交给本机 `/dsh-zhiye/sync`，由本机服务端出站请求远端，浏览器不直接跨域。中继的 `url` 必须是 https，`token` 只在这一个请求里使用，不落盘；远端设置了 `ZHIYE_API_TOKEN` 时才需要填。

`bundle` 格式 `zhiye-sync-v1`：`{ format, at, partitions: [{ name, data, kind? }] }`，`kind: 'journal'` 的分区是日志。整包先校验再落盘；设置不参与同步，经验技能、待办、提示词模板与治理台账也不在同步范围内。

`lib/sync.js` 的 `pull()`／`push()` 是库函数：只接受 https，发送 `X-Zhiye-Token`。仓库里没有同步命令行。同步是手动拉取／推送，只合并不删除；没有云同步，也没有多设备实时同步。


### 2.x 自进化动作（2.1 新增）

读：

| 动作 | 参数 | 返回 |
|---|---|---|
| `lesson-list` | `state`（active／archived，默认 active）、`limit`（默认 50，上限 200） | `{ lessons: [{ id, symptom, cause, fix, rule, cues, tags, project, scope, verified, state, hits, uses, … }] }` |
| `reflection-list` | `limit`（默认 20，上限 100） | `{ reflections: [{ id, t, session, topic, summary, improvement, confidence }] }` |
| `review-status` | 按会话寻址，或用 `sessionId: "local"` | `{ due, sinceReview, turns, interval, lastReview, pendingErrors, corrections }` |
| `evolve-status` | 无 | `{ lessons: stats, skills: stats, reflections: [...5], suggestions: [{ id, rule, uses }] }` |

写：

| 动作 | 参数 | 返回 |
|---|---|---|
| `lesson-save` | `lesson: { symptom, cause?, fix?, rule?, cues?, tags?, scope?, project? }`（缺省 `project` 取当前会话项目；`scope: "global"` 时项目清空） | `{ ok, lesson }` |
| `lesson-verify` | `id` | `{ ok, lesson }`（`verified: "verified"`） |
| `lesson-archive` / `lesson-restore` | `id` | `{ ok, lesson }` |
| `lesson-remove` | `id`（需先归档） | `{ ok, removed }` |
| `evolve-promote` | `id`（教训 id；把修法拆成步骤、规则作标题固化成经验做法） | `{ ok, message, skill? }` |

## 3. 模型工具 `zhiye`

模型只能调用一个工具，七个动作。提示块里的记忆索引默认只有摘要，正文需要 `read` 按 id 取；打开 `pinInject` 后只有置顶条目的正文会作为独立块注入。工具不会把整库返回。

| 动作 | 参数 | 返回（`message` 里是 JSON 文本） |
|---|---|---|
| `search` | `query`（≤120 字）、`track`、`limit` | 最多 6 条：`{ id, excerpt(≤200), track, reason, source, updated, verify, basis?, checked? }` |
| `read` | `id` | `{ id, text, source, updated, key, track, expires, verify, basis?, checked?, related }` |
| `propose` | `text`（≤1500）、`track`、`key`、`tags`、`expires`、`gist`（≤120） | 「已提交，等待用户确认：<id>」 |
| `journal` | `query`、`limit`（默认 8，上限 20） | `{ sessionId, t, role, excerpt(≤240) }` |
| `doctor` | 无 | `{ ok, checks（非 ok 项，最多 12 条）, stats }` |
| `skill` | `operation`（list／match／learn／use，默认 list）、`query`、`id`、`key`（learn 时的名称）、`text`（learn 时的做法正文：首行为标题，其余行为步骤）、`tags`（learn 时的线索）、`limit`（list 默认 10、上限 20；match 默认 5、上限 10） | list／match：`[{ id, name, title, steps(≤6), evidence, uses }]`；learn：「已记录做法：<name>（<id>）」；use：「已使用：<name>」 |
| `todo` | `operation`（list／add／done／cancel／reopen，默认 list）、`text`（add 时的内容）、`id`、`expires`（add 时作截止日期）、`limit`（list 默认 20、上限 50） | list：`[{ id, text, due, priority, project }]`；add／done／cancel／reopen 返回更新后的文字提示 |

`skill` 与 `todo` 只记录做法与待办，不审核、不删除记忆；`skill use` 只增加使用次数。提示词模板与治理没有模型工具动作，只能走 HTTP 接口。

- 只查已确认且未过期的记忆；工具不能审核、修改或删除。
- 每条结果带 `verify`：`verified` 已核对，`unverified`／`doubted` 未核实或存疑。
- 输出结构是 `{ ok, message }`；在 dsh-Go 上附带一张工具结果卡片（标题「知页记忆」，正文截到 420 字符）。

## 4. dsh-Go 原生界面

### 4.1 清单（`package.json` → `dshGo`）

| 位置 | id | 名称 |
|---|---|---|
| 输入框上方胶囊（`composer.actions`） | `inbox` | 知页 |
| 长按助手消息菜单（`message.actions`） | `collect` | 收进知页 |
| 加号工具（`composer.tools`） | `save` | 暂存草稿 |
| 加号工具（`composer.tools`） | `lookup` | 搜知页 |
| 面板（`panels`，位置 `session.tab` 与 `chat.panel`） | `library` | 知页记忆 |

`wants` 声明读取 `draft` 与 `message`。**这些入口只在手机本机引擎（装有 dsh-Go 桥接）上出现**；手机连到没有桥接的远程主机时，不显示原生面板（胶囊、消息菜单、加号工具、面板都没有），只能通过 App 的「在网页版打开」使用 Web 面板，模型工具结果卡片仍会出现。

### 4.2 面板动作

| 类别 | 动作 |
|---|---|
| 导航 | `back`、`reload`、`select`、`filter`、`track`、`clear`、`move`、`settings` |
| 表单 | `new`、`create`、`find`、`submit`、`edit`、`verify` |
| 审核 | `approve`、`replace`、`pin`、`archive`、`restore`、`delete`、`rollback`、`doubt`、`history`、`version`、`review`、`remove` |
| 设置 | `configure`（只接受 `capture` 与 `autoRecall`） |
| 对话日志（只读） | `journal`、`jfind`、`jsession`、`jmove`、`jclear` |
| 体检 | `doctor` |
| 整理 | `tidy`、`tmove`、`tidyconfirm`、`tidyapply` |

表单提交会按 `caps.components` 降级：没有 `form`／`textField` 的旧 App 只显示可执行的操作，新建、编辑、搜索、核实要到 Web 里做。表单限 4 KiB。

关联图、同步、治理、经验技能、待办与提示词模板在手机面板里都没有入口。

## 5. 命令行

```sh
node lib/backup.js backup  ./my-backup.json          # 备份（文件必须在库目录之外，不能已存在）
node lib/backup.js verify  ./my-backup.json          # 校验 SHA-256 与每个分区的格式
node lib/backup.js restore ./my-backup.json ./restored-zhiye   # 恢复到不存在的新目录
```

备份包含全部项目分区、共享分区、设置与历史，不含对话日志。校验用于发现损坏，不验证来源；只恢复可信备份。