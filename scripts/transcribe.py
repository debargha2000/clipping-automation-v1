#!/usr/bin/env python3
"""Local audio transcription using faster-whisper with word-level timestamps."""

from __future__ import annotations

import ctypes
import json
import os
import sys
import time
import wave
from pathlib import Path

import numpy as np


CUDA_ERR_MARKERS = (
    "cublas",
    "cudnn",
    "cudart",
    "cannot be loaded",
    "cannot open shared object",
    "no cuda-capable device",
    "cuda driver version is insufficient",
)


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


_KNOWN_MODELS = {
    "tiny", "tiny.en", "base", "base.en", "small", "small.en",
    "medium", "medium.en", "large", "large-v1", "large-v2", "large-v3",
    "large-v3-turbo", "turbo", "distil-large-v2", "distil-medium.en",
    "distil-small.en", "distil-large-v3",
}


def _validate_model_name(model_name: str) -> str:
    name = (model_name or "base").strip()
    if "/" in name or name in _KNOWN_MODELS:
        return name
    raise ValueError(
        f"Unknown Whisper model {name!r}. Use one of: {', '.join(sorted(_KNOWN_MODELS))} "
        "or a Hugging Face repo id like 'org/model'."
    )


def load_model(model_name: str, force_cpu: bool = False):
    from faster_whisper import WhisperModel

    model_name = _validate_model_name(model_name)

    def _init(device: str, compute_type: str):
        try:
            return WhisperModel(model_name, device=device, compute_type=compute_type, local_files_only=True)
        except Exception as exc:
            # Only fall back to a network download when the local cache simply
            # doesn't have the model; surface every other error as-is.
            msg = str(exc).lower()
            cache_miss_markers = (
                "not found",
                "no such file",
                "does not exist",
                "localentrynotfound",
                "couldn't find",
                "repository not found",
            )
            if any(m in msg for m in cache_miss_markers):
                sys.stderr.write(f"Whisper model {model_name!r} not in local cache ({exc}); attempting download…\n")
                sys.stderr.flush()
                return WhisperModel(model_name, device=device, compute_type=compute_type, local_files_only=False)
            raise

    if force_cpu or not _can_use_cuda():
        return _init("cpu", "int8")

    try:
        return _init("auto", "auto")
    except Exception as exc:
        if _is_cuda_error(exc):
            return _init("cpu", "int8")
        try:
            return _init("cpu", "int8")
        except Exception:
            raise exc


def iter_wav_chunks(audio_path: str, chunk_seconds: int = 1200):
    """Yield (float32_samples, offset_sec, total_duration_sec) for 16kHz mono PCM16 WAVs.

    Chunking keeps RAM bounded (~76 MB per 20-minute chunk) and avoids calling
    faster-whisper's decode_audio(file_path), which triggers PyAV 19's
    incompatible `av.open(..., metadata_errors='ignore')` TypeError on >256 MB WAVs.
    """
    if not audio_path.lower().endswith(".wav"):
        return None
    try:
        with wave.open(audio_path, "rb") as wf:
            if wf.getnchannels() != 1 or wf.getframerate() != 16000 or wf.getsampwidth() != 2:
                return None
            total_frames = wf.getnframes()
            total_dur = total_frames / 16000.0
    except Exception:
        return None

    def _gen():
        frames_per_chunk = max(16000, int(chunk_seconds) * 16000)
        with wave.open(audio_path, "rb") as wf:
            offset_frames = 0
            while offset_frames < total_frames:
                raw = wf.readframes(frames_per_chunk)
                if not raw:
                    break
                arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
                yield arr, offset_frames / 16000.0, total_dur
                offset_frames += len(arr)

    return _gen(), total_dur


def _write_partial(partial_path: str, model_name: str, language: str, duration: float, segments: list, final: bool = False) -> None:
    """Checkpoint progress to <output>.partial.json so a long run is not all-or-nothing."""
    try:
        payload = {
            "model": model_name,
            "language": language,
            "duration": round(float(duration or 0.0), 3),
            "partial": not final,
            "segments": segments,
        }
        tmp = partial_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        os.replace(tmp, partial_path)
    except Exception:
        pass  # progress checkpointing must never kill the run


def _compute_wav_audio_timeline(arr: np.ndarray, offset_sec: float) -> list[dict]:
    """Summarize 16kHz float32 PCM samples into 1-second RMS/peak dB buckets."""
    sr = 16000
    total = len(arr)
    entries: list[dict] = []
    for start_idx in range(0, total, sr):
        end_idx = min(total, start_idx + sr)
        if end_idx - start_idx < sr // 4:
            continue
        frame = arr[start_idx:end_idx]
        rms = float(np.sqrt(np.mean(frame * frame)))
        peak = float(np.max(np.abs(frame)))
        rms_db = round(20.0 * float(np.log10(max(rms, 1e-6))), 2)
        peak_db = round(20.0 * float(np.log10(max(peak, 1e-6))), 2)
        t = round(offset_sec + (start_idx / sr), 2)
        entries.append({"t": t, "rms_db": rms_db, "peak_db": peak_db})
    return entries


