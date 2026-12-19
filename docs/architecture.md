# 架构

本文写给维护者：模块怎么分、数据怎么落盘、一次提示是怎么拼出来的。设计动机见 [DESIGN.md](../DESIGN.md)，接口细节见 [api.md](api.md)，数据边界见 [privacy.md](privacy.md)。

## 1. 定位与边界

知页是 DSH 的本地记忆插件：纯 Node 内置模块、ESM、零第三方依赖、无构建。面向可信的个人主机。

- 不做向量检索，不调用任何外部服务。
- 不做多用户隔离，不做加密存储。
- 不把全部记忆每轮塞进上下文：平时只给摘要索引，靠本轮线索唤起详情（见第 8 节）。

## 2. 数据流

```
会话事件 ──capture.js──► journal.js（对话日志）
                    └──► store.change（用户消息自动提议）

面板 / 工具 / HTTP ──► store.js ──► disk.js（锁 → 校验 → 临时文件 → 原子替换）

每轮提示 ──index.js──► store.view ──► recall.buildContext ──► 系统提示
                              └──► graph.spread（联想补充）
                              └──► store.touch（命中强化）

扩展模块 ──工具 / HTTP──► skills.js / todo.js / prompts.js / governance.js
```

扩展模块平时不参与提示注入；只有模型调用工具或界面调用 HTTP 动作时才读写。治理在 HTTP 写动作成功后追加台账，`governance=true` 时在写之前先按角色判定。

## 3. 模块

| 文件 | 职责 | 落盘 |
|---|---|---|
| `lib/disk.js` | 分区名校验、库格式校验、读缓存、进程锁、原子写 | 是 |
| `lib/store.js` | 记忆的增删改查、审核、冲突、置顶预算、强化、Markdown 导入 | 是 |
| `lib/rank.js` | 词法检索与打分、相关记忆 | 否 |
| `lib/recall.js` | 线索提取、唤起、warmth、提示块组装 | 否 |
| `lib/capture.js` | 会话事件 → 对话日志 + 自动提议 | 间接 |
| `lib/journal.js` | 对话日志与会话摘要 | 是（独立文件） |
| `lib/graph.js` | 记忆关联图 | 否 |
| `lib/consolidate.js` | 整理：合并重复、标记陈旧（只建议归档） | 通过 store |
| `lib/doctor.js` | 体检（只读） | 否 |
| `lib/sync.js` | 多主机同步的导出、校验、合并、pull／push | 是 |
| `lib/governance.js` | 扩展：角色与限权判定、显式授权、审计台账、HMAC-SHA256 写入凭据 | 是（`<root>/governance/`） |
| `lib/skills.js` | 扩展：经验技能，按线索给候选、记录使用次数 | 是（`skills.json`） |
| `lib/todo.js` | 扩展：意图待办，跨会话保留 | 是（`todo.json`） |
| `lib/prompts.js` | 扩展：提示词模板，可版本化与回退 | 是（`prompts.json`） |
| `lib/backup.js` | 备份、校验、原子恢复；也可当命令行 | 是 |
| `lib/index.js` | 宿主接线：工具、HTTP 接口、提示注入 | 否 |
| `lib/client.js` | Web 界面 | 否 |
| `lib/mobile.js` | dsh-Go 原生界面 | 否 |

四个扩展模块（治理、经验技能、待办、提示词模板）已接入 `lib/index.js` 的工具与 HTTP 接口，但**没有接入 Web 与手机界面**；构造与只读调用不碰磁盘，只有显式调用才读写各自的文件。

仓库根目录下与 `lib/` 同名的旧 JS 是历史遗留，不在 `package.json` 的 `files` 里，不会被打包或加载。

## 4. 磁盘布局

库目录是 `$DSH_HOME/zhiye`，`DSH_HOME` 默认 `~/.dsh`。目录权限 0700，文件权限 0600。

