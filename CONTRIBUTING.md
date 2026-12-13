# 贡献指南

感谢参与知页（dsh-zhiye）。本项目是 DSH 的本地记忆插件：零第三方依赖、纯 Node 内置模块、ESM、无构建步骤。

## 环境

- Node.js ≥ 20（推荐 22）。`package.json` 的 `engines.node` 是 `>=20`，CI 在 20、22、24 上跑。
- 不需要 `npm install`：仓库没有依赖，也没有锁文件。
- 可选：dsh-Go 插件检查器（kit）。它随 dsh-Go 安装分发，默认在 `$DSH_HOME/skills/dsh-go-plugin/kit`。检查器的 `--load` 依赖 `node:module` 的 `registerHooks`，需要 Node ≥ 22.15。

## 目录

```
lib/            实现（唯一权威来源）
  disk.js       落盘原语：分区校验、原子写、进程锁
  store.js      记忆的增删改查、审核、冲突、置顶预算、强化
  rank.js       词法检索与打分
  recall.js     线索提取、唤起、warmth、提示块组装
  capture.js    会话事件 → 对话日志 + 自动抽取
  journal.js    对话日志与会话摘要
  graph.js      记忆关联图（纯计算，不落盘）
  consolidate.js 整理：合并重复、标记陈旧（只建议归档）
  doctor.js     体检
  sync.js       多主机同步
  backup.js     备份与原子恢复（也可当命令行用）
  index.js      宿主接线：工具、HTTP 接口、提示注入
  client.js     Web 界面
  mobile.js     dsh-Go 原生界面
*.test.js       测试（node:test）
docs/           架构、接口、隐私、迁移
```

仓库根目录下与 `lib/` 同名的旧 JS 是历史遗留：不在 `package.json` 的 `files` 里，不会被打包或加载。开发和验收一律以 `lib/` 为准。

## 常用命令

```sh
npm test                      # 全部测试
export ZHIYE_KIT="${DSH_HOME:-$HOME/.dsh}/skills/dsh-go-plugin/kit"
node "$ZHIYE_KIT/bin/check.mjs" . --load --lang zh   # dsh-go 插件检查器
node lib/backup.js backup ./my-backup.json           # 备份（文件必须在库目录之外）
node lib/backup.js verify ./my-backup.json
node lib/backup.js restore ./my-backup.json ./restored-zhiye
```

没有 kit 时，`phone.test.js` 里依赖 SDK 的那个用例会跳过，其余照常运行。

## 测试规则

- **只用 `os.tmpdir()` 下的临时目录**。需要默认库目录的用例，先把 `DSH_HOME` 指向临时目录再创建 store／journal。
- **绝不写 `~/.dsh/zhiye`**，也不读正式库。
- 每个用例清理自己建的临时目录（`t.after`）。
- 不依赖网络；同步相关用例用注入的 `fetchImpl`。

## 代码约定

- 只用 Node 内置模块，不新增依赖。
- 错误用 `disk.js` 的 `Notice` 与 `guard`，面向用户的文案用中文和全角标点。
- 源码两格缩进、单引号、不写分号，与现有 `lib/` 保持一致。
- 落盘一律走 `disk.withLock` 与 `commit`（临时文件 + 原子替换）；日志文件走 `journal.js` 自己的 `save`，但同样持锁。
- 新增设置键必须同时加进 `disk.js` 的 `SETTING_KEYS`，否则库格式校验会拒绝。

## 改动流程

1. 先跑 `npm test`，确认基线是绿的。
2. 改实现，补测试。涉及 `dshGo` 清单或原生视图时再跑检查器。
3. 同步文档：接口或工具变动更新 [docs/api.md](docs/api.md)；存储或模块变动更新 [docs/architecture.md](docs/architecture.md)；数据边界变动更新 [docs/privacy.md](docs/privacy.md)；用户可见的变化写进 [CHANGELOG.md](CHANGELOG.md)，并按需更新 README。
4. 提交 PR，描述里写清动机、影响面和验证方式。

## PR 清单

- [ ] `npm test` 通过（本地能跑的话，在 Node 20、22、24 上各跑一次）。
- [ ] 有 kit 时检查器通过（`--load --lang zh`）。
- [ ] 没有写入 `~/.dsh/zhiye`，没有把临时库、备份或令牌提交进仓库。
- [ ] 没有新增依赖。
- [ ] 用户可见的变化已写进 CHANGELOG，接口变化已写进 docs/api.md。
- [ ] 新增或修改的默认开关、注入预算、限制值在文档里如实写出。

## 报告问题

请附上：版本号、Node 版本、DSH 版本、复现步骤，以及 `zhiye doctor` 的输出（先删掉其中的路径、主机名和任何私密内容）。安全问题按 [SECURITY.md](SECURITY.md) 私密报告。

## 版本

语义化版本。预发行用 `-rc.N`。CHANGELOG 记录每个版本的 Added / Changed / Fixed / Security。