def transcribe(audio_path: str, output_path: str, model_name: str = "base") -> None:
    using_cpu = not _can_use_cuda()
    model = load_model(model_name, force_cpu=using_cpu)

    try:
        beam_size = max(1, min(10, int(os.environ.get("WHISPER_BEAM_SIZE", "1"))))
    except ValueError:
        sys.stderr.write(f"Invalid WHISPER_BEAM_SIZE={os.environ.get('WHISPER_BEAM_SIZE')!r}; using 1\n")
        beam_size = 1
    partial_path = output_path + ".partial.json"

    def _transcribe_slice(audio_input, offset_sec: float, total_dur_hint: float, vad_filter: bool, segs: list, state: dict):
        nonlocal model, using_cpu
        slice_segs: list = []
        try:
            segments_iter, info = model.transcribe(
                audio_input,
                beam_size=beam_size,
                word_timestamps=True,
                vad_filter=vad_filter,
                condition_on_previous_text=True,
            )
            state["language"] = getattr(info, "language", state["language"])
            state["language_probability"] = float(getattr(info, "language_probability", state["language_probability"]) or 1.0)
            total_dur = total_dur_hint if total_dur_hint > 0 else float(getattr(info, "duration", 0.0) or 0.0)
            state["duration"] = max(state["duration"], total_dur)

            for s in segments_iter:
                words = []
                for w in (s.words or []):
                    words.append(
                        {
                            "start": round(float(w.start) + offset_sec, 3),
                            "end": round(float(w.end) + offset_sec, 3),
                            "word": str(w.word),
                            "probability": round(float(getattr(w, "probability", 1.0) or 1.0), 3),
                        }
                    )
                text = (s.text or "").strip()
                if not text:
                    continue
                abs_end = round(float(s.end) + offset_sec, 3)
                slice_segs.append(
                    {
                        "start": round(float(s.start) + offset_sec, 3),
                        "end": abs_end,
                        "text": text,
                        "words": words,
                    }
                )
                now = time.monotonic()
                if total_dur > 0 and (now - state["last_log"] >= 2.0):
                    state["last_log"] = now
                    pct = min(99, int((abs_end / total_dur) * 100))
                    sys.stderr.write(f"[progress] {pct}% ({abs_end:.0f}s / {total_dur:.0f}s)\n")
                    sys.stderr.flush()
                if now - state["last_partial"] >= 10.0:
                    state["last_partial"] = now
                    _write_partial(partial_path, model_name, state["language"], state["duration"], segs + slice_segs)
            segs.extend(slice_segs)
        except Exception as exc:
            if not using_cpu and _is_cuda_error(exc):
                sys.stderr.write("CUDA runtime unavailable during inference; falling back to CPU int8\n")
                sys.stderr.flush()
                using_cpu = True
                model = load_model(model_name, force_cpu=True)
                _transcribe_slice(audio_input, offset_sec, total_dur_hint, vad_filter, segs, state)
                return
            raise

    def _run_full(vad_filter: bool, collect_audio: bool = False):
        segs: list = []
        audio_timeline: list[dict] = []
        state = {"language": "en", "language_probability": 1.0, "duration": 0.0, "last_log": 0.0, "last_partial": 0.0}
        wav_plan = iter_wav_chunks(audio_path)
        if wav_plan is not None:
            chunk_gen, total_dur = wav_plan
            state["duration"] = total_dur
            for arr, offset_sec, dur in chunk_gen:
                if collect_audio:
                    audio_timeline.extend(_compute_wav_audio_timeline(arr, offset_sec))
                before_len = len(segs)
                _transcribe_slice(arr, offset_sec, dur, vad_filter, segs, state)
                # If VAD suppressed everything inside a quiet chunk on retry-less pass, keep going; global empty fallback runs below.
                if len(segs) > before_len:
                    _write_partial(partial_path, model_name, state["language"], state["duration"], segs)
        else:
            _transcribe_slice(audio_path, 0.0, 0.0, vad_filter, segs, state)
            _write_partial(partial_path, model_name, state["language"], state["duration"], segs)
        return segs, state, audio_timeline

    segments, state, audio_timeline = _run_full(vad_filter=True, collect_audio=True)
    if not segments:
        segments, state, _ = _run_full(vad_filter=False, collect_audio=False)

    payload = {
        "model": model_name,
        "language": state["language"],
        "language_probability": round(float(state["language_probability"]), 3),
        "duration": round(float(state["duration"]), 3),
        "segments": segments,
        "audio_timeline": audio_timeline,
    }
    Path(output_path).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.remove(partial_path)
    except OSError:
        pass


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: transcribe.py <audio_path> <output_json_path> [model_name]\n")
        sys.exit(2)
    audio = sys.argv[1]
    out = sys.argv[2]
    model_arg = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else "base"
    transcribe(audio, out, model_arg)