| 名称 | 内容 |
|---|---|
| `shared.json` | 全局（global）与用户（user）两条跨项目轨道 |
| `<sha256(cwd)>.json` | 一个项目的分区：`rows`、`settings`、`cwd` |
| `<sha256(cwd)>.journal.json` | 该项目的对话日志 |
| `.writing/` | 写入锁目录，内含唯一持有标记 `owner-<pid>-<uuid>` |
| `.writing-XXXXXX/` | 取锁过程中的临时目录，取到后原子改名为 `.writing` |
| `skills.json` | 经验技能，单文件 32 MB、最多 2000 条 |
| `todo.json` | 意图待办，单文件 32 MB、最多 5000 条 |
| `prompts.json` | 提示词模板，单文件 32 MB、最多 500 条、每个模板保留最近 10 版 |
| `governance/key` | 审计密钥，32 字节随机数（hex），用于 HMAC-SHA256 |
| `governance/<sha256(cwd)>.roles.json` | 该项目的角色表与显式授权 |
| `governance/<sha256(cwd)>.audit.json` | 该项目的审计台账，条目按哈希链串起 |
| `<name>.<uuid>.tmp` | 写入时的临时文件，写完 `rename` 覆盖正式文件 |

`cwd` 是 `fs.realpathSync` 之后的绝对路径，所以子目录是不同项目，符号链接不改变归属。

备份文件（格式 `zhiye-backup-v1`）必须放在库目录之外；同步包（格式 `zhiye-sync-v1`）只在显式调用同步时产生。备份只包含 `shared.json` 与 `<sha256(cwd)>.json` 记忆分区；同步在此基础上多带对话日志。经验技能、待办、提示词模板与治理台账**都不在备份与同步范围内**。

## 5. 分区格式

```json
{
  "version": 2,
  "cwd": "/abs/path",
  "settings": { "autoRecall": true, "capture": true, "autoAccept": true, "journal": true,
                "index": true, "pinInject": false, "governance": false },
  "rows": [ { "id": "…", "track": "project", "text": "…", "state": "active", "rev": 3, "…": "…" } ]
}
```

每条记忆的字段：

| 字段 | 说明 | 上限 |
|---|---|---|
| `id` | UUID | — |
| `track` | project／daily／session／global／user | — |
| `text` | 正文 | 1500 个 UTF-16 单元 |
| `key` | 事实键，同范围同键只允许一个已确认值 | 80 |
| `tags` | 标签 | 12 个，每个 32 |
| `branch` | 仅 project 轨道，可限定当前 Git 分支 | — |
| `expires` | 有效至 `YYYY-MM-DD`（UTC 当日结束） | — |
| `state` | pending／active／archived | — |
| `pin` | 置顶 | 置顶总预算 2400 |
| `rev` | 版本号，每次变更加一 | — |
| `source`、`session`、`created`、`updated` | 来源、首次记录的会话、时间 | — |
| `history` | 变更前版本 | 12 |
| `verified`、`basis`、`checked` | 核实状态、依据、时间 | 依据 200 |
| `gist` | 一句话摘要 | 120 |
| `links` | 手工关联的记忆 ID | 20 条，每条 64 |
| `hits`、`lastSeen` | 被召回次数与最近一次 | — |

读取与写入都会跑 `disk.validate`：任何一项不符就抛 `Notice`，调用方拿不到半份数据，也不会覆盖原文件。设置只接受七个布尔键（`SETTING_KEYS`：`autoRecall`、`capture`、`autoAccept`、`journal`、`index`、`pinInject`、`governance`）；默认值见 `store.js` 的 `defaults`：前五个开，`pinInject` 与 `governance` 关。每个分区最多 10000 条，含归档。

`version: 1`（0.1.0 的格式）读到时在内存里升级：每条补上 `track: 'project'`、`branch`、`key`、`tags`、`expires`、`history`，设置置空；下一次写入落成 version 2。

## 6. 写入路径

```
withLock(root, fn)
  ├─ mkdir 库目录（0700）
  ├─ reap(.writing)      持有者已死或标记无效且超过 2 秒 → 清掉；持有者活着 → 立即抛「记忆库正在写入」
  ├─ mkdtemp(.writing-*) → 写 owner 标记 → rename 为 .writing
  ├─ fn()                读分区 → 改 → validate → 临时文件（flush）→ rename
  └─ 删标记 → rmdir
```

