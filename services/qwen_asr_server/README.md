# 本地 Qwen3-ASR-1.7B 上下文感知语音转录服务

本目录提供与 Meetily 配套的本地 **Qwen3-ASR-1.7B** 推理服务。与传统 Whisper 逐段孤立识别不同，Qwen3-ASR 原生支持在声学解码阶段注入**会议主题、背景说明、行业术语表与前文上下文**，能够结合语境推断行业名词的短读、连读和口音变体。

## 硬件要求

- **推荐显卡**：NVIDIA RTX 5060 / 4060 及以上（8GB 显存即可流畅运行，bf16 推理约占 3.5–4GB 显存）。
- **Python**：3.10 – 3.12。

## 快速启动（Windows）

1. 双击或在终端运行：
   ```bat
   services\qwen_asr_server\start_windows.bat
   ```
2. 首次启动会自动创建 `.venv`、安装支持 RTX 50 系列的 CUDA 12.8 PyTorch 与 `qwen-asr`，并默认通过 **ModelScope** 下载 `Qwen/Qwen3-ASR-1.7B`（约 3.4GB）。
3. 终端显示 `服务就绪: http://127.0.0.1:8765` 后，在 Meetily 的「使用模型转录 / 重新转录」弹窗中将转录引擎切换为 **本地 Qwen3-ASR（1.7B 上下文感知）**，点击「检测服务」确认连接即可开始转录。

## 可选环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `QWEN_ASR_MODEL` | `Qwen/Qwen3-ASR-1.7B` | 可改为本地模型目录路径，或 `Qwen/Qwen3-ASR-0.6B` |
| `QWEN_ASR_SOURCE` | `modelscope` | 设为 `huggingface` 可改走 HuggingFace 下载 |
| `QWEN_ASR_PORT` | `8765` | 本地监听端口 |
| `QWEN_ASR_MAX_NEW_TOKENS` | `512` | 单段音频最大生成 token 数 |
