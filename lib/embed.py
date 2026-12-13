#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""知页语义向量常驻进程（协议 v1）。

    stdin  每行一个 JSON:  {"texts": ["...", "..."], "query": false}
    stdout 每行一个 JSON:  {"vectors": [[float, ...], ...]}

约定
  * 模型：Xenova/bge-small-zh-v1.5 量化版（BERT 12 层，hidden=512）
  * 池化：CLS（last_hidden_state[:, 0, :]）+ L2 归一化
  * 设备：CPU，intra_op 默认 4 线程（实测 416 条冷编码 20.5s→10.3s；常驻后
    单次查询本来就只有十几毫秒，线程数只影响首次建缓存），token 截断 512
  * 目录：$ZHIYE_EMBED_HOME 或 ~/.local/share/zhiye-embed/
             venv/bin/python
             model/model.onnx
             model/tokenizer.json
  * 缺模型 / 缺依赖：stderr 说明后 exit 2；单条请求失败：stderr + {"vectors": []}
  * 只依赖 onnxruntime / tokenizers / numpy，可整体打包复制（无 cwd 依赖）

环境变量
  ZHIYE_EMBED_HOME     模型根目录（默认 ~/.local/share/zhiye-embed）
  ZHIYE_EMBED_MODEL    onnx 路径（默认 $HOME/model/model.onnx）
  ZHIYE_EMBED_TOKENIZER tokenizer.json 路径（默认 $HOME/model/tokenizer.json）
  ZHIYE_EMBED_THREADS  intra_op 线程数（默认 4）
  ZHIYE_EMBED_MAX_TOKENS 最大 token 数（默认 512）
  ZHIYE_EMBED_MAX_BATCH  单请求最多文本数（默认 64，超出分批）
  ZHIYE_EMBED_QUERY_PREFIX  查询侧指令前缀（默认 bge-zh 官方指令；置空可关）
  ZHIYE_EMBED_DEBUG    非空时把计时打到 stderr

安装（一次性，可整体复制打包）
    mkdir -p ~/.local/share/zhiye-embed/model && cd ~/.local/share/zhiye-embed
    python3 -m venv venv
    venv/bin/pip install onnxruntime tokenizers numpy -i https://mirrors.aliyun.com/pypi/simple
    base=https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main
    curl -sL -o model/model.onnx     $base/onnx/model_quantized.onnx
    curl -sL -o model/tokenizer.json $base/tokenizer.json
    curl -sL -o model/config.json    $base/config.json
    venv/bin/python lib/embed.py --check
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from pathlib import Path

DEFAULT_HOME = Path.home() / ".local" / "share" / "zhiye-embed"
DEFAULT_QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："