- 同步调用不等待锁：争用时直接提示稍后刷新，避免阻塞事件循环。
- 写入是「临时文件 + rename」，崩溃不会留下半份分区。
- 只删自己那一代标记，后继者目录一定非空，迟到的 `rmdir` 不会误删别人的锁。

## 7. 读取路径

`readDB` 用 `fstat` 的 `dev:ino:ctime:mtime:size` 作为缓存键：同一个文件身份只解析并校验一次，只读调用复用，写入后失效。缓存最多 64 个分区。读出的对象按调用方需要克隆（写方必须克隆，读方映射成新行）。

`store.view(cwd, sid)` 把项目分区与 `shared.json` 合并，按可见性过滤（分支限定条目只在当前分支出现，会话轨道只在本会话出现），再给每行补上 `expired` 与 `conflict`／`conflictRev`。

## 8. 提示块

`index.js` 注册 `systemPrompt.context`（名字 `zhiye:project`，顺序 65），文本由 `recall.buildContext` 组装。没有已确认记忆时返回空串。

| 块 | 内容 | 预算 |
|---|---|---|
| 置顶记忆（可选） | 仅当 `settings.pinInject === true` 时出现。已确认、未过期且置顶的条目按更新时间从新到旧，每条一行 `{id, track, text(≤600), pin: true, verify}`；标题为「知页 · 置顶记忆（已开启正文注入）」。这些条目不再进入记忆索引 | 整块 1600 字符；放不下的条目不注入，且它们同样已从摘要索引剔除，不会出现在提示里 |
| 记忆索引 | 每条一行 `{id, track, gist, pin?, verify}`，置顶优先、其次 warmth、再按更新时间；受 `settings.index` 控制，设为 `false` 时整块不出现；`pinInject` 打开时已在上面的置顶条目被剔除 | 最多 25 行、1200 字符；摘要截到 48 字符 |
| 本轮线索唤起 | 命中项带 `why`（命中了哪些线索）；默认只给摘要（≤72 字符），首条命中 ≥3 个线索、摘要里不含线索、或用户明确要细节时给正文（≤600 字符） | 整块 1200 字符，最多 4 条 |
| 上次聊到 | 上一会话的摘要（≤400 字符）与最后 3 条对话（每条 ≤160 字符） | 整块 600 字符 |
| 尾行 | 「知页共 N 条已确认记忆；用 zhiye search 找，用 zhiye read 取全文。」 | — |

线索来自本轮用户消息：中文取相邻两字、拉丁与数字取整词，去掉停用词与含虚词的组合，最多 24 个。`capture.js` 只在 `autoRecall` 开启且消息不超过 120 字时记下这条消息作为线索来源；关闭 `autoRecall` 后不再更新线索来源，因此不会有新的线索唤起，但摘要索引与接续块仍在。命中规则：

- 库里超过 40% 的条目都含有的线索视为噪声（长度 ≥3 的拉丁词除外）。
- 只命中一个弱线索不算命中；recall 宁可不召回，也不猜。
- 词法检索（`rank.search`）补充同义词与短语；关联图 `spread` 从前三条命中扩散，权重按边衰减。
- 排序分数 = 命中线索数 + 0.5 × warmth。

warmth = 0.6 × min(hits,10)/10 + 0.4 × max(0, 1 − 距上次使用天数/180)。被唤起的记忆会 `store.touch` 记一次 `hits` 与 `lastSeen`，同一条一小时内只记一次。

接续块只在当前会话刚开始（用户消息不超过 1 条）时出现。提示块有 5 秒缓存，键包含会话、查询、行数、最新更新时间、版本号与 `settings.index`／`settings.pinInject`，批准、置顶、编辑之后不会命中旧块。

`pinInject` 默认关闭：关闭时置顶条目在提示里仍只给摘要，正文需要 `zhiye read`。打开后 `recall.buildContext` 先输出「置顶记忆」块，每条正文截到 600 字符、整块预算 1600 字符，按更新时间从新到旧填充，放不下的条目直接略过；随后生成记忆索引时剔除**所有**置顶条目（不只是已注入的那几条），避免同一内容出现两次。代价是每轮最多多占约 1600 字符上下文；预算外没注入的置顶条目也不会出现在摘要索引里，需要时用 `zhiye search`／`zhiye read` 查。该开关没有界面入口，只能通过 HTTP 动作 `settings` 修改。

