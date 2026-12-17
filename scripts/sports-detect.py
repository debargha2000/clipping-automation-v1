#!/usr/bin/env python3
"""
Sports moment detector for soccer/basketball streams using lightweight PyAV + NumPy
acoustic crowd/whistle and camera-pan/celebration signals.
"""

from __future__ import annotations

import json
import sys
from typing import Dict, List

import av
import numpy as np


def detect_sports_moments(video_path: str, sport: str = "soccer") -> List[Dict]:
    """Scan audio crowd-roar/whistle energy + visual camera pan/motion bursts to emit sports events."""
    events: List[Dict] = []
    container = av.open(video_path)
    try:
        duration_sec = float((container.duration or 0) / av.time_base)
        vstream = container.streams.video[0] if container.streams.video else None
        astream = container.streams.audio[0] if container.streams.audio else None

        audio_rms_bins: Dict[int, float] = {}
        whistle_bins: Dict[int, float] = {}
        if astream:
            resampler = av.AudioResampler(format="flt", layout="mono", rate=16000)
            for frame in container.decode(audio=0):
                pts = int(float(frame.pts * astream.time_base)) if frame.pts is not None and astream.time_base else 0
                arr = resampler.resample(frame)[0].to_ndarray().reshape(-1)
                if arr.size == 0:
                    continue
                rms = float(np.sqrt(np.mean(arr ** 2)))
                audio_rms_bins[pts] = max(audio_rms_bins.get(pts, 0.0), rms)
                if arr.size >= 512:
                    spec = np.abs(np.fft.rfft(arr[:512]))
                    # High whistle band (~2.5-4.5kHz out of 8kHz Nyquist -> indices 80..144)
                    wh = float(np.mean(spec[80:145])) / (float(np.mean(spec)) + 1e-5)
                    whistle_bins[pts] = max(whistle_bins.get(pts, 0.0), wh)

        visual_bins: Dict[int, float] = {}
        if vstream:
            container.seek(0)
            prev_luma = None
            last_sec = -1
            for frame in container.decode(video=0):
                sec = int(float(frame.pts * vstream.time_base)) if frame.pts is not None and vstream.time_base else 0
                if sec == last_sec:
                    continue
                last_sec = sec
                rgb = frame.reformat(width=160, height=90, format="rgb24").to_ndarray()
                luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
                diff = float(np.mean(np.abs(luma - prev_luma)) / 255.0) if prev_luma is not None else 0.0
                prev_luma = luma
                visual_bins[sec] = min(1.0, diff * 4.5)

        max_sec = int(max([duration_sec, *(audio_rms_bins.keys() or [0]), *(visual_bins.keys() or [0])]))
        rms_vals = list(audio_rms_bins.values()) or [0.05]
        rms_med = float(np.median(rms_vals)) or 0.05

        for sec in range(0, max(1, max_sec + 1)):
            roar = audio_rms_bins.get(sec, 0.0) / max(1e-4, rms_med)
            wh = whistle_bins.get(sec, 0.0)
            vis = visual_bins.get(sec, 0.0)
            score = min(1.0, (min(3.0, roar) / 3.0) * 0.45 + min(1.0, vis) * 0.35 + min(1.0, wh / 3.0) * 0.20)
            if score < 0.42:
                continue
            if events and sec - events[-1]["peak_sec"] < 8:
                if score > events[-1]["confidence"]:
                    events[-1]["peak_sec"] = sec
                    events[-1]["confidence"] = round(score, 3)
                continue
            ev_type = "card" if wh > 2.4 else ("basket" if sport == "basketball" else ("goal" if roar >= 1.7 and vis >= 0.3 else ("save" if vis >= 0.35 else "big_chance")))
            pre = 15 if ev_type == "goal" else 10
            post = 30 if ev_type == "goal" else 15
            events.append({
                "type": ev_type,
                "sport": sport,
                "peak_sec": sec,
                "start_sec": max(0, sec - pre),
                "end_sec": min(max(sec + 2, max_sec), sec + post),
                "confidence": round(score, 3),
                "roar_ratio": round(roar, 2),
                "visual_burst": round(vis, 3),
            })
    finally:
        container.close()
    return events


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: sports-detect.py <video_path> [soccer|basketball]\n")
        sys.exit(2)
    vid = sys.argv[1]
    sp = sys.argv[2] if len(sys.argv) > 2 else "soccer"
    sys.stdout.write(json.dumps({"sport": sp, "events": detect_sports_moments(vid, sp)}))
