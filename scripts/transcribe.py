#!/usr/bin/env python3
"""Local audio transcription using faster-whisper with word-level timestamps."""

from __future__ import annotations

import ctypes
import glob
import json
import os
import subprocess
import sys
import time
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


def _register_cuda_dlls() -> None:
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


_register_cuda_dlls()


def _is_cuda_error(exc: BaseException) -> bool:
    msg = str(exc).lower()
    return any(m in msg for m in CUDA_ERR_MARKERS) or "cuda" in msg


def _can_use_cuda() -> bool:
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
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=2, check=False,
        )
        free_mb = int(res.stdout.strip().splitlines()[0]) if res.returncode == 0 and res.stdout.strip() else 0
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

    if force_cpu or not _can_use_cuda():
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


def _compute_wav_audio_timeline(arr: np.ndarray, offset_sec: float) -> list[dict]:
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


def transcribe(audio_path: str, output_path: str, model_name: str = "base", offset_sec: float = 0.0, slice_dur_sec: float = 0.0) -> None:
    using_cpu = not _can_use_cuda()
    model = load_model(model_name, force_cpu=using_cpu)
    try:
        beam_size = max(1, min(10, int(os.environ.get("WHISPER_BEAM_SIZE", "1"))))
    except ValueError:
        beam_size = 1
    partial_path = output_path + ".partial.json"

    resumed_segs: list = []
    resumed_timeline: list = []
    resumed_state = {"language": "en", "language_probability": 1.0, "duration": 0.0}
    resume_from_sec: float | None = None
    last_ckpt_end = offset_sec

    if os.environ.get("CLIPSMITH_WHISPER_RESUME", "1") != "0" and os.path.exists(partial_path):
        try:
            ckpt = json.loads(Path(partial_path).read_text(encoding="utf-8"))
            if (
                ckpt.get("model") == model_name
                and abs(float(ckpt.get("offset_sec", -1.0)) - round(offset_sec, 3)) < 0.05
                and abs(float(ckpt.get("slice_dur_sec", -1.0)) - round(slice_dur_sec, 3)) < 0.05
                and isinstance(ckpt.get("segments"), list)
                and len(ckpt["segments"]) > 0
            ):
                last_ckpt_end = float(ckpt["segments"][-1]["end"])
                if last_ckpt_end > offset_sec + 1.0:
                    resume_from_sec = max(offset_sec, last_ckpt_end - 1.5)
                    resumed_segs = [s for s in ckpt["segments"] if float(s.get("end", 0.0)) <= resume_from_sec + 0.05]
                    cut_end = float(resumed_segs[-1]["end"]) if resumed_segs else offset_sec
                    resumed_timeline = [pt for pt in (ckpt.get("audio_timeline") or []) if float(pt.get("t", 0.0)) < resume_from_sec]
                    resumed_state["language"] = ckpt.get("language") or "en"
                    resumed_state["language_probability"] = float(ckpt.get("language_probability") or 1.0)
                    resumed_state["duration"] = float(ckpt.get("duration") or 0.0)
                    last_ckpt_end = cut_end
        except Exception:
            resumed_segs, resumed_timeline, resume_from_sec = [], [], None

    def _write_partial(segs: list, state: dict, audio_timeline: list) -> None:
        try:
            tmp = partial_path + ".tmp"
            payload_ckpt = {
                "model": model_name,
                "offset_sec": round(offset_sec, 3),
                "slice_dur_sec": round(slice_dur_sec, 3),
                "language": state["language"],
                "language_probability": state["language_probability"],
                "duration": round(state["duration"], 3),
                "segments": segs,
                "audio_timeline": audio_timeline,
            }
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(payload_ckpt, f)
            os.replace(tmp, partial_path)
        except Exception:
            pass

    def _transcribe_slice(audio_input, chunk_offset: float, total_dur_hint: float, vad_filter: bool, segs: list, state: dict, audio_timeline: list):
        nonlocal model, using_cpu
        slice_segs: list = []
        try:
            tx_kwargs = {"beam_size": beam_size, "word_timestamps": True, "vad_filter": vad_filter, "condition_on_previous_text": False}
            if vad_filter:
                tx_kwargs["vad_parameters"] = {"min_silence_duration_ms": 450}
            segments_iter, info = model.transcribe(audio_input, **tx_kwargs)
            state["language"] = getattr(info, "language", state["language"])
            state["language_probability"] = float(getattr(info, "language_probability", state["language_probability"]) or 1.0)
            total_dur = total_dur_hint if total_dur_hint > 0 else float(getattr(info, "duration", 0.0) or 0.0)
            state["duration"] = max(state["duration"], total_dur)

            for s in segments_iter:
                text = (s.text or "").strip()
                if not text:
                    continue
                abs_start = round(float(s.start) + chunk_offset, 3)
                abs_end = round(float(s.end) + chunk_offset, 3)
                if resumed_segs and ((abs_start + abs_end) * 0.5) <= last_ckpt_end:
                    continue
                words = [{"start": round(float(w.start) + chunk_offset, 3), "end": round(float(w.end) + chunk_offset, 3), "word": str(w.word), "probability": round(float(getattr(w, "probability", 1.0) or 1.0), 3)} for w in (s.words or [])]
                slice_segs.append({"start": abs_start, "end": abs_end, "text": text, "words": words})
                now = time.monotonic()
                if total_dur > 0 and (now - state["last_log"] >= 2.0):
                    state["last_log"] = now
                    pct = min(99, int(((abs_end - offset_sec) / total_dur) * 100))
                    sys.stderr.write(f"[progress] {max(0, pct)}% ({abs_end:.0f}s)\n")
                    sys.stderr.flush()
                if now - state["last_partial"] >= 10.0:
                    state["last_partial"] = now
                    _write_partial(segs + slice_segs, state, audio_timeline)
            segs.extend(slice_segs)
            _write_partial(segs, state, audio_timeline)
        except Exception as exc:
            if not using_cpu and _is_cuda_error(exc):
                using_cpu = True
                model = load_model(model_name, force_cpu=True)
                _transcribe_slice(audio_input, chunk_offset, total_dur_hint, vad_filter, segs, state, audio_timeline)
                return
            raise

    def _run(vad_filter: bool, collect_audio: bool):
        segs = list(resumed_segs)
        audio_timeline = list(resumed_timeline) if collect_audio else []
        state = {**resumed_state, "last_log": 0.0, "last_partial": 0.0}
        wav_plan = iter_wav_chunks(audio_path, 1200, offset_sec, slice_dur_sec, resume_from_sec)
        if wav_plan is not None:
            chunk_gen, slice_dur = wav_plan
            state["duration"] = slice_dur
            if resume_from_sec is not None and slice_dur > 0:
                pct = min(99, max(1, int(((resume_from_sec - offset_sec) / slice_dur) * 100)))
                sys.stderr.write(f"[progress] {pct}% (resumed @ {resume_from_sec:.0f}s)\n")
                sys.stderr.flush()
            for arr, chunk_off, dur in chunk_gen:
                if collect_audio:
                    audio_timeline.extend(_compute_wav_audio_timeline(arr, chunk_off))
                _transcribe_slice(arr, chunk_off, dur, vad_filter, segs, state, audio_timeline)
        else:
            _transcribe_slice(audio_path, 0.0, 0.0, vad_filter, segs, state, audio_timeline)
        return segs, state, audio_timeline

    segments, state, audio_timeline = _run(True, True)
    if not segments:
        resumed_segs, resumed_timeline, resume_from_sec = [], [], None
        segments, state, _ = _run(False, False)

    payload = {
        "model": model_name,
        "language": state["language"],
        "language_probability": round(float(state["language_probability"]), 3),
        "duration": round(float(state["duration"]), 3),
        "segments": segments,
        "audio_timeline": audio_timeline,
    }
    tmp_out = output_path + ".tmp"
    Path(tmp_out).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_out, output_path)
    try:
        os.remove(partial_path)
    except OSError:
        pass


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: transcribe.py <audio_path> <output_json_path> [model_name] [offset_sec] [slice_dur_sec]\n")
        sys.exit(2)
    off = float(sys.argv[4]) if len(sys.argv) > 4 else 0.0
    dur = float(sys.argv[5]) if len(sys.argv) > 5 else 0.0
    transcribe(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else "base", off, dur)
