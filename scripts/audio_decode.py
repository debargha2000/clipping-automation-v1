"""CUDA setup, model loading, and 16kHz mono float32 audio chunk decoders for faster-whisper."""

from __future__ import annotations

import ctypes
import glob
import math
import os
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

CUDA_ERR_MARKERS = (
    "cublas", "cudnn", "cudart", "cannot be loaded",
    "cannot open shared object", "no cuda-capable device",
    "cuda driver version is insufficient",
)
_KNOWN_MODELS = {
    "tiny", "tiny.en", "base", "base.en", "small", "small.en",
    "medium", "medium.en", "large", "large-v1", "large-v2", "large-v3",
    "large-v3-turbo", "turbo", "distil-large-v2", "distil-medium.en",
    "distil-small.en", "distil-large-v3",
}


def register_cuda_dlls() -> None:
    """Register wheel-installed NVIDIA CUDA/cuDNN bin directories on Windows before ctranslate2 loads."""
    if sys.platform != "win32":
        return
    base = Path(sys.prefix) / "Lib" / "site-packages" / "nvidia"
    if not base.exists():
        return
    dirs = [p for p in glob.glob(str(base / "*" / "bin")) if os.path.isdir(p)]
    if not dirs:
        return
    cur_path = os.environ.get("PATH", "")
    missing = [d for d in dirs if d not in cur_path]
    if missing:
        os.environ["PATH"] = os.pathsep.join(missing) + os.pathsep + cur_path
    if hasattr(os, "add_dll_directory"):
        for d in dirs:
            try:
                os.add_dll_directory(d)
            except OSError:
                pass


def is_cuda_error(exc: BaseException) -> bool:
    msg = str(exc).lower()
    return any(m in msg for m in CUDA_ERR_MARKERS) or "cuda" in msg


def can_use_cuda() -> bool:
    if os.environ.get("WHISPER_DEVICE", "").strip().lower() == "cpu":
        return False
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() <= 0:
            return False
        if sys.platform == "win32":
            ctypes.WinDLL("cublas64_12.dll")
        return True
    except Exception:
        return False


def _pick_cuda_compute_type(model_name: str) -> str:
    override = os.environ.get("WHISPER_COMPUTE_TYPE", "").strip().lower()
    if override:
        return override
    small = model_name in {"tiny", "tiny.en", "base", "base.en", "small", "small.en"}
    max_vram_env = os.environ.get("WHISPER_MAX_VRAM_MB", "").strip()
    max_vram = int(max_vram_env) if max_vram_env.isdigit() and int(max_vram_env) > 0 else 0
    if max_vram > 0 and max_vram <= 4200 and not small:
        return "int8_float16"
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=2, check=False,
        )
        free_mb = int(res.stdout.strip().splitlines()[0]) if res.returncode == 0 and res.stdout.strip() else 0
        if max_vram > 0:
            free_mb = min(free_mb or max_vram, max_vram)
        if small and free_mb >= 3000:
            return "float16"
    except Exception:
        pass
    return "int8_float16"


def load_model(model_name: str, force_cpu: bool = False):
    from faster_whisper import WhisperModel

    name = (model_name or "base").strip()
    if "/" not in name and name not in _KNOWN_MODELS:
        raise ValueError(f"Unknown Whisper model {name!r}.")

    try:
        cpu_threads = max(2, min(16, int(os.environ.get("WHISPER_THREADS", "") or 0)))
    except ValueError:
        cpu_threads = 0
    if cpu_threads == 0:
        cpu_threads = min(14, max(4, (os.cpu_count() or 8) - 2))

    def _init(device: str, compute_type: str):
        kwargs = {"device": device, "compute_type": compute_type, "local_files_only": True}
        if device == "cpu":
            kwargs["cpu_threads"] = cpu_threads
        try:
            return WhisperModel(name, **kwargs)
        except Exception as exc:
            msg = str(exc).lower()
            markers = ("not found", "no such file", "does not exist", "localentrynotfound", "couldn't find", "repository not found")
            if any(m in msg for m in markers):
                kwargs["local_files_only"] = False
                return WhisperModel(name, **kwargs)
            raise

    if force_cpu or not can_use_cuda():
        return _init("cpu", "int8")
    try:
        return _init("cuda", _pick_cuda_compute_type(name))
    except Exception:
        return _init("cpu", "int8")


