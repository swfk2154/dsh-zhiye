# 知页 · dsh-zhiye

[English](#english) · 中文

DSH 的本地记忆插件：把值得长期保留的事实、偏好、约定记下来，换会话、换项目、换设备（同一台主机上的 Web 与手机）都能接着用。纯 Node 内置模块，零第三方依赖，无构建。

当前版本 **2.0.0-rc.2（预发行，尚未打包发布）**。面向可信的个人主机：数据明文存放在本机，不提供多用户隔离、加密存储；除显式发起的同步外不联网。

> **状态**：预发行，个人自用为主。测试在 `os.tmpdir()` 临时库与模拟宿主上跑过；真实浏览器与手机 App 的验收、DSH 0.3 实机验收尚未完成（见「已知限制」）。

知页的提示注入取向是：**默认情况下每轮上下文里常驻的只有记忆摘要索引和一句话提示，不是记忆全文**；正文只在被线索唤起或模型调用 `zhiye read` 时取回。显式打开 `pinInject` 是唯一例外：置顶条目的正文会作为独立块每轮注入（默认关闭）。

## 界面

### Web（DSH 网页／桌面）

入口有两个：**设置 → 知页记忆**，或会话页签「知页」。

<p align="center">
  <img src="docs/screenshots/web-settings-zh.jpg" width="100%" alt="在 DSH 里打开 设置 → 知页记忆">
</p>

面板从上到下依次是：

1. **库与分支**——当前库路径、「切换项目」、「分支 · 未标记」标记。
2. **四个计数**——全部／待确认／已确认／已归档，点任意一个切换筛选。
3. **检索**——按正文、事实键、标签、来源搜索；「更多筛选」里收着轨道、核实状态、时间范围。
4. **自动采集与自动召回**——两个折叠开关，对应 `capture` 与 `autoRecall`。
5. **Markdown 导入与导出**——整库进出，便于迁移与备份。
6. **条目列表**——每条带轨道、分支、核实状态与时间，事实键显示在正文上方。

> 截图里那层窗口、侧栏与底部输入框属于 DSH；只有右侧深色面板是知页。

### dsh-Go 手机 App

入口是插件页签「**知页记忆**」。

<p>
  <img src="docs/screenshots/mobile-plugin-menu-zh.jpg" width="31%" alt="手机插件入口">
  <img src="docs/screenshots/mobile-panel-zh.jpg" width="31%" alt="手机记忆面板">
  <img src="docs/screenshots/mobile-semantic-model-zh.jpg" width="31%" alt="手机语义模型">
</p>

1. **插件入口**——「插件」页签下那一排胶囊里的「知页记忆」，标题旁是当前库名与条目数。
2. **记忆面板**——上半部分六格入口：记忆、对话日志、关联图、整理、体检、同步；下半部分是轨道统计、检索与「自动采集与自动召回」。
3. **语义模型**——可选把语义检索后端在本机 ONNX 与 Ollama 之间切换；切换前先验证模型，验证不通过就保留原设置。

> 手机面板显示的库路径与条目数来自手机本机引擎，和电脑上的库是两份独立数据，不会自动同步。

截图取自实际运行的面板，库内为本人项目数据；换到自己的环境时条数、路径与分支标记都会不同。

## 功能

- **记忆库**：五条轨道（项目／每日／会话／全局／用户）、事实键（同范围同键只允许一个已确认值，冲突要人核对后替换）、标签、有效期、Git 分支限定、置顶、最近 12 个变更前版本、核实状态（`verified`／`basis`／`checked`，只能由人标记）。
- **线索召回**：平时提示里只有每条记忆的一行摘要（常驻索引，最多 25 行／1200 字符）；本轮消息里出现线索（端口、显卡、某个约定）时才把相关摘要或正文带进来，并说明为什么命中；被唤起的记忆记 `hits`／`lastSeen`，越用越容易再被想起。没有线索就不召回，也不猜。默认不注入全文；只有显式打开 `pinInject` 时，置顶条目的正文才会每轮注入（见「配置项」）。
- **跨会话接续**：会话刚开始时带上一次会话的摘要和最后几轮对话。
- **对话日志**：按项目记录用户与助手的消息，可按关键词翻查；带会话摘要，单文件 8 MB 上限。
- **关联图**：按同事实键、共享标签、正文重合给记忆建边，看哪些记忆连在一起。
- **整理**：合并重复、标记长期未更新——只建议归档，永不删除。
- **体检**：10 项只读检查，每项给出具体数字。
- **同步**：与另一台主机手动拉取／推送记忆与日志；浏览器不直接跨域，由本机服务端中继 https 请求，只合并不删除，默认不启用。没有云同步，也没有多设备实时同步。
- **模型工具 `zhiye`**：`search`、`read`、`propose`、`journal`、`doctor`、`skill`、`todo`。模型只能提议、查询与记录做法／待办，不能审核或删除记忆。
- **扩展模块**（已接入模型工具与 HTTP 接口，**没有 Web／手机界面**）：治理（角色 owner／admin／member／guest、显式授权、HMAC-SHA256 哈希链审计台账）、经验技能、意图待办、提示词模板。治理默认只记录不阻断，`governance=true` 才按角色强制。

## 架构

```
会话事件 ──► capture.js ──► journal.js（对话日志）
                       └─► store.js（自动提议）
面板 / 工具 / HTTP ──► store.js ──► disk.js（进程锁 → 校验 → 临时文件 → 原子替换）
每轮提示 ──► recall.js（摘要索引 + 线索唤起 + 接续）──► 系统提示
扩展模块 ──► skills.js / todo.js / prompts.js / governance.js（工具与 HTTP 调用时读写）
```

- 库目录 `$DSH_HOME/zhiye`（默认 `~/.dsh/zhiye`）：`shared.json` 放全局与用户轨，`<sha256(cwd)>.json` 放项目记忆，`<sha256(cwd)>.journal.json` 放对话日志；扩展模块另有 `skills.json`、`todo.json`、`prompts.json` 与 `governance/`。
- 写入持进程锁（`.writing`），「临时文件 + rename」落盘；读取按文件身份缓存已校验结果。
- 检索是本地词法匹配（中英文词、中文相邻字、标签、事实键、内置同义词），可搭配本机向量召回。
- 默认每轮提示只给摘要索引和一句尾注；需要正文时模型用 `zhiye read` 取，不把整库塞进上下文。打开 `pinInject` 时例外：只额外带上置顶条目的正文块。
- 模块职责、上限与提示块预算见 [docs/architecture.md](docs/architecture.md)；设计取舍见 [DESIGN.md](DESIGN.md)。

## 安装

要求：Node.js ≥ 20；DSH 版本范围以 `package.json` 的 `engines.dsh` 为准；不需要 `npm install`。

**方式一：直接用源码目录**（在运行 DSH 的主机上）

```sh
dsh plugin --profile web add /path/to/dsh-zhiye
```

**方式二：从发行包安装到独立目录，再让 DSH 链接它**

```sh
P="${DSH_HOME:-$HOME/.dsh}/dsh-go/plugins/zhiye-2.0.0-rc.2"
npm install --prefix "$P" --offline --ignore-scripts --no-audit --no-fund ./dsh-zhiye-2.0.0-rc.2.tgz
dsh plugin --profile web add "$P/node_modules/dsh-zhiye"
```

两种方式二选一，保留源目录。不要手工重复插入 Cordis 配置。装完按宿主要求重启引擎并刷新页面。

- 2.0.0-rc.2 还没有发行包：仓库只发源码，不附 `.tgz`。需要时在本目录执行 `npm pack` 自行生成。
- 卸载：`dsh plugin --profile web remove dsh-zhiye`。只移除插件，不删除记忆库。
- 从 0.1.0 或 1.0.0-rc.x 升级不需要搬数据；步骤与注意事项见 [docs/migration.md](docs/migration.md)。
- 版本情况：声明支持 DSH 0.2.x 与 0.3.x；0.2.2-rc.5 在服务器上实装过；0.3 的 CLI 需要 Node 24.22.3 以上，**0.3 实机尚未验收**。

### 可选：本机语义检索

默认向量后端为本机 ONNX。权重与独立 Python 环境放在插件目录外。已有安装先运行 `npm run models -- status`，首次安装运行 `npm run models -- install`，再用 `npm run models -- verify` 校验。详见[离线安装与模型许可](docs/models.md)。

## Web 与 dsh-Go 双端

**Web**（DSH 网页）

- 会话页签「知页」：管理当前项目与当前会话的记忆。
- 设置 → 知页记忆：按项目切换，管理已有记忆库的项目（设置页没有会话，不能管理会话轨道）。
- 面板内六个分区：记忆、对话日志、关联图、整理、体检、同步。
- 经反向代理访问时需要令牌：接口返回 403 后，面板里会出现令牌输入框。
- 扩展模块（治理、经验技能、待办、提示词模板）没有 Web 界面，只能通过 HTTP 接口动作使用。

**dsh-Go 手机 App**

- 输入框上方的胶囊「知页」；长按助手回复「收进知页」；加号菜单里的「暂存草稿」「搜知页」；面板「知页记忆」（对话详情的插件页签或聊天面板）。
- 面板里有记忆、对话日志（只读）、体检、整理；**没有关联图、同步，也没有治理／经验技能／待办／提示词模板**。
- 旧版 App 没有原生表单时，只显示可执行的操作，新建、编辑、搜索、核实要到 Web 里做。

> **手机原生面板只在手机本机引擎上出现。** 手机连到远程服务器时，远程主机没有 dsh-Go 桥接，不显示原生面板（胶囊、消息菜单、加号工具、面板都不会出现），只能通过 App 的「在网页版打开」进入 Web 面板操作，模型工具的结果卡片仍会出现。原生界面需要目标主机装有 dsh-Go 桥接；手机本机引擎自带桥接。手机本机引擎与远程服务器是两台不同的主机，数据各自独立，不会自动同步。

## 配置项

设置按项目保存（会话页签或设置页里切换项目）。**七个布尔设置：五个默认开启，两个默认关闭。**

| 键 | 默认 | 作用 | 风险 |
|---|---|---|---|
| `capture` | 开 | 按规则把真人短消息（如「记住：…」「我偏好…」）抽成提议 | 规则是**拦截**不是脱敏；没命中敏感规则的私密内容照常记录 |
| `autoRecall` | 开 | 记录本轮用户消息作为线索来源；命中时把相关记忆的摘要或正文注入模型上下文（整块 ≤1200 字符） | 相关但过时的内容会进上下文；关闭后不再产生新线索，摘要索引与「上次聊到」仍在 |
| `autoAccept` | 开 | 来源为「AI 提议」与「用户消息 · 自动提议」的提议直接成为已确认记忆 | 模型写错的事实会进入索引与召回，要靠人核对、标记存疑或归档；同事实键已有确认值时仍留待确认，不会静默覆盖；手工录入与 Markdown 导入仍待确认 |
| `journal` | 开 | 把用户与助手的消息写入对话日志（命中敏感规则的整条不记） | 对话原文以明文落盘 |
| `index` | 开 | 常驻摘要索引（每条约一句摘要，不是全文） | 关闭后模型看不到记忆清单，只能显式用 `zhiye search` 找；线索块与「上次聊到」不受影响 |
| `pinInject` | 关 | 置顶条目是否每轮连正文一起注入：关闭时置顶条目在提示里只给摘要；打开后单独注入「置顶记忆」块，每条正文最多 600 字、整块预算 1600 字符，并把置顶条目从摘要索引中移除以避免重复 | 每轮多占最多约 1600 字符上下文；置顶很多时按更新时间从新到旧只带上能放进预算的条目，其余不会出现在提示里，需要时用 `zhiye search`／`zhiye read` 查 |
| `governance` | 关 | 治理：默认 false 只记审计台账、不阻断；true 时对 HTTP 写动作按角色与显式授权强制判定 | 默认只记录；强制只覆盖 HTTP 写动作，工具与手机面板的写入不经过治理判定；身份由调用方自报，不做认证 |

在哪里改：

- Web 设置页：自动采集（`capture`）、自动召回（`autoRecall`）、AI 自主入库（`autoAccept`）。
- 手机面板的设置页：自动提议与自动召回可切换；**「AI 自主入库」按钮在手机上不生效**。
- `journal`、`index`、`pinInject`、`governance` 在两端界面都没有入口，只能通过 HTTP 动作 `settings` 修改。

环境变量：

| 变量 | 作用 |
|---|---|
| `DSH_HOME` | 库目录是 `$DSH_HOME/zhiye`，默认 `~/.dsh` |
| `ZHIYE_API_TOKEN` | 设置后，HTTP 接口要求请求头 `X-Zhiye-Token`。经反向代理对外提供时必须设置 |

## 隐私边界

- 数据只存在本机 `$DSH_HOME/zhiye`：文件 0600、目录 0700，**明文，无加密**。
- 默认每轮进入模型上下文的记忆内容只有摘要索引（≤25 行／1200 字符）、线索唤起的摘要或正文（≤1200 字符）、上次聊到（≤600 字符）与一句尾注；**不是记忆全文**。正文要模型显式调用 `zhiye read` 才取回；工具 `search` 最多 6 条摘录。显式打开 `pinInject` 后，置顶条目正文会作为独立块进入上下文（每条 ≤600 字，整块 ≤1600 字符）。
- 扩展模块的数据（`skills.json`、`todo.json`、`prompts.json`、`governance/`）同样是本机明文；治理台账记录 HTTP 写动作的操作者自报身份、动作、轨道、条目与版本，不参与备份与同步。
- 永不自动记录：子代理的消息、插件注入的消息、命中敏感规则（密码、密钥、验证码、令牌、长随机串、链接等）的消息。规则是拦截不是脱敏，请不要把私密内容写进对话。
- 核实状态只能由人标记，AI 不能自己核实。
- 默认不联网；同步只在显式发起时进行，只接受 https，由本机服务端中继，令牌只在单次请求里使用；整包交换，只合并不删除。
- 没有云同步，没有多设备实时同步。
- 完整说明见 [docs/privacy.md](docs/privacy.md)。

## 已知限制

- 2.0.0-rc.2 是预发行：尚未打包发布，也**没有在真实浏览器、手机 App 上验收**；测试用的是临时库和模拟宿主。
- 手机面板：没有关联图与同步，也没有治理／经验技能／待办／提示词模板；「AI 自主入库」按钮不生效。
- 远程主机没有 dsh-Go 桥接时，手机不显示原生面板，只能「在网页版打开」；原生面板只在手机本机引擎上出现。
- `journal`、`index`、`pinInject`、`governance` 没有界面入口；日志裁剪 `journal.prune()` 也没有接口或界面入口。
- 扩展模块（治理、经验技能、待办、提示词模板）已接入模型工具与 HTTP 接口，但没有 Web／手机界面。治理模块不做认证：身份由调用方自报，它提供的是限权判定与可追溯的台账；默认只记录不阻断，设为 `true` 时也只对 HTTP 写动作强制，工具与手机面板的写入不经过治理判定；治理台账不在备份与同步范围。
- `pinInject` 默认关闭，打开后每轮会多占最多约 1600 字符上下文；置顶很多时按更新时间从新到旧只带上能放进预算的条目，其余置顶条目因为已被剔出摘要索引，不会出现在提示里，需要时用 `zhiye search`／`zhiye read` 查。
- 同步：只支持手动拉取／推送，需要远端为 https 且（经反向代理时）设置 `ZHIYE_API_TOKEN`；浏览器不直接跨域，由本机服务端代为请求远端。仓库没有同步命令行，`lib/sync.js` 的 `pull()`／`push()` 要自己调用。同步只包含记忆分区与对话日志，不包含设置、经验技能、待办、提示词模板与治理台账；没有云同步，也没有多设备实时同步。
- 测试脚本以 `package.json` 的 `scripts.test` 为准。Node 20 的 `node --test` 遇到列表里缺失的文件会直接中止，Node 22 与 24 只提示并继续——新增测试文件时请留意。
- dsh-go 检查器的 `--load` 需要 Node ≥ 22.15；CI 在 Node 20 上只做清单与包结构检查。GitHub 托管 runner 上通常没有检查器（它随 dsh-Go 安装分发），此时 CI 会告警并跳过这一步。
- 小型个人库采用 JSON 全分区读取；上限（每分区 10000 条等）是硬限制，不是性能承诺。
- **注入的记忆块可能被模型复述**。默认 `index: false`，每轮只注入一段约 114 字符的使用约束，不含记忆条目，模型要用就调 `zhiye search`／`zhiye read`。把 `index` 打开后每轮会塞进最多 25 条摘要（预算 1200 字符），弱模型（flash 级）有概率把这些条目原样抄进回答——这属于模型指令跟随问题，提示层写的禁止复述只能压低概率，不能根除；规避方式就是关掉 `index` 或换更强的模型。`zhiye doctor` 的「自动开关」一项会报出当前注入字符数，排障先看它。

## 路线图

- 手机面板补上关联图、同步，以及更多设置项。
- 给扩展模块补 Web／手机界面，保持治理默认只记录不阻断。
- 同步的命令行入口与更清楚的远端部署说明。
- 真机验收（Web 浏览器、手机 App）、DSH 0.3 实机验收、长期并发验收。

明确不做：每轮全量注入记忆、云同步、多设备实时同步。

## 开发与测试

```sh
npm test
export ZHIYE_KIT="${DSH_HOME:-$HOME/.dsh}/skills/dsh-go-plugin/kit"
node "$ZHIYE_KIT/bin/check.mjs" . --load --lang zh
node lib/backup.js backup ./my-backup.json
```

测试只在 `os.tmpdir()` 下建临时库，不会写 `~/.dsh/zhiye`。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 文档

- [docs/architecture.md](docs/architecture.md)：模块、磁盘布局、写入与读取路径、提示块预算
- [docs/api.md](docs/api.md)：HTTP 接口、模型工具、dsh-Go 原生界面、命令行
- [docs/privacy.md](docs/privacy.md)：存了什么、什么进上下文、什么不记、已知缺口
- [docs/migration.md](docs/migration.md)：从旧版知页、其他记忆工具迁移
- [DESIGN.md](DESIGN.md)：设计思路 · [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md)

## 许可

[MIT](LICENSE)

---

<a id="english"></a>

# Zhiye · dsh-zhiye (English)

A local memory plugin for DSH. It keeps facts, preferences and agreements worth remembering, so a new session, a new project, or another device (Web and phone on the same host) can pick up where you left off. Node built-ins only, zero third-party dependencies, no build step.

Current version: **2.0.0-rc.2 (pre-release, not packaged yet)**. Built for a trusted personal host: data is stored in plaintext on that host; there is no multi-user isolation and no encryption; nothing goes over the network except sync you start explicitly.

> **Status**: pre-release, mainly for personal use. Tests run against temporary libraries under `os.tmpdir()` and a simulated host; acceptance on a real browser and phone App, and on DSH 0.3 hardware, is still open (see Known limitations).

Zhiye's prompt-injection stance: **by default the always-present context carries only a gist index of memories and a one-line hint, not the full memory text**. Details are fetched only when a cue matches or the model calls `zhiye read`. The one exception is `pinInject` (off by default): when enabled, pinned entries' full text is injected as a separate block every turn.

## Screenshots

### Web (DSH web / desktop)

There are two entry points: **Settings → 知页记忆**, or the "知页" conversation tab.

<p align="center">
  <img src="docs/screenshots/web-settings-en.jpg" width="100%" alt="Opening Settings → Zhiye memory inside DSH">
</p>

The panel reads top to bottom:

1. **Library and branch** — current library path, project switcher, and a branch marker.
2. **Four counters** — all / pending / confirmed / archived; click one to filter.
3. **Search** — across body text, fact keys, tags and source; track, verification state and time range live under "more filters".
4. **Capture and auto-recall** — the two collapsed switches bound to `capture` and `autoRecall`.
5. **Markdown import / export** — whole-library round trip for migration and backup.
6. **Entry list** — each row carries track, branch, verification state and timestamp, with the fact key above the body.

> The window chrome, sidebar and composer in the screenshot belong to DSH; only the dark panel on the right is Zhiye.

### dsh-Go phone app

The entry point is the "**知页记忆**" plugin tab.

<p>
  <img src="docs/screenshots/mobile-plugin-menu-en.jpg" width="31%" alt="Phone plugin entry (English UI not captured; Chinese labels shown)">
  <img src="docs/screenshots/mobile-panel-en.jpg" width="31%" alt="Phone memory panel">
  <img src="docs/screenshots/mobile-semantic-model-en.jpg" width="31%" alt="Phone semantic model">
</p>

1. **Plugin entry** — "知页记忆" among the capsules on the plugin tab, with the library name and entry count beside the title.
2. **Memory panel** — six entries on top (memories, journal, graph, consolidation, doctor, sync); track counters, search and the capture / auto-recall switch below.
3. **Semantic model** — optionally switch the semantic backend between local ONNX and Ollama; the model is verified before switching, and a failed check keeps the previous setting.

> The library path and entry count shown on the phone come from the phone's own engine. It is a separate library from the desktop one; nothing syncs automatically.

Screenshots come from a running panel holding the author's own project data; counts, paths and branch markers differ in your environment.

## Features

- **Memory store**: five tracks (project / daily / session / global / user), fact keys (one confirmed value per key per scope; conflicts need a human decision before the old value is replaced), tags, expiry, Git-branch scoping, pinning, the last 12 pre-change versions, and verification status (`verified` / `basis` / `checked`, which only a human can set).
- **Cue-based recall**: the prompt normally carries one gist line per memory (the resident index, at most 25 lines / 1200 characters). Details are pulled in only when the current message offers a cue (a port, a GPU, an agreement), together with the reason it matched; recalled memories record `hits` / `lastSeen` and get easier to surface over time. No cue, no recall — it does not guess. Full text is not injected by default; only `pinInject` (see Configuration) makes pinned entries' full text appear every turn.
- **Continuity**: at the start of a session, the previous session's summary and its last few turns are included.
- **Conversation journal**: user and assistant messages per project, searchable by keyword, with session summaries and an 8 MB per-file cap.
- **Association graph**: edges from shared fact keys, shared tags and text overlap.
- **Consolidation**: merges duplicates and flags stale entries — archive suggestions only, never deletions.
- **Doctor**: 10 read-only checks, each with concrete numbers.
- **Sync**: manually pull / push memories and journals with another host; the browser does not make a cross-origin request — the local server relays the https request. Merge-only, never deletes, off by default. No cloud sync and no real-time multi-device sync.
- **Model tool `zhiye`**: `search`, `read`, `propose`, `journal`, `doctor`, `skill`, `todo`. The model can propose, query, and record practices / todos; it cannot approve or delete memories.
- **Extension modules** (wired into the model tool and HTTP API, **no Web / phone UI**): governance (owner / admin / member / guest roles, explicit grants, HMAC-SHA256 hash-chain audit ledger), experience skills, intents/todos, prompt templates. Governance only records by default; `governance=true` enforces roles.

## Architecture

```
session events ──► capture.js ──► journal.js (conversation journal)
                           └─► store.js (auto proposals)
panel / tool / HTTP ──► store.js ──► disk.js (lock → validate → temp file → atomic replace)
every prompt ──► recall.js (gist index + cued recall + continuity) ──► system prompt
extension modules ──► skills.js / todo.js / prompts.js / governance.js (read/write when called by tool or HTTP)
```

- Library directory `$DSH_HOME/zhiye` (default `~/.dsh/zhiye`): `shared.json` holds the global and user tracks, `<sha256(cwd)>.json` holds a project's memories, `<sha256(cwd)>.journal.json` holds its journal; extension modules add `skills.json`, `todo.json`, `prompts.json` and `governance/`.
- Writes take a process lock (`.writing`) and land as "temp file + rename"; reads cache validated partitions by file identity.
- Retrieval is local lexical matching (Chinese/English words, adjacent Chinese characters, tags, fact keys, built-in synonyms). Local embeddings can supplement it.
- Every prompt gets only the gist index plus a one-line footer; the model fetches details with `zhiye read` instead of receiving the whole library.
- Module responsibilities, limits and prompt budgets: [docs/architecture.md](docs/architecture.md). Design rationale: [DESIGN.md](DESIGN.md).

## Install

Requirements: Node.js ≥ 20; the DSH range declared in `package.json` (`engines.dsh`); no `npm install` needed.

**Option 1: link the source directory** (on the host that runs DSH)

```sh
dsh plugin --profile web add /path/to/dsh-zhiye
```

**Option 2: install a release tarball into its own directory, then link it**

```sh
P="${DSH_HOME:-$HOME/.dsh}/dsh-go/plugins/zhiye-2.0.0-rc.2"
npm install --prefix "$P" --offline --ignore-scripts --no-audit --no-fund ./dsh-zhiye-2.0.0-rc.2.tgz
dsh plugin --profile web add "$P/node_modules/dsh-zhiye"
```

Pick one. Keep the source directory. Do not hand-edit Cordis configuration. Restart the engine as the host requires and refresh the page.

- There is no 2.0.0-rc.2 tarball yet: the repo ships source only, no `.tgz`. Run `npm pack` in this directory to build one.
- Uninstall: `dsh plugin --profile web remove dsh-zhiye`. Removes the plugin, not the library.
- Upgrading from 0.1.0 or 1.0.0-rc.x needs no data move; see [docs/migration.md](docs/migration.md).
- Maintainer notes on versions: DSH 0.2.x and 0.3.x are declared; 0.2.2-rc.5 has been run on a server; the 0.3 CLI needs Node 24.22.3+, and **0.3 has not been verified on real hardware**.

### Optional local semantic retrieval

The default embedding backend runs ONNX locally. Weights and the isolated Python environment live outside the plugin. Run `npm run models -- status`, then `npm run models -- install` if needed and `npm run models -- verify`. See [offline installation and licensing](docs/models.md).

## Web and dsh-Go

**Web** (DSH web UI)

- Conversation tab "知页": manages memories of the current project and session.
- Settings → 知页记忆: switch between projects that already have a library (the settings page has no conversation, so session-track memories cannot be managed there).
- Six sections in the panel: memories, journal, graph, consolidation, doctor, sync.
- Behind a reverse proxy a token is required: after a 403 the panel shows a token field.
- Extension modules (governance, skills, todos, prompt templates) have no Web UI and are reachable only through HTTP actions.

**dsh-Go phone app**

- Capsule "知页" above the composer; "收进知页" in the long-press menu of an assistant message; "暂存草稿" and "搜知页" in the plus menu; panel "知页记忆" (plugin tab in conversation details, or the chat panel).
- The panel has memories, journal (read-only), doctor and consolidation; **no graph, no sync, and no governance / skills / todos / prompt templates**.
- On older App versions without native forms, only executable actions are shown; create, edit, search and verify must be done on the Web.

> **The native phone panel appears only on the phone's own engine.** When the phone connects to a remote server, that host has no dsh-Go bridge, so no native panel appears (no capsule, no message menu, no plus tools, no panel); the only option is the App's "在网页版打开" (open in the Web UI), and model tool result cards still show. Native UI requires the dsh-Go bridge on the target host; the phone's own engine ships with it. The phone's engine and a remote server are different hosts with separate data; nothing syncs automatically.

## Configuration

Settings are stored per project (switch project in the conversation tab or the settings page). **Seven boolean settings: five default to on, two default to off.**

| Key | Default | What it does | Risk |
|---|---|---|---|
| `capture` | on | Turns short human statements ("remember: …", "I prefer …") into proposals | The rule **blocks**, it does not redact; private text that misses the pattern is recorded as is |
| `autoRecall` | on | Records the current user message as the cue source; on a match, injects related gists or full text (≤1200 characters per turn) | Relevant but outdated content can enter the context; with it off, no new cues are produced, while the gist index and "last time" block remain |
| `autoAccept` | on | Proposals from "AI 提议" and "用户消息 · 自动提议" become confirmed memories immediately | Wrong facts written by the model enter the index and recall; a human must review, doubt or archive them. A clash on an existing fact key still stays pending (no silent overwrite); manual entry and Markdown import stay pending |
| `journal` | on | Writes user and assistant messages to the journal (messages matching the sensitive pattern are skipped entirely) | Conversation text lands on disk in plaintext |
| `index` | on | The resident gist index (one gist per memory, not full text) | With it off the model sees no memory list and must use `zhiye search` explicitly; the cued block and "last time" block are unaffected |
| `pinInject` | off | Whether pinned entries are injected with full text every turn: off means pinned entries still appear as gists; on adds a separate "pinned memories" block, each body up to 600 characters and the block budget 1600 characters, and removes those entries from the gist index to avoid duplication | Up to roughly 1600 extra characters of context per turn; with many pinned entries only the most recently updated ones that fit are included; the rest do not appear in the prompt and need `zhiye search` / `zhiye read` |
| `governance` | off | Governance: false (default) only records the audit ledger; true enforces roles and explicit grants for HTTP write actions | Record-only by default; enforcement covers only HTTP writes, not tool or phone-panel writes; the caller self-reports its identity, there is no authentication |

Where to change them:

- Web settings page: capture, auto-recall, AI auto-accept.
- Phone panel settings: capture and auto-recall work; **the "AI 自主入库" button does nothing on the phone**.
- `journal`, `index`, `pinInject` and `governance` have no UI on either end; use the HTTP `settings` action.

Environment variables:

| Variable | Purpose |
|---|---|
| `DSH_HOME` | Library directory is `$DSH_HOME/zhiye`, default `~/.dsh` |
| `ZHIYE_API_TOKEN` | When set, the HTTP API requires an equal `X-Zhiye-Token` header. Mandatory when exposed through a reverse proxy |

## Privacy boundary

- Data lives only in `$DSH_HOME/zhiye` on the host: files 0600, directory 0700, **plaintext, not encrypted**.
- By default the only memory content reaching the model each turn is the gist index (≤25 lines / 1200 characters), the cued gists or text (≤1200), the "last time" block (≤600) and a one-line footer; **never the full memory text**. Full text is fetched only when the model calls `zhiye read`; the `search` tool returns at most 6 excerpts. With `pinInject` on, pinned entries' full text enters the context as a separate block (≤600 characters each, ≤1600 for the block).
- Extension data (`skills.json`, `todo.json`, `prompts.json`, `governance/`) is plaintext on the same host; the governance ledger records the self-reported actor, action, track, entry and version of HTTP writes, and is not included in backup or sync.
- Never recorded automatically: subagent messages, plugin-injected messages, and messages matching the sensitive pattern (passwords, keys, verification codes, tokens, long random strings, links). The rule blocks rather than redacts — do not write private content into conversations.
- Verification status can only be set by a human; the AI cannot verify itself.
- No network by default; sync happens only when started explicitly, over https only, relayed by the local server, with the token used for that one request; whole bundles are exchanged and only merged, never deleted.
- No cloud sync or real-time multi-device sync.
- Full details: [docs/privacy.md](docs/privacy.md).

## Known limitations

- 2.0.0-rc.2 is a pre-release: not packaged, and **not verified on a real browser or phone App**; tests use temporary libraries and a simulated host.
- Phone panel: no graph, no sync, and no governance / skills / todos / prompt templates; the "AI 自主入库" button does not work.
- When the remote host has no dsh-Go bridge, the phone shows no native panel and can only "open in the Web UI"; the native panel exists only on the phone's own engine.
- `journal`, `index`, `pinInject` and `governance` have no UI; `journal.prune()` has no HTTP or UI entry point.
- Extension modules (governance, skills, todos, prompt templates) are wired into the model tool and HTTP API but have no Web / phone UI. Governance does not authenticate: the caller self-reports its identity; it provides permission decisions and a traceable ledger. It only records by default, and even with `true` it enforces only HTTP write actions — tool and phone-panel writes bypass it. The governance ledger is not backed up or synced.
- `pinInject` is off by default; turning it on costs up to ~1600 characters of context per turn. With many pinned entries only the most recently updated ones that fit the budget are included; the rest are also removed from the gist index, so they do not appear in the prompt and need `zhiye search` / `zhiye read`.
- Sync: manual pull / push only; the remote must be https and (behind a reverse proxy) set `ZHIYE_API_TOKEN`; the browser does not make cross-origin requests, the local server requests the remote on its behalf. There is no sync CLI, and `pull()` / `push()` in `lib/sync.js` must be called by your own script. Sync covers memory partitions and the journal only, not settings, skills, todos, prompt templates or the governance ledger. No cloud sync, no real-time multi-device sync.
- The test script is whatever `scripts.test` in `package.json` says. On Node 20, `node --test` aborts when a listed file is missing, while Node 22 and 24 only warn — keep that in mind when adding test files.
- The dsh-go checker's `--load` needs Node ≥ 22.15; CI runs manifest and package checks only on Node 20. GitHub-hosted runners usually lack the checker (it ships with dsh-Go), in which case CI warns and skips that step.
- A small personal library is read as whole JSON partitions; limits such as 10000 rows per partition are hard caps, not performance promises.

## Roadmap

- Phone panel: add graph, sync, and more settings.
- Add Web / phone UI for the extension modules, keeping governance record-only by default.
- A sync CLI and clearer remote-deployment notes.
- Real-hardware verification (browser, phone App), DSH 0.3 verification, long-running concurrency testing.

Explicitly not planned: injecting all memories every turn; cloud sync; real-time multi-device sync.

## Development and testing

```sh
npm test
export ZHIYE_KIT="${DSH_HOME:-$HOME/.dsh}/skills/dsh-go-plugin/kit"
node "$ZHIYE_KIT/bin/check.mjs" . --load --lang zh
node lib/backup.js backup ./my-backup.json
```

Tests only create temporary libraries under `os.tmpdir()` and never write `~/.dsh/zhiye`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

- [docs/architecture.md](docs/architecture.md): modules, disk layout, read/write paths, prompt budgets
- [docs/api.md](docs/api.md): HTTP API, model tool, dsh-Go native UI, CLI
- [docs/privacy.md](docs/privacy.md): what is stored, what reaches the model, what is never recorded, known gaps
- [docs/migration.md](docs/migration.md): migrating from older Zhiye and other memory tools
- [DESIGN.md](DESIGN.md) · [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE)