`store.snapshot`（置顶全文 + 自动召回摘录）是旧实现，仍导出并有测试，但线上提示不再使用。

## 9. 对话日志

日志与记忆分区是两种文件，读写自行实现，但同样持 `disk.withLock`、同样「临时文件 + rename」。

```json
{
  "version": 1,
  "cwd": "/abs/path",
  "sessions": {
    "<sessionId>": {
      "id": "…", "started": "…", "updated": "…", "turn": 3,
      "turns": [ { "t": "…", "role": "user", "text": "…", "turn": 1 } ],
      "summary": "", "summarizedAt": ""
    }
  }
}
```

- 只收 user／assistant；单条正文超过 4000 字截断并加「…（已截断）」。
- 写入时若文件超过 8 MB，按时间丢掉最旧的消息，直到回到上限以内。
- `autosummarize` 是抽取式：首条、最长两条、末条用户消息去重后按 600 字分配；已有摘要不覆盖。
- 读取有 64 MB 保险丝，超过即拒绝，避免把异常文件整个读进内存。
- `prune`（按会话数、消息数裁剪）只有库函数，接口与界面没有入口。

## 10. 关联图、整理、体检、同步

**关联图**（`graph.js`，纯计算）：只在已确认且未过期的条目之间建边。同事实键 10，共享标签每个 3（上限 9），正文相邻字重合每处 1（需 ≥2 处，上限 5）。为避免大库退化，扫描工作量上限 100000、边数上限 20000、每层候选 256。

**整理**（`consolidate.js`）：`plan` 只读入参，产出 `merges`（建议归档的重复项）、`stale`（长期未更新）、`conflicts`（同 key 正文不同，或相似度达标的疑似重复）。置顶条目不会被建议归档，冲突涉及的条目被冻结。`applyPlan` 逐条调用 `store.change({action:'archive'})`，带版本号校验，方案过期时记入 `failed`。永不产出删除动作。

**体检**（`doctor.js`）：只读，10 项检查，每项给出具体数字。阈值集中在 `LIMITS`：待确认超过 20 条提醒、置顶占用超过 80% 提醒、疑似重复相似度 85%（只比最近更新的 2000 条）、长期未更新 90 天、日志 6 MB 提醒／8 MB 异常。

**同步**（`sync.js`）：`exportBundle` 在锁内整库读一遍（可按 `cwd` 限定），包含日志分区；`checkBundle` 先整体校验，任何一项不符都不写本地；`mergeRows` 同 id 比 `rev`、去重键判重、事实键冲突只报告不删除；设置、经验技能、待办、提示词模板与治理台账都不参与同步。`pull`／`push` 只接受 https，带 `X-Zhiye-Token`。服务端动作在 `index.js`：`sync-pull`／`sync-push` 处理远端交换，`sync-relay` 让浏览器面板把「拉取／推送」转给本机服务端，由服务端出站请求远端，浏览器不直接跨域；令牌只在这一次请求里使用。

## 11. 扩展模块

四个扩展模块共用同一套落盘原语（`disk.withLock` 进程锁 + 临时文件 + `rename`），数据在库根目录的独立文件里；构造与只读调用不碰磁盘，只有显式调用才读写。它们已接入模型工具与 HTTP 接口，尚未接入 Web／手机界面，默认不参与提示注入。

