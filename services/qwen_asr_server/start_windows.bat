@echo off
chcp 65001 >nul
setlocal

cd /d "%~dp0"

if not exist ".venv" (
    echo [Qwen3-ASR] 正在创建 Python 虚拟环境...
    python -m venv .venv
)

call .venv\Scripts\activate.bat

echo [Qwen3-ASR] 检查依赖...
python -c "import torch" 2>nul
if errorlevel 1 (
    echo [Qwen3-ASR] 正在安装支持 CUDA 的 PyTorch（RTX 50 系列建议 CUDA 12.8）...
    pip install --upgrade pip
    pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128
)

python -c "import qwen_asr, fastapi, uvicorn" 2>nul
if errorlevel 1 (
    echo [Qwen3-ASR] 正在安装 qwen-asr 与服务依赖...
    pip install -r requirements.txt
)

if "%QWEN_ASR_MODEL%"=="" set QWEN_ASR_MODEL=Qwen/Qwen3-ASR-1.7B
if "%QWEN_ASR_SOURCE%"=="" set QWEN_ASR_SOURCE=modelscope
if "%QWEN_ASR_PORT%"=="" set QWEN_ASR_PORT=8765

echo [Qwen3-ASR] 启动服务: http://127.0.0.1:%QWEN_ASR_PORT% (模型: %QWEN_ASR_MODEL%)
python server.py
pause
