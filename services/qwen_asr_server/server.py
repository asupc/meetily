"""Local Qwen3-ASR-1.7B HTTP service for Meetily.

Provides a lightweight FastAPI server exposing:
  - GET  /health      Check server & GPU model readiness
  - POST /transcribe  Transcribe a 16kHz WAV chunk with free-form context biasing

Designed for RTX 5060 (8GB VRAM) and other CUDA GPUs (uses ~3.5-4GB VRAM in bf16).
"""

from __future__ import annotations

import io
import os
import threading
import time
import wave
from pathlib import Path
from typing import Optional

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
import uvicorn

try:
    import soundfile as sf
except ImportError:
    sf = None  # type: ignore

MODEL_ID = os.environ.get("QWEN_ASR_MODEL", "Qwen/Qwen3-ASR-1.7B").strip()
DOWNLOAD_SOURCE = os.environ.get("QWEN_ASR_SOURCE", "modelscope").strip().lower()
MAX_NEW_TOKENS = int(os.environ.get("QWEN_ASR_MAX_NEW_TOKENS", "512"))
HOST = os.environ.get("QWEN_ASR_HOST", "127.0.0.1").strip()
PORT = int(os.environ.get("QWEN_ASR_PORT", "8765"))

LANGUAGE_MAP = {
    "zh": "Chinese",
    "zh-cn": "Chinese",
    "zh-tw": "Chinese",
    "zh-hk": "Chinese",
    "chinese": "Chinese",
    "en": "English",
    "en-us": "English",
    "en-gb": "English",
    "english": "English",
    "ja": "Japanese",
    "japanese": "Japanese",
    "ko": "Korean",
    "korean": "Korean",
    "yue": "Cantonese",
    "cantonese": "Cantonese",
}


class EngineState:
    def __init__(self) -> None:
        self.model = None
        self.device: str = "unknown"
        self.dtype_name: str = "unknown"
        self.model_path: str = MODEL_ID
        self.loading: bool = True
        self.ready: bool = False
        self.error: Optional[str] = None
        self.infer_lock = threading.Lock()


state = EngineState()

app = FastAPI(title="Meetily Qwen3-ASR Local Server", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _resolve_model_path(model_id: str) -> str:
    """Resolve a local directory or download via ModelScope when configured."""
    if Path(model_id).exists():
        return model_id
    if DOWNLOAD_SOURCE == "modelscope":
        try:
            from modelscope import snapshot_download  # type: ignore

            print(f"[Qwen3-ASR] 正在通过 ModelScope 检查/下载模型: {model_id}")
            return snapshot_download(model_id)
        except ImportError:
            print("[Qwen3-ASR] 未安装 modelscope，回退到 HuggingFace 下载。")
        except Exception as exc:
            print(f"[Qwen3-ASR] ModelScope 下载失败 ({exc})，回退到 HuggingFace。")
    return model_id


def _load_model_worker() -> None:
    try:
        import torch
        from qwen_asr import Qwen3ASRModel

        resolved_path = _resolve_model_path(MODEL_ID)
        state.model_path = resolved_path

        if torch.cuda.is_available():
            device = "cuda:0"
            dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        else:
            device = "cpu"
            dtype = torch.float32

        state.device = device
        state.dtype_name = str(dtype).replace("torch.", "")

        print(f"[Qwen3-ASR] 正在加载模型 {resolved_path} (device={device}, dtype={state.dtype_name}) ...")
        t0 = time.perf_counter()
        state.model = Qwen3ASRModel.from_pretrained(
            resolved_path,
            dtype=dtype,
            device_map=device,
            max_inference_batch_size=1,
            max_new_tokens=MAX_NEW_TOKENS,
        )
        elapsed = time.perf_counter() - t0
        state.ready = True
        state.loading = False
        print(f"[Qwen3-ASR] 模型加载完成，耗时 {elapsed:.1f}s，服务就绪: http://{HOST}:{PORT}")
    except Exception as exc:
        state.error = str(exc)
        state.loading = False
        state.ready = False
        print(f"[Qwen3-ASR] 模型加载失败: {exc}")


def _decode_wav_bytes(raw: bytes) -> tuple[np.ndarray, int]:
    """Decode WAV bytes into (float32 mono ndarray, sample_rate)."""
    if sf is not None:
        audio, sr = sf.read(io.BytesIO(raw), dtype="float32")
        if audio.ndim > 1:
            audio = audio.mean(axis=1)
        return np.ascontiguousarray(audio, dtype=np.float32), int(sr)

    with wave.open(io.BytesIO(raw), "rb") as wf:
        sr = wf.getframerate()
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        frames = wf.readframes(wf.getnframes())
    if sampwidth != 2:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth * 8} bits (install soundfile)")
    pcm = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if n_channels > 1:
        pcm = pcm.reshape(-1, n_channels).mean(axis=1)
    return np.ascontiguousarray(pcm, dtype=np.float32), int(sr)


def _normalize_language(lang: Optional[str]) -> Optional[str]:
    if not lang:
        return None
    cleaned = lang.strip()
    if not cleaned or cleaned.lower() in {"auto", "auto-zh", "none"}:
        return None
    return LANGUAGE_MAP.get(cleaned.lower(), cleaned)


def _clean_asr_text(raw_text: str) -> str:
    text = raw_text.strip()
    if "<asr_text>" in text:
        text = text.rsplit("<asr_text>", 1)[-1].strip()
    return text


@app.on_event("startup")
def on_startup() -> None:
    threading.Thread(target=_load_model_worker, daemon=True).start()


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok" if state.ready else ("loading" if state.loading else "error"),
        "ready": state.ready,
        "loading": state.loading,
        "model": MODEL_ID,
        "device": state.device,
        "dtype": state.dtype_name,
        "error": state.error,
    }


@app.post("/transcribe")
async def transcribe(
    file: UploadFile = File(...),
    context: str = Form(default=""),
    language: str = Form(default=""),
) -> dict:
    if state.loading:
        raise HTTPException(status_code=503, detail="Qwen3-ASR 模型正在加载中，请稍候重试。")
    if not state.ready or state.model is None:
        raise HTTPException(
            status_code=500,
            detail=f"Qwen3-ASR 模型未就绪: {state.error or 'unknown error'}",
        )

    raw = await file.read()
    if not raw:
        return {"text": "", "language": "", "duration_ms": 0}

    try:
        wav, sr = _decode_wav_bytes(raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"无法解析音频数据: {exc}") from exc

    if wav.size == 0:
        return {"text": "", "language": "", "duration_ms": 0}

    norm_lang = _normalize_language(language)
    clean_context = context.strip()

    t0 = time.perf_counter()
    try:
        with state.infer_lock:
            results = state.model.transcribe(
                audio=(wav, sr),
                context=clean_context,
                language=norm_lang,
                return_time_stamps=False,
            )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Qwen3-ASR 推理失败: {exc}") from exc

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    if not results:
        return {"text": "", "language": norm_lang or "", "duration_ms": elapsed_ms}

    first = results[0]
    text = _clean_asr_text(getattr(first, "text", "") or "")
    detected_lang = getattr(first, "language", "") or (norm_lang or "")

    return {
        "text": text,
        "language": detected_lang,
        "duration_ms": elapsed_ms,
    }


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")