def iter_wav_chunks(audio_path: str, chunk_seconds: int = 1200, offset_sec: float = 0.0, slice_dur_sec: float = 0.0, resume_abs_sec: float | None = None):
    if not audio_path.lower().endswith(".wav"):
        return None
    try:
        with wave.open(audio_path, "rb") as wf:
            if wf.getnchannels() != 1 or wf.getframerate() != 16000 or wf.getsampwidth() != 2:
                return None
            total_frames = wf.getnframes()
    except Exception:
        return None

    base_start = max(0, min(total_frames, int(round(offset_sec * 16000))))
    end_frame = total_frames if slice_dur_sec <= 0 else min(total_frames, base_start + int(round(slice_dur_sec * 16000)))
    slice_dur = max(0.0, (end_frame - base_start) / 16000.0)
    eff_sec = max(offset_sec, resume_abs_sec) if resume_abs_sec is not None else offset_sec
    start_frame = max(base_start, min(end_frame, int(round(eff_sec * 16000))))

    def _gen():
        frames_per_chunk = max(16000, int(chunk_seconds) * 16000)
        with wave.open(audio_path, "rb") as wf:
            wf.setpos(start_frame)
            pos = start_frame
            while pos < end_frame:
                to_read = min(frames_per_chunk, end_frame - pos)
                raw = wf.readframes(to_read)
                if not raw:
                    break
                arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
                yield arr, pos / 16000.0, slice_dur
                pos += len(arr)

    return _gen(), slice_dur


def iter_av_chunks(audio_path: str, chunk_seconds: int = 1200, offset_sec: float = 0.0, slice_dur_sec: float = 0.0, resume_abs_sec: float | None = None):
    """Streamed 16kHz mono float32 decoder using PyAV directly (safe with av>=14)."""
    import av

    container = av.open(audio_path, mode="r")
    try:
        if not container.streams.audio:
            raise RuntimeError(f"No audio stream found in {audio_path}")
        raw_dur = float(container.duration / av.time_base) if container.duration else 0.0
    finally:
        container.close()

    base_start = max(0.0, float(offset_sec))
    slice_end = (base_start + slice_dur_sec) if slice_dur_sec > 0 else (raw_dur if raw_dur > 0 else float("inf"))
    eff_start = max(base_start, float(resume_abs_sec)) if resume_abs_sec is not None else base_start
    slice_dur = max(0.0, (slice_end - base_start)) if math.isfinite(slice_end) else 0.0

    def _gen():
        resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
        c = av.open(audio_path, mode="r")
        buf = np.empty(0, dtype=np.float32)
        chunk_start = eff_start
        frames_per_chunk = max(16000, int(chunk_seconds) * 16000)
        try:
            stream = c.streams.audio[0]
            if eff_start > 1.0:
                c.seek(int(max(0.0, eff_start - 0.5) * av.time_base), any_frame=False, backward=True)
            for frame in c.decode(stream):
                pts = float(frame.pts * stream.time_base) if frame.pts is not None and stream.time_base is not None else chunk_start
                for rf in resampler.resample(frame):
                    pcm = rf.to_ndarray().reshape(-1).astype(np.float32) / 32768.0
                    rf_end = pts + len(pcm) / 16000.0
                    if rf_end <= eff_start:
                        continue
                    if pts < eff_start:
                        pcm = pcm[int(round((eff_start - pts) * 16000)):]
                        pts = eff_start
                    if pts >= slice_end:
                        break
                    if pts + len(pcm) / 16000.0 > slice_end:
                        pcm = pcm[:max(0, int(round((slice_end - pts) * 16000)))]
                    if len(pcm) == 0:
                        continue
                    if len(buf) == 0:
                        chunk_start = pts
                    buf = np.concatenate([buf, pcm])
                    while len(buf) >= frames_per_chunk:
                        yield buf[:frames_per_chunk], chunk_start, slice_dur
                        buf = buf[frames_per_chunk:]
                        chunk_start += frames_per_chunk / 16000.0
                if pts >= slice_end:
                    break
            for rf in resampler.resample(None):
                pcm = rf.to_ndarray().reshape(-1).astype(np.float32) / 32768.0
                if len(pcm) > 0:
                    buf = np.concatenate([buf, pcm])
            if len(buf) > 0:
                yield buf, chunk_start, slice_dur
        finally:
            c.close()

    return _gen(), slice_dur


def compute_wav_audio_timeline(arr: np.ndarray, offset_sec: float) -> list[dict]:
    sr = 16000
    entries: list[dict] = []
    for start_idx in range(0, len(arr), sr):
        end_idx = min(len(arr), start_idx + sr)
        if end_idx - start_idx < sr // 4:
            continue
        frame = arr[start_idx:end_idx]
        rms = float(np.sqrt(np.mean(frame * frame)))
        peak = float(np.max(np.abs(frame)))
        entries.append({
            "t": round(offset_sec + (start_idx / sr), 2),
            "rms_db": round(20.0 * float(np.log10(max(rms, 1e-6))), 2),
            "peak_db": round(20.0 * float(np.log10(max(peak, 1e-6))), 2),
        })
    return entries
