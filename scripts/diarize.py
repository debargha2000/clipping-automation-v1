#!/usr/bin/env python3
"""Speaker diarization using pyannote (when installed+authenticated) or fast PyAV+NumPy acoustic clustering."""

from __future__ import annotations

import json
import os
import sys
import wave
from pathlib import Path
import numpy as np


def _load_wav_mono(audio_path: str, sr_target: int = 16000) -> tuple[np.ndarray, int]:
    ext = Path(audio_path).suffix.lower()
    if ext == ".wav":
        with wave.open(audio_path, "rb") as wf:
            sr = wf.getframerate()
            ch = wf.getnchannels()
            raw = wf.readframes(wf.getnframes())
            pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            if ch > 1:
                pcm = pcm.reshape(-1, ch).mean(axis=1)
            return pcm, sr
    import av
    samples = []
    container = av.open(audio_path)
    try:
        resampler = av.audio.resampler.AudioResampler(format="flt", layout="mono", rate=sr_target)
        for frame in container.decode(audio=0):
            for out in resampler.resample(frame):
                samples.append(out.to_ndarray().reshape(-1))
    finally:
        container.close()
    return (np.concatenate(samples).astype(np.float32) if samples else np.zeros(0, dtype=np.float32)), sr_target


def _segment_embedding(pcm: np.ndarray, sr: int, start_sec: float, end_sec: float) -> np.ndarray | None:
    s0 = max(0, int(start_sec * sr))
    s1 = min(len(pcm), int(end_sec * sr))
    win = pcm[s0:s1]
    if len(win) < max(400, int(sr * 0.25)):
        return None
    win = win - float(np.mean(win))
    rms = float(np.sqrt(np.mean(win * win))) + 1e-6
    win = win / rms
    frame_len = min(len(win), 1024)
    hop = max(256, frame_len // 2)
    bands = []
    freqs = np.fft.rfftfreq(frame_len, d=1.0 / sr)
    edges = np.array([80, 180, 300, 500, 800, 1200, 2000, 3200, 5000, 7500], dtype=np.float32)
    hann = np.hanning(frame_len).astype(np.float32)
    for pos in range(0, len(win) - frame_len + 1, hop):
        spec = np.abs(np.fft.rfft(win[pos:pos + frame_len] * hann))
        energy = float(np.sum(spec))
        if energy <= 1e-5:
            continue
        vec = [float(np.log1p(np.mean(spec[(freqs >= edges[i]) & (freqs < edges[i + 1])] ** 2))) for i in range(len(edges) - 1)]
        zcr = float(np.mean(np.abs(np.diff(np.signbit(win[pos:pos + frame_len])))))
        centroid = float(np.sum(freqs * spec) / energy) / max(1.0, sr * 0.5)
        vec.extend([zcr * 4.0, centroid * 4.0])
        bands.append(vec)
    if not bands:
        return None
    emb = np.mean(np.array(bands, dtype=np.float32), axis=0)
    norm = float(np.linalg.norm(emb))
    return emb / norm if norm > 1e-6 else None


def _kmeans_cosine(embs: np.ndarray, max_k: int = 4) -> list[int]:
    n = len(embs)
    if n <= 1:
        return [0] * n
    best_labels = [0] * n
    best_score = -1.0
    for k in range(1, min(max_k, n) + 1):
        idxs = np.linspace(0, n - 1, num=k, dtype=int)
        centers = embs[idxs].copy()
        labels = np.zeros(n, dtype=int)
        for _ in range(10):
            sims = embs @ centers.T
            labels = np.argmax(sims, axis=1)
            for c in range(k):
                pts = embs[labels == c]
                if len(pts) > 0:
                    m = pts.mean(axis=0)
                    nm = float(np.linalg.norm(m))
                    if nm > 1e-6:
                        centers[c] = m / nm
        if k == 1:
            best_labels = labels.tolist()
            avg_intra = float(np.mean(np.sum(embs * centers[labels], axis=1)))
            if avg_intra >= 0.965:
                return best_labels
            best_score = avg_intra
        else:
            avg_sim = float(np.mean([float(embs[i] @ centers[labels[i]]) for i in range(n)]))
            pair_sep = 1.0 - float(np.mean(centers @ centers.T))
            score = avg_sim + pair_sep * 0.35 - (k * 0.04)
            if score > best_score and len(set(labels.tolist())) == k:
                best_score = score
                best_labels = labels.tolist()
    return best_labels


def diarize(audio_path: str, segments_path: str, max_speakers: int = 4) -> dict:
    segs = json.loads(Path(segments_path).read_text(encoding="utf-8"))
    if not isinstance(segs, list) or not segs:
        return {"engine": "numpy", "speakers": [], "segments": []}

    token = os.environ.get("HF_TOKEN") or os.environ.get("PYANNOTE_AUTH_TOKEN")
    if token and os.environ.get("CLIPSMITH_DIARIZE_PYANNOTE", "1") != "0":
        try:
            from pyannote.audio import Pipeline  # type: ignore
            pipe = Pipeline.from_pretrained("pyannote/speaker-diarization-3.1", use_auth_token=token)
            diar = pipe(audio_path, max_speakers=max_speakers)
            turns = [(float(t.start), float(t.end), str(spk)) for t, _, spk in diar.itertracks(yield_label=True)]
            for s in segs:
                s0, s1 = float(s.get("start", s.get("start_sec", 0))), float(s.get("end", s.get("end_sec", 0)))
                best_spk, best_ov = "SPEAKER_00", -1.0
                for t0, t1, spk in turns:
                    ov = min(s1, t1) - max(s0, t0)
                    if ov > best_ov:
                        best_ov, best_spk = ov, spk
                s["speaker"] = best_spk
            return {"engine": "pyannote", "speakers": sorted({s["speaker"] for s in segs}), "segments": segs}
        except Exception:
            pass

    pcm, sr = _load_wav_mono(audio_path)
    valid_idx, embs = [], []
    for i, s in enumerate(segs):
        s0 = float(s.get("start", s.get("start_sec", 0)))
        s1 = float(s.get("end", s.get("end_sec", s0 + 0.5)))
        emb = _segment_embedding(pcm, sr, s0, s1)
        if emb is not None:
            valid_idx.append(i)
            embs.append(emb)

    if not embs:
        for s in segs:
            s["speaker"] = "SPEAKER_00"
        return {"engine": "numpy", "speakers": ["SPEAKER_00"], "segments": segs}

    labels = _kmeans_cosine(np.array(embs, dtype=np.float32), max_k=max(1, min(6, max_speakers)))
    for i, lbl in zip(valid_idx, labels):
        segs[i]["speaker"] = f"SPEAKER_{lbl:02d}"
    last_spk = "SPEAKER_00"
    for s in segs:
        if not s.get("speaker"):
            s["speaker"] = last_spk
        else:
            last_spk = s["speaker"]
    return {"engine": "numpy", "speakers": sorted({s["speaker"] for s in segs}), "segments": segs}


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: diarize.py <audio_or_media_path> <segments_json> [max_speakers]\n")
        sys.exit(2)
    max_s = int(sys.argv[3]) if len(sys.argv) > 3 else 4
    out = diarize(sys.argv[1], sys.argv[2], max_speakers=max_s)
    sys.stdout.write(json.dumps(out))
