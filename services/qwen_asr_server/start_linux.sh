#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -d ".venv" ]; then
  echo "[Qwen3-ASR] 正在创建 Python 虚拟环境..."
  python3 -m venv .venv
fi

source .venv/bin/activate

if ! python -c "import torch" 2>/dev/null; then
  echo "[Qwen3-ASR] 正在安装支持 CUDA 的 PyTorch..."
  pip install --upgrade pip
  pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128
fi

if ! python -c "import qwen_asr, fastapi, uvicorn" 2>/dev/null; then
  echo "[Qwen3-ASR] 正在安装 qwen-asr 与服务依赖..."
  pip install -r requirements.txt
fi

export QWEN_ASR_MODEL="${QWEN_ASR_MODEL:-Qwen/Qwen3-ASR-1.7B}"
export QWEN_ASR_SOURCE="${QWEN_ASR_SOURCE:-modelscope}"
export QWEN_ASR_PORT="${QWEN_ASR_PORT:-8765}"

echo "[Qwen3-ASR] 启动服务: http://127.0.0.1:${QWEN_ASR_PORT} (模型: ${QWEN_ASR_MODEL})"
exec python server.py
