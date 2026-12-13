# 安全策略

## 报告方式（私密通道）

请不要在公开 issue、讨论或聊天记录里贴出可复现的漏洞细节、令牌或记忆库内容。

1. **首选**：GitHub 私密安全公告。打开仓库页面 → Security → Report a vulnerability（需要仓库已开启该功能）。
2. **备选**：在公开 issue 里只写「发现一个安全问题，请提供私密联系方式」，附上受影响版本与大致影响面，不要附利用步骤；等维护者回复后再私下提供细节。

维护者会尽力在 7 天内确认收到，在修复发布前不公开细节。修复后会在 CHANGELOG 的 Security 小节致谢，除非你要求匿名。

## 哪些算漏洞

属于漏洞：

- 绕过 `/dsh-zhiye/api` 的来源校验（见 [docs/api.md](docs/api.md)），未经授权读写记忆库或对话日志。
- 路径穿越、任意文件读写、代码执行。
- 备份被伪造后通过 `verify`／`restore`，或恢复过程写出库目录之外。
- 令牌泄漏，或令牌比较的旁路。
- 写入锁、原子替换上的缺陷导致记忆库损坏或丢失。

按设计如此，不算漏洞：

- 记忆库与对话日志以明文存放在 `$DSH_HOME/zhiye`（文件 0600、目录 0700），没有加密。
- 不提供多用户隔离：能登录该主机的用户即视为可信。
- 敏感内容规则是**拦截**而不是脱敏：命中的整条消息不记录，没命中的照常记录。
- 开启「AI 自主入库」后，模型写入了错误事实。请在面板里核对、标记存疑或归档。
- 用户自己把私密内容写进了记忆或对话。

## 部署建议

- 经反向代理对外提供 Web 时，必须在服务端设置 `ZHIYE_API_TOKEN`；否则接口只接受未被代理改写的环回直连。
- 不要把令牌贴进对话、提交进仓库或写进记忆库。
- 定期把库目录备份到库目录之外，并保管好备份文件。
- 不再使用时，`dsh plugin --profile web remove dsh-zhiye` 只卸载插件；要彻底删除数据需自行删除 `$DSH_HOME/zhiye`。

## Security Policy (English, short)

Report vulnerabilities privately: use GitHub Security → Report a vulnerability on this repository. If that is unavailable, open a public issue that only says you found a security problem and asks for a private contact — do not include exploit details, tokens or library contents. We aim to acknowledge within 7 days and keep details private until a fix ships.

In scope: bypassing the `/dsh-zhiye/api` trust check, path traversal, arbitrary file access, code execution, forged backups, token leaks, and data loss caused by locking or atomic-write bugs. Out of scope by design: plaintext storage, no multi-user isolation, the block-not-redact rule for sensitive text, and wrong facts written while AI auto-accept is enabled.