def _env_int(name: str, default: int, low: int, high: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return max(low, min(high, value))


def _log(msg: str) -> None:
    sys.stderr.write("[embed] %s\n" % msg)
    sys.stderr.flush()


class _Muted:
    """临时把 stderr 吸走：ort 导入/建 session 时会探测 /sys/class/drm 并吐 W 级噪声。"""

    def __init__(self) -> None:
        self.buf = tempfile.TemporaryFile(mode="w+b")
        self.saved = -1

    def __enter__(self):
        self.saved = os.dup(2)
        os.dup2(self.buf.fileno(), 2)
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            os.dup2(self.saved, 2)
            os.close(self.saved)
        except OSError:
            pass
        self.buf.seek(0)
        self.text = self.buf.read().decode("utf-8", "replace").strip()
        self.buf.close()
        return False

class Embedder:
    def __init__(self) -> None:
        home = Path(os.environ.get("ZHIYE_EMBED_HOME") or DEFAULT_HOME).expanduser()
        self.home = home
        self.model_path = Path(
            os.environ.get("ZHIYE_EMBED_MODEL") or (home / "model" / "model.onnx")
        ).expanduser()
        self.tok_path = Path(
            os.environ.get("ZHIYE_EMBED_TOKENIZER") or (home / "model" / "tokenizer.json")
        ).expanduser()
        self.max_tokens = _env_int("ZHIYE_EMBED_MAX_TOKENS", 512, 16, 512)
        self.max_batch = _env_int("ZHIYE_EMBED_MAX_BATCH", 64, 1, 512)
        self.threads = _env_int("ZHIYE_EMBED_THREADS", 4, 1, 8)
        self.query_prefix = os.environ.get("ZHIYE_EMBED_QUERY_PREFIX", DEFAULT_QUERY_PREFIX)
        self.debug = bool(os.environ.get("ZHIYE_EMBED_DEBUG", "").strip())
        self.dim = 0
        self._session = None
        self._tok = None

    # ---------- 初始化 ----------

    def load(self) -> None:
        if not self.model_path.is_file():
            raise SystemExit(
                "[embed] 缺少模型文件: %s（把量化 model.onnx 放到该路径，见文件头说明）"
                % self.model_path
            )
        if not self.tok_path.is_file():
            raise SystemExit("[embed] 缺少 tokenizer: %s" % self.tok_path)

        # 线程数必须在 import onnxruntime 前压住，否则 OMP 会按核数展开
        for key in ("OMP_NUM_THREADS", "ORT_NUM_THREADS", "MKL_NUM_THREADS"):
            os.environ.setdefault(key, str(self.threads))

        muted = _Muted()
        with muted:
            import onnxruntime as ort  # noqa: WPS433  (延迟导入，便于 --check 快速失败)
            from tokenizers import Tokenizer  # noqa: WPS433
        try:  # 再压一层：日志只留 error
            ort.set_default_logger_severity(3)
        except Exception:  # noqa: BLE001
            pass

        so = ort.SessionOptions()
        so.intra_op_num_threads = self.threads
        so.inter_op_num_threads = 1
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        so.log_severity_level = 3

        t0 = time.time()
        with _Muted():
            self._session = ort.InferenceSession(
                str(self.model_path), sess_options=so, providers=["CPUExecutionProvider"]
            )

        self._inputs = {i.name for i in self._session.get_inputs()}
        shape = self._session.get_outputs()[0].shape
        self.dim = int(shape[-1]) if isinstance(shape[-1], int) else 0

        tok = Tokenizer.from_file(str(self.tok_path))
        tok.enable_truncation(max_length=self.max_tokens)
        tok.enable_padding(pad_id=0, pad_token="[PAD]")
        self._tok = tok

        if self.debug:
            _log("loaded in %.0fms dim=%d threads=%d" % ((time.time() - t0) * 1000, self.dim, self.threads))
        self._warmup()

    def _warmup(self) -> None:
        try:
            self.encode(["warmup"], is_query=False)
        except Exception as exc:  # noqa: BLE001
            _log("warmup 失败（忽略）: %s" % exc)

    # ---------- 推理 ----------

    def _prepare(self, texts, is_query: bool):
        import numpy as np  # noqa: WPS433

        prefix = self.query_prefix if (is_query and self.query_prefix) else ""
        payload = [prefix + t for t in texts]
        encs = self._tok.encode_batch(payload)
        ids = np.asarray([e.ids for e in encs], dtype=np.int64)
        mask = np.asarray([e.attention_mask for e in encs], dtype=np.int64)
        types = np.asarray([e.type_ids for e in encs], dtype=np.int64)
        return ids, mask, types

    def encode(self, texts, is_query: bool = False):
        import numpy as np  # noqa: WPS433

        out = []
        for start in range(0, len(texts), self.max_batch):
            chunk = texts[start : start + self.max_batch]
            ids, mask, types = self._prepare(chunk, is_query)
            feeds = {"input_ids": ids, "attention_mask": mask}
            if "token_type_ids" in self._inputs:
                feeds["token_type_ids"] = types
            hidden = self._session.run(None, feeds)[0]

            # CLS 池化 + L2 归一化（bge 官方口径）
            vecs = hidden[:, 0, :].astype(np.float32, copy=False)
            norms = np.linalg.norm(vecs, axis=1, keepdims=True)
            norms[norms == 0] = 1.0
            vecs = vecs / norms
            out.extend(vecs.tolist())
        return out


# ---------- 协议循环 ----------

def serve(emb: Embedder) -> int:
    stdin = sys.stdin.buffer
    stdout = sys.stdout
    for raw in stdin:
        line = raw.decode("utf-8", "replace").strip()
        if not line:
            continue
        started = time.time()
        try:
            req = json.loads(line)
        except ValueError as exc:
            _log("请求不是合法 JSON: %s" % exc)
            stdout.write('{"vectors": []}\n')
            stdout.flush()
            continue

        if req.get("op") == "ping":  # 可选探活，不破坏主协议
            stdout.write(json.dumps({"ok": True, "dim": emb.dim}) + "\n")
            stdout.flush()
            continue

        texts = req.get("texts")
        if not isinstance(texts, list):
            _log("缺少 texts 数组")
            stdout.write('{"vectors": []}\n')
            stdout.flush()
            continue
        clean = [t if isinstance(t, str) else str(t) for t in texts]
        if not clean:
            stdout.write('{"vectors": []}\n')
            stdout.flush()
            continue

        try:
            vectors = emb.encode(clean, bool(req.get("query")))
        except Exception as exc:  # noqa: BLE001
            _log("推理失败: %s: %s" % (type(exc).__name__, exc))
            stdout.write('{"vectors": []}\n')
            stdout.flush()
            continue

        stdout.write(json.dumps({"vectors": vectors, "dim": emb.dim}) + "\n")
        stdout.flush()
        if emb.debug:
            _log(
                "batch=%d query=%s %.0fms"
                % (len(clean), bool(req.get("query")), (time.time() - started) * 1000)
            )
    return 0


def main(argv) -> int:
    if "--check" in argv or "--self-test" in argv:
        emb = Embedder()
        emb.load()
        vecs = emb.encode(["老板 端口 8080", "默认端口是什么", "今天天气不错"], is_query=False)
        q = emb.encode(["端口配置"], is_query=True)[0]
        cos = [sum(a * b for a, b in zip(q, v)) for v in vecs]
        print(json.dumps({"home": str(emb.home), "dim": emb.dim, "count": len(vecs),
                          "cos": [round(c, 4) for c in cos], "threads": emb.threads,
                          "max_tokens": emb.max_tokens}, ensure_ascii=False))
        return 0

    emb = Embedder()
    emb.load()
    return serve(emb)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except KeyboardInterrupt:
        sys.exit(0)
    except BrokenPipeError:
        sys.exit(0)
