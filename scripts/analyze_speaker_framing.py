#!/usr/bin/env python3
"""
Speaker-aware dynamic crop analysis using YuNet/PyAV face tracking + diarized transcript segments.
Supports single-speaker cut tracking, 2-4 speaker split layouts, and corner webcam detection.
"""

from __future__ import annotations

import json
import os
import sys
from typing import Dict, List

import av
import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from analyze_framing import analyze_framing
from speaker_crops import compute_dual_speaker_layout, compute_speaker_crops
from speaker_tracks import compute_speaker_tracks


def analyze_speaker_aware_framing(
    video_path: str,
    start_sec: float,
    duration_sec: float,
    diarized_segments: List[Dict],
    video_width: int,
    video_height: int,
    smoothing_sec: float = 0.45,
    min_speaker_duration: float = 1.5,
) -> Dict:
    """Analyze framing with speaker awareness; falls back cleanly to salience framing if empty."""
    valid_segments = [
        seg for seg in (diarized_segments or [])
        if float(seg.get("end", seg.get("end_sec", 0))) - float(seg.get("start", seg.get("start_sec", 0))) >= min_speaker_duration
    ]
    if not valid_segments:
        base = analyze_framing(video_path, start_sec, duration_sec)
        base.setdefault("dualSpeaker", False)
        base.setdefault("speakerCrops", {})
        return base

    tracks = compute_speaker_tracks(video_path, valid_segments, start_sec, duration_sec)
    crop_w = int(max(1, video_height) * 9 / 16)
    speaker_crops = compute_speaker_crops(
        tracks["speaker_tracks"], video_width, video_height, crop_w, smoothing_sec,
    )
    split_layout = compute_dual_speaker_layout(speaker_crops, video_width, video_height)

    all_keyframes: List[Dict] = []
    for spk, crop in speaker_crops.items():
        for kf in crop["keyframes"]:
            item = dict(kf)
            item["speaker"] = spk
            all_keyframes.append(item)
    all_keyframes.sort(key=lambda k: k["t"])

    if not all_keyframes:
        base = analyze_framing(video_path, start_sec, duration_sec)
        if not base.get("webcamBox") and tracks.get("webcam_box"):
            base["webcamBox"] = tracks["webcam_box"]
        return base

    med_x = float(np.median([k["x"] for k in all_keyframes]))
    return {
        "keyframes": all_keyframes,
        "medianX": round(med_x, 3),
        "dualSpeaker": bool(split_layout.get("enabled")),
        "webcamBox": tracks.get("webcam_box"),
        "speakerCrops": speaker_crops,
        "dualSpeakerLayout": split_layout if split_layout.get("enabled") else None,
    }


if __name__ == "__main__":
    if len(sys.argv) < 5:
        print("Usage: analyze_speaker_framing.py <video_path> <start_sec> <duration_sec> <diarized_json>", file=sys.stderr)
        sys.exit(2)

    vid_path = sys.argv[1]
    s_sec = float(sys.argv[2])
    d_sec = float(sys.argv[3])
    with open(sys.argv[4], "r", encoding="utf-8") as fh:
        segs = json.load(fh)

    w, h = 1920, 1080
    with av.open(vid_path) as c:
        vs = c.streams.video[0]
        w = int(vs.width or 1920)
        h = int(vs.height or 1080)

    out = analyze_speaker_aware_framing(
        video_path=vid_path,
        start_sec=s_sec,
        duration_sec=d_sec,
        diarized_segments=segs,
        video_width=w,
        video_height=h,
        smoothing_sec=float(os.environ.get("CLIPSMITH_CROP_SMOOTHING", 0.45)),
        min_speaker_duration=float(os.environ.get("CLIPSMITH_MIN_SPEAKER_DUR", 1.5)),
    )
    sys.stdout.write(json.dumps(out))
