"""Local Qwen3-ASR HTTP service for Meetily (managed or standalone).

Exposes:
  - GET  /health      Check server & GPU model readiness
  - POST /transcribe  Transcribe a 16kHz WAV chunk with free-form context biasing

Also supports `--download-only` mode so Meetily can download model weights
directly into its managed app data directory before starting the service.
"""

import argparse
import asyncio
import io
import os
import sys
import threading
import time
import traceback
import wave
from pathlib import Path
from typing import Optional

import numpy as np

try:
    import soundfile as sf
except ImportError:
    sf = None  # type: ignore

try:
    from fastapi import FastAPI, File, Form, HTTPException, UploadFile
    from fastapi.middleware.cors import CORSMiddleware
except ImportError:
    FastAPI = None  # type: ignore
    File = None  # type: ignore
    Form = None  # type: ignore
    HTTPException = None  # type: ignore
    UploadFile = None  # type: ignore
    CORSMiddleware = None  # type: ignore

MODEL_ID = os.environ.get("QWEN_ASR_MODEL", "Qwen/Qwen3-ASR-1.7B").strip()
DOWNLOAD_SOURCE = os.environ.get("QWEN_ASR_SOURCE", "modelscope").strip().lower()
CACHE_DIR = os.environ.get("QWEN_ASR_CACHE_DIR", "").strip()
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


def log(msg: str) -> None:
    print(f"[Qwen3-ASR] {msg}", flush=True)


def _resolve_model_path(model_id: str, source: str, cache_dir: str) -> str:
    """Resolve a local directory or download via ModelScope / HuggingFace."""
    if Path(model_id).exists():
        return model_id

    if cache_dir:
        Path(cache_dir).mkdir(parents=True, exist_ok=True)
        os.environ.setdefault("MODELSCOPE_CACHE", cache_dir)
        os.environ.setdefault("HF_HOME", cache_dir)

    if source == "modelscope":
        try:
            from modelscope import snapshot_download  # type: ignore

            log(f"正在通过 ModelScope 检查/下载模型: {model_id}")
            kwargs = {"cache_dir": cache_dir} if cache_dir else {}
            local_dir = snapshot_download(model_id, **kwargs)
            log(f"模型已就绪: {local_dir}")
            return local_dir
        except ImportError:
            log("未安装 modelscope，回退到 HuggingFace 下载。")
        except Exception as exc:
            log(f"ModelScope 下载失败 ({exc})，回退到 HuggingFace。")

    try:
        from huggingface_hub import snapshot_download as hf_snapshot_download  # type: ignore

        log(f"正在通过 HuggingFace 检查/下载模型: {model_id}")
        kwargs = {"cache_dir": cache_dir} if cache_dir else {}
        local_dir = hf_snapshot_download(repo_id=model_id, **kwargs)
        log(f"模型已就绪: {local_dir}")
        return local_dir
    except Exception as exc:
        log(f"HuggingFace 预下载失败 ({exc})，将交由模型加载器直接解析。")
        return model_id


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


def create_app(model_id: str, source: str, cache_dir: str, host: str, port: int):
    if FastAPI is None:
        raise RuntimeError("未安装 fastapi，请重新初始化本地 Qwen3-ASR 依赖环境。")

    class EngineState:
        def __init__(self) -> None:
            self.model = None
            self.device: str = "unknown"
            self.dtype_name: str = "unknown"
            self.model_path: str = model_id
            self.loading: bool = True
            self.ready: bool = False
            self.error: Optional[str] = None
            self.infer_lock = threading.Lock()

    state = EngineState()
    app = FastAPI(title="Meetily Qwen3-ASR Local Server", version="1.1.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _load_model_worker() -> None:
        try:
            import torch
            from qwen_asr import Qwen3ASRModel

            resolved_path = _resolve_model_path(model_id, source, cache_dir)
            state.model_path = resolved_path

            if torch.cuda.is_available():
                device = "cuda:0"
                dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
            else:
                device = "cpu"
                dtype = torch.float32

            state.device = device
            state.dtype_name = str(dtype).replace("torch.", "")

            log(f"正在加载模型 {resolved_path} (device={device}, dtype={state.dtype_name}) ...")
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
            log(f"模型加载完成，耗时 {elapsed:.1f}s，服务就绪: http://{host}:{port}")
        except Exception as exc:
            state.error = str(exc)
            state.loading = False
            state.ready = False
            log(f"模型加载失败: {exc}")

    @app.on_event("startup")
    def on_startup() -> None:
        threading.Thread(target=_load_model_worker, daemon=True).start()

    @app.get("/health")
    def health() -> dict:
        return {
            "status": "ok" if state.ready else ("loading" if state.loading else "error"),
            "ready": state.ready,
            "loading": state.loading,
            "model": model_id,
            "device": state.device,
            "dtype": state.dtype_name,
            "error": state.error,
            "pid": os.getpid(),
        }

    @app.post("/shutdown")
    def shutdown() -> dict:
        log("收到停止请求，正在关闭本地 Qwen3-ASR 服务…")

        def _exit_soon() -> None:
            time.sleep(0.15)
            os._exit(0)

        threading.Thread(target=_exit_soon, daemon=True).start()
        return {"status": "stopping"}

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

        def _run_infer():
            with state.infer_lock:
                return state.model.transcribe(
                    audio=(wav, sr),
                    context=clean_context,
                    language=norm_lang,
                    return_time_stamps=False,
                )

        try:
            results = await asyncio.to_thread(_run_infer)
        except Exception as exc:
            log(f"推理异常: {exc}\n{traceback.format_exc()}")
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

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="Meetily Local Qwen3-ASR Server")
    parser.add_argument("--download-only", action="store_true", help="Only download model weights and exit")
    parser.add_argument("--model", default=MODEL_ID, help="Model ID or local path")
    parser.add_argument("--source", default=DOWNLOAD_SOURCE, help="modelscope or huggingface")
    parser.add_argument("--cache-dir", default=CACHE_DIR, help="Directory to store downloaded model weights")
    parser.add_argument("--host", default=HOST, help="Bind host")
    parser.add_argument("--port", type=int, default=PORT, help="Bind port")
    args = parser.parse_args()

    if args.download_only:
        path = _resolve_model_path(args.model, args.source.lower(), args.cache_dir)
        if not Path(path).exists():
            log(f"模型下载未产生本地目录: {path}")
            sys.exit(1)
        log(f"DOWNLOAD_DONE:{path}")
        return

    import uvicorn

    app = create_app(args.model, args.source.lower(), args.cache_dir, args.host, args.port)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info", access_log=False)


if __name__ == "__main__":
    main()