| 模块 | 公开接口（要点） | 数据与上限 |
|---|---|---|
| 经验技能 `skills.js` | `learn`（同名再学是加固：evidence+1、来源取并集）、`list`、`get`、`match`（按线索给候选与 `why`）、`use`（uses+1）、`edit`、`archive`／`restore`、`remove`（只能删已归档）、`stats` | `skills.json`：最多 2000 条，单文件 32 MB；每条名称 ≤60、标题 ≤120、场景 ≤300、步骤 ≤12 条（每条 ≤300）、线索 ≤12（每条 ≤32）、来源 ≤20 |
| 意图待办 `todo.js` | `add`（同项目同文本的未完成项合并、hits+1）、`get`、`list`、`done`／`cancel`／`reopen`、`edit`、`remove`、`prune`、`stats` | `todo.json`：最多 5000 条，单文件 32 MB；正文 ≤500、备注 ≤1000、截止日期 `YYYY-MM-DD`、优先级 high／normal／low |
| 提示词模板 `prompts.js` | `save`（按名称，内容有变才升版）、`edit`、`get`、`list`、`versions`、`rollback`（回退也存成新版本）、`enable`／`disable`、`remove`、`render`（只替换调用方给出的 `{{变量}}`，不求值）、`stats` | `prompts.json`：最多 500 个模板，单文件 32 MB；内容 ≤8000，每模板保留最近 10 个版本 |
| 治理 `governance.js` | `roles`、`grants`、`can`、`authorize`、`grant`／`revoke`、`record`、`audit`、`exportAudit`、`verifyProof`、`verifyChain` | `governance/`：`key`（32 字节 HMAC 密钥）与每个项目的 `.roles.json`、`.audit.json`；角色表最多 1000 条授权，台账默认最多 5000 条（可配到 100000） |

治理的角色是 owner／admin／member／guest，动作词表与 `store.change` 一一对应（read、propose、edit、rollback、link、pin、approve、replace、verify、doubt、archive、restore、delete）外加 grant／revoke／audit。全局与用户轨的写入需要 owner 或该轨道的显式授权。台账每条记录序号、时间、操作者自报身份、角色、动作、轨道、条目、版本、依据、前序证明与 HMAC 证明；超过容量时丢最旧一条并保留锚点，链仍可核对。**治理不做认证**；`governance=false` 时只记录，`true` 时才在 HTTP 写动作前按角色拒绝。它不在备份与同步范围内。

## 12. 宿主接线

`lib/index.js` 导出 `name = 'dsh-zhiye'`、`inject = ['agents','tools','systemPrompt']`，在 `apply(ctx)` 里：

| 注入 | 做什么 |
|---|---|
| `ctx.tools.register` | 注册模型工具 `zhiye`：`search`、`read`、`propose`、`journal`、`doctor`、`skill`、`todo` |
| `ctx.inject(['systemPrompt'])` | 注册提示块（第 8 节） |
| `ctx.inject(['webServer'])` | 注册前缀 `/dsh-zhiye`，处理 `/dsh-zhiye/api` 与 `/dsh-zhiye/sync`；动作覆盖记忆、日志、整理、体检、同步中继、经验技能、待办、提示词模板与治理 |
| `ctx.inject(['dshGo'])` | 注册手机原生面板与入口 |
| `ctx.on('session/event')` | `capture.attach`：记录对话、自动提议、回合末自动摘要 |

`capture.attach` 跳过子代理会话（`origin === 'subagent'` 或 `delegationDepth > 0`）与非真人来源的消息。宿主没有 `ctx.on` 时返回空函数，不影响其余部分。

HTTP 写动作成功后调用 `governed(cwd, sessionId, action, track, row)`：`governance=false` 时只追加台账（失败只记一条 warning，不阻断写入）；`governance=true` 时先 `gov.authorize`，拒绝则不写。**模型工具与手机面板的写入不经过这个钩子**，因此治理强制只覆盖 HTTP 写动作。

## 13. 界面层

- **Web**（`client.js`）：注入会话页签「知页」与设置分区「知页记忆」。面板内分六个分区：记忆、对话日志、关联图、整理、体检、同步。设置页没有会话，只能按 `cwd` 管理已有分区的项目，且不能管理会话轨道。扩展模块没有 Web 界面，只能走 HTTP 动作。
- **dsh-Go**（`mobile.js`）：清单声明输入框上方胶囊「知页」、长按消息「收进知页」、加号工具「暂存草稿」「搜知页」、面板「知页记忆」。面板里有记忆、对话日志（只读）、体检、整理，没有关联图、同步，也没有治理／经验技能／待办／提示词模板。面板按 App 能力降级：没有 `form`／`textField` 时只显示可执行的操作，没有 `toggle` 时不提供分支限定。**原生界面只在手机本机引擎（装有 dsh-Go 桥接）上出现**；手机连到没有桥接的远程主机时，没有原生面板，只能通过 App 的「在网页版打开」使用 Web 面板，模型工具结果卡片仍会出现。

