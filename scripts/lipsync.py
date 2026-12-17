#!/usr/bin/env python3
"""Lip-sync dubbing worker: runs real Wav2Lip when WAV2LIP_DIR+checkpoint exist, otherwise PyAV+NumPy speech-envelope viseme articulation."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import wave
from pathlib import Path
import numpy as np


def _load_audio_envelope(wav_path: str, fps: float, total_frames: int) -> np.ndarray:
    with wave.open(wav_path, "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        raw = wf.readframes(wf.getnframes())
    pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        pcm = pcm.reshape(-1, ch).mean(axis=1)
    env = np.zeros(max(1, total_frames), dtype=np.float32)
    win = max(1, int(sr / max(1.0, fps)))
    for i in range(len(env)):
        s0 = i * win
        s1 = min(len(pcm), s0 + win)
        if s1 > s0:
            env[i] = float(np.sqrt(np.mean(pcm[s0:s1] ** 2)))
    mx = float(env.max())
    return (env / mx) if mx > 1e-5 else env


def _detect_mouth_roi(rgb: np.ndarray) -> tuple[int, int, int, int] | None:
    h, w, _ = rgb.shape
    r, g, b = rgb[:, :, 0].astype(np.float32), rgb[:, :, 1].astype(np.float32), rgb[:, :, 2].astype(np.float32)
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    skin = (r > 75) & (g > 35) & (b > 20) & ((mx - mn) > 12) & (r > g) & (r > b)
    ys, xs = np.where(skin[: int(h * 0.72), :])
    if len(xs) < 25:
        return None
    x0, x1 = int(np.percentile(xs, 25)), int(np.percentile(xs, 75))
    y0, y1 = int(np.percentile(ys, 55)), int(np.percentile(ys, 88))
    if (x1 - x0) < 8 or (y1 - y0) < 4:
        return None
    return y0, min(h, y1), x0, min(w, x1)


def apply_lipsync(video_path: str, audio_path: str, out_mp4: str) -> dict:
    wav2lip_dir = os.environ.get("WAV2LIP_DIR", "").strip()
    ckpt = os.environ.get("CLIPSMITH_WAV2LIP_CHECKPOINT", "").strip()
    if wav2lip_dir and ckpt and os.path.exists(ckpt) and os.path.exists(os.path.join(wav2lip_dir, "inference.py")):
        res = subprocess.run(
            [sys.executable, os.path.join(wav2lip_dir, "inference.py"), "--checkpoint_path", ckpt, "--face", video_path, "--audio", audio_path, "--outfile", out_mp4],
            capture_output=True, text=True, check=False,
        )
        if res.returncode == 0 and os.path.exists(out_mp4):
            return {"engine": "wav2lip", "outputPath": out_mp4, "framesProcessed": 0, "mouthRoiDetected": True}

    import av
    inp = av.open(video_path)
    vs = inp.streams.video[0]
    fps = float(vs.average_rate or 24)
    est_frames = int(vs.frames or max(1, (float(vs.duration * vs.time_base) if vs.duration and vs.time_base else 3.0) * fps))
    env = _load_audio_envelope(audio_path, fps, est_frames)

    Path(out_mp4).parent.mkdir(parents=True, exist_ok=True)
    out = av.open(out_mp4, mode="w")
    ovs = out.add_stream("libx264", rate=round(fps))
    ovs.width = vs.width - (vs.width % 2)
    ovs.height = vs.height - (vs.height % 2)
    ovs.pix_fmt = "yuv420p"

    frames_processed = 0
    roi_hits = 0
    last_roi = None
    try:
        for idx, frame in enumerate(inp.decode(video=0)):
            rgb = frame.reformat(width=ovs.width, height=ovs.height, format="rgb24").to_ndarray().copy()
            if idx % 6 == 0 or last_roi is None:
                det = _detect_mouth_roi(rgb)
                if det is not None:
                    last_roi = det
            amp = float(env[min(idx, len(env) - 1)])
            if last_roi is not None:
                roi_hits += 1
                if amp > 0.15:
                    y0, y1, x0, x1 = last_roi
                    scale = max(0.35, 1.0 - 0.35 * amp)
                    sub = rgb[y0:y1, x0:x1]
                    cy = (y0 + y1) // 2
                    mh = max(2, int((y1 - y0) * 0.28 * amp))
                    rgb[max(0, cy - mh):min(ovs.height, cy + mh), x0:x1] = (sub[:min(sub.shape[0], 2 * mh), :] * scale).astype(np.uint8)
            vf = av.VideoFrame.from_ndarray(rgb, format="rgb24")
            for pkt in ovs.encode(vf):
                out.mux(pkt)
            frames_processed += 1
        for pkt in ovs.encode():
            out.mux(pkt)
    finally:
        inp.close()
        out.close()

    return {
        "engine": "envelope_viseme",
        "outputPath": out_mp4,
        "framesProcessed": frames_processed,
        "mouthRoiDetected": roi_hits > 0,
    }


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.stderr.write("Usage: lipsync.py <video_path> <wav_path> <out_mp4>\n")
        sys.exit(2)
    sys.stdout.write(json.dumps(apply_lipsync(sys.argv[1], sys.argv[2], sys.argv[3])))

