#!/usr/bin/env python3
"""Local audio transcription using faster-whisper with word-level timestamps."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

from audio_decode import (
    can_use_cuda,
    compute_wav_audio_timeline,
    is_cuda_error,
    iter_av_chunks,
    iter_wav_chunks,
    load_model,
    register_cuda_dlls,
)

register_cuda_dlls()


def _pick_cuda_batch_size(model_name: str) -> int:
    if os.environ.get("WHISPER_BATCHED", "1").strip() == "0":
        return 0
    override = os.environ.get("WHISPER_BATCH_SIZE", "").strip()
    if override.isdigit():
        return max(0, min(24, int(override)))
    small = (model_name or "base").strip() in {"tiny", "tiny.en", "base", "base.en", "small", "small.en"}
    max_vram_env = os.environ.get("WHISPER_MAX_VRAM_MB", "").strip()
    max_vram = int(max_vram_env) if max_vram_env.isdigit() and int(max_vram_env) > 0 else 0
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=2, check=False,
        )
        free_mb = int(res.stdout.strip().splitlines()[0]) if res.returncode == 0 and res.stdout.strip() else 0
    except Exception:
        free_mb = 0
    if max_vram > 0:
        free_mb = min(free_mb or max_vram, max_vram)
    if small and free_mb >= 2800:
        return 12
    if free_mb >= 2000:
        return 8
    return 4


def _build_batched_pipeline(model, model_name: str, using_cpu: bool):
    if using_cpu:
        return None, 0
    batch_size = _pick_cuda_batch_size(model_name)
    if batch_size <= 1:
        return None, 0
    try:
        from faster_whisper import BatchedInferencePipeline
        return BatchedInferencePipeline(model=model), batch_size
    except Exception:
        return None, 0


def transcribe(audio_path: str, output_path: str, model_name: str = "base", offset_sec: float = 0.0, slice_dur_sec: float = 0.0) -> None:
    using_cpu = not can_use_cuda()
    model = load_model(model_name, force_cpu=using_cpu)
    batched_model, cuda_batch_size = _build_batched_pipeline(model, model_name, using_cpu)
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
        nonlocal model, batched_model, cuda_batch_size, using_cpu
        slice_segs: list = []
        try:
            tx_kwargs = {"beam_size": beam_size, "word_timestamps": True, "vad_filter": vad_filter, "condition_on_previous_text": False}
            vocab_prompt = os.environ.get("CLIPSMITH_WHISPER_PROMPT", "").strip()
            lang_hint = os.environ.get("CLIPSMITH_WHISPER_LANG", "").strip()
            if vocab_prompt:
                tx_kwargs["initial_prompt"] = vocab_prompt
            if lang_hint and lang_hint.lower() != "auto":
                tx_kwargs["language"] = lang_hint
            if vad_filter:
                tx_kwargs["vad_parameters"] = {"min_silence_duration_ms": 450}
            if batched_model is not None and not using_cpu:
                segments_iter, info = batched_model.transcribe(audio_input, batch_size=cuda_batch_size, **tx_kwargs)
            else:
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
                words = [
                    {
                        "start": round(float(w.start) + chunk_offset, 3),
                        "end": round(float(w.end) + chunk_offset, 3),
                        "word": str(w.word),
                        "probability": round(float(getattr(w, "probability", 1.0) or 1.0), 3),
                    }
                    for w in (s.words or [])
                ]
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
            if batched_model is not None and not using_cpu:
                # Step down to single-stream CUDA before abandoning GPU for CPU.
                batched_model = None
                cuda_batch_size = 0
                _transcribe_slice(audio_input, chunk_offset, total_dur_hint, vad_filter, segs, state, audio_timeline)
                return
            if not using_cpu and is_cuda_error(exc):
                using_cpu = True
                batched_model = None
                model = load_model(model_name, force_cpu=True)
                _transcribe_slice(audio_input, chunk_offset, total_dur_hint, vad_filter, segs, state, audio_timeline)
                return
            raise

    def _run(vad_filter: bool, collect_audio: bool):
        segs = list(resumed_segs)
        audio_timeline = list(resumed_timeline) if collect_audio else []
        state = {**resumed_state, "last_log": 0.0, "last_partial": 0.0}
        wav_plan = iter_wav_chunks(audio_path, 1200, offset_sec, slice_dur_sec, resume_from_sec)
        if wav_plan is None:
            wav_plan = iter_av_chunks(audio_path, 1200, offset_sec, slice_dur_sec, resume_from_sec)
        chunk_gen, slice_dur = wav_plan
        state["duration"] = slice_dur
        if resume_from_sec is not None and slice_dur > 0:
            pct = min(99, max(1, int(((resume_from_sec - offset_sec) / slice_dur) * 100)))
            sys.stderr.write(f"[progress] {pct}% (resumed @ {resume_from_sec:.0f}s)\n")
            sys.stderr.flush()
        for arr, chunk_off, dur in chunk_gen:
            if collect_audio:
                audio_timeline.extend(compute_wav_audio_timeline(arr, chunk_off))
            _transcribe_slice(arr, chunk_off, dur, vad_filter, segs, state, audio_timeline)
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
