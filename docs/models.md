# 知页本机模型

语义检索默认用本机 CPU 运行 [Xenova/bge-small-zh-v1.5](https://huggingface.co/Xenova/bge-small-zh-v1.5) 量化 ONNX 模型。它把文本编码为向量，不负责生成回答。仅用词法检索时可跳过模型安装。

## 安装或复用

在运行插件的主机上，以同一用户进入插件根目录。准备 Node.js 20+、npm 和带 venv、pip 的 Python 3。先查看状态：

```sh
npm run models -- status
```

沿用原有 `$ZHIYE_EMBED_HOME`（默认 `~/.local/share/zhiye-embed`）布局：`model/model.onnx` 是权重，`model/tokenizer.json` 是分词器，`venv/` 是独立 Python 环境。已有安装先执行 `npm run models -- verify`，通过即可复用。自定义目录时确保插件进程与命令行使用相同环境变量。

首次联网安装并校验：

```sh
npm run models -- install
npm run models -- verify
```

## 离线迁移

离线包仅适用于相同平台（操作系统、CPU 架构、兼容的系统库）和相同 Python 版本及 ABI。换平台或 Python 版本时，在匹配目标环境的机器上重新制包。

联网端完成安装和校验后，将包写到项目外的新目录：

```sh
npm run models -- bundle ../zhiye-offline
```

把整个目录复制到离线端的对应位置。目标端需另备插件、Node.js、npm 和 Python 3（含 venv 和 pip）。在插件根目录执行：

```sh
npm run models -- install --offline ../zhiye-offline
npm run models -- verify
```

## 开源与分发

- 源码仓库和 npm 包只收录代码、说明及测试等项目文件。权重、分词器、虚拟环境与离线包单独保存。用 `npm pack --dry-run` 检查清单，并另行核对 Git 跟踪文件。
- 插件许可不替代[原模型](https://huggingface.co/BAAI/bge-small-zh-v1.5)、量化版本及各 Python 依赖的许可。分发离线包前逐项核对再分发条件，保留来源、版本、许可及必要声明。
- 向量缓存与记忆、日志都属于本机用户数据，不提交、不随模型分享。迁移时在目标端重新生成缓存。