## 14. 上限一览

| 项目 | 上限 |
|---|---|
| 每分区记忆数（含归档） | 10000 |
| 单条正文 / 事实键 / 标签 / 验证依据 / 摘要 | 1500 / 80 / 12×32 / 200 / 120 |
| 变更前版本 | 12 |
| 置顶预算 | 2400 字符（抬头 60，每条另加一行） |
| 检索词 | 120 字 |
| 提示：置顶块 / 索引 / 线索块 / 接续块 | 1600 / 1200 / 1200 / 600 字符 |
| 日志：单条消息 / 外部摘要 / 自动摘要 / 单文件 | 4000 / 1200 / 600 字，8 MB |
| 经验技能：条目 / 名称 / 标题 / 步骤 / 线索 / 单文件 | 2000 / 60 / 120 / 12×300 / 12×32 / 32 MB |
| 待办：条目 / 正文 / 备注 / 单文件 | 5000 / 500 / 1000 / 32 MB |
| 提示词模板：模板 / 内容 / 历史版本 / 单文件 | 500 / 8000 / 10 / 32 MB |
| 治理：授权 / 台账（默认，可配到 100000） | 1000 / 5000 |
| HTTP 请求体 | 620000 字符（同步路径 16000000） |
| 读缓存 | 64 个分区 |

这些是硬上限，不是性能承诺：小型个人库采用 JSON 全分区读取。

## 15. 取舍

- 可信分层与线索召回的取舍，见 [DESIGN.md](../DESIGN.md)。
- 每轮全量注入不采用，这是知页的核心分歧。
- 扩展模块在设计里是「默认关闭、按需开启」。`lib/governance.js`、`lib/skills.js`、`lib/todo.js`、`lib/prompts.js` 已接入 `index.js` 的模型工具与 HTTP 接口，但还没有 Web／手机界面；构造与只读调用不碰磁盘，只有显式调用才读写各自的文件。治理模块不做认证，身份由调用方自报；默认只记录，`governance=true` 时也只对 HTTP 写动作强制。

## 2.1 增量：自进化（lessons / review / growth）

- `lib/lessons.js`：`$DSH_HOME/zhiye/lessons.json`，跨会话经验教训（症状／原因／修法／规则／线索／项目或全局作用域／核实状态／使用次数），同症状再学是强化，内容变化升版本并退回未核实。`match` 按线索唤起，`use` 记使用，`verify`／`archive`／`restore`／`remove`，`suggestPromotions` 给出反复命中且已核实的可固化项。
- `lib/review.js`：`$DSH_HOME/zhiye/review.json`，每个会话 `turns`／`sinceReview`／`pendingErrors`／`corrections`／`lastReview`，以及最近 200 条反思。`attachReview` 监听 `session/event`（只认主会话）：真实用户消息计数，`tool/result` 的 `isError` 记工具失败，用户纠正文本记纠正。`due` 由 `sinceReview >= interval`（默认 6）决定，粘住到 `complete` 为止。
- `lib/growth.js`：纯函数提示块。`lessonBlock`／`skillBlock`／`journalBlock`／`todoBlock`／`reviewCue`／`selfCue` 各自带字符预算与「仅作背景参考」声明；`growthText` 组装本轮块，`autoRecall` 关闭时不召回教训／做法／日志／待办但保留自审提示；`promoteLesson` 把教训固化为做法。
- `lib/journal.js` 新增 `recall(cwd, query, {excludeSession, limit})`：按线索找历史片段，排除当前会话，只扫最近 2400 条消息，至少两个线索或一个硬词才命中。
- `lib/capture.js` 新增 `digest(text)`：从助手回复抽最多 2 条带标志的短句写入「助手回复 · 自动摘要」（每会话上限 12 条）；`autoDigest` 默认开。`textOf` 同时认 `data` 与 `data.message` 两种消息形状。
- 主入口：记忆工具 `zhiye` 新增 `lesson`／`review`／`evolve` 动作；系统提示在记忆上下文后追加成长块；Web 接口新增 lesson／reflection／review／evolve 系列；手机面板新增「经验教训」「自审」只读页。
