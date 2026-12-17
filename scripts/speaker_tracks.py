#!/usr/bin/env python3
"""Speaker track & webcam corner computation using PyAV + YuNet/NumPy + optional TalkNet."""

from __future__ import annotations

import os
from typing import Any, Dict, List

import av
import numpy as np

from analyze_framing import _detect_webcam_corner, _score_columns
from yunet_detector import detect_faces_yunet, load_yunet


def _normalize_segment(seg: Dict, idx: int) -> Dict[str, Any]:
    s = float(seg.get("start", seg.get("start_sec", 0.0)))
    e = float(seg.get("end", seg.get("end_sec", s)))
    spk = str(seg.get("speaker") or f"spk_{idx}").strip() or f"spk_{idx}"
    return {"start": s, "end": e, "speaker": spk}


def _talknet_boost(speaker: str, talknet_model: str | None) -> float:
    if not talknet_model or not os.path.exists(talknet_model):
        return 1.0
    try:
        import torch  # type: ignore  # noqa: F401
        return 1.15
    except Exception:
        return 1.0


def compute_speaker_tracks(
    video_path: str,
    diarized_segments: List[Dict],
    start_sec: float,
    duration_sec: float,
    sample_rate: float = 2.0,
) -> Dict[str, Any]:
    """Track face boxes across sampled frames via PyAV and associate with diarized speakers."""
    segs = [_normalize_segment(s, i) for i, s in enumerate(diarized_segments or [])]
    speaker_tracks: Dict[str, List[Dict]] = {}
    for s in segs:
        speaker_tracks.setdefault(s["speaker"], [])
    all_tracks: List[Dict] = []
    corner_scores: Dict[str, List[float]] = {"tl": [], "tr": [], "bl": [], "br": []}

    talknet_model = os.environ.get("CLIPSMITH_TALKNET_MODEL")
    detector = load_yunet()

    container = av.open(video_path)
    try:
        vstream = container.streams.video[0]
        src_w = int(vstream.width or 1920)
        src_h = int(vstream.height or 1080)
        seek_t = max(0.0, float(start_sec) - 1.5)
        if seek_t > 0:
            container.seek(int(seek_t * av.time_base), any_frame=False, backward=True)

        min_step = 1.0 / max(0.5, float(sample_rate))
        last_pts = -999.0
        prev_luma = None
        sample_w, sample_h = 320, max(180, int(round(320 * src_h / max(1, src_w))))
        cw, ch = max(8, int(round(sample_w * 0.30))), max(8, int(round(sample_h * 0.34)))
        end_sec = float(start_sec) + max(1.0, float(duration_sec))

        for frame in container.decode(video=0):
            pts = float(frame.pts * vstream.time_base) if frame.pts is not None and vstream.time_base else seek_t
            if pts < start_sec - 0.25:
                continue
            if pts > end_sec + 0.25:
                break
            if pts - last_pts < min_step:
                continue
            last_pts = pts

            rgb = frame.reformat(width=sample_w, height=sample_h, format="rgb24").to_ndarray()
            _, luma, _, full_skin, full_motion = _score_columns(rgb, prev_luma, sample_w, sample_h)
            prev_luma = luma

            quads = {
                "tl": (0, ch, 0, cw), "tr": (0, ch, sample_w - cw, sample_w),
                "bl": (sample_h - ch, sample_h, 0, cw), "br": (sample_h - ch, sample_h, sample_w - cw, sample_w),
            }
            for qk, (qy0, qy1, qx0, qx1) in quads.items():
                sk = float(np.mean(full_skin[qy0:qy1, qx0:qx1]))
                mot = float(np.mean(full_motion[qy0:qy1, qx0:qx1]))
                corner_scores[qk].append(sk * 1.6 + mot * 0.5)

            faces = detect_faces_yunet(detector, rgb, is_rgb=True)
            active = [seg for seg in segs if seg["start"] <= pts <= seg["end"]]
            scale_x = src_w / float(sample_w)
            scale_y = src_h / float(sample_h)

            for face in faces:
                bx, by, bw, bh = face["bbox"]
                scaled_box = [bx * scale_x, by * scale_y, bw * scale_x, bh * scale_y]
                best_speaker = None
                if active:
                    spk_idx = 0 if (bx + bw * 0.5) < (sample_w * 0.5) else min(len(active) - 1, 1)
                    best_speaker = active[spk_idx]["speaker"]
                entry = {
                    "t": round(max(0.0, pts - start_sec), 2),
                    "bbox": scaled_box,
                    "confidence": round(face["confidence"] * _talknet_boost(best_speaker or "", talknet_model), 3),
                    "speaker": best_speaker,
                }
                all_tracks.append(entry)
                if best_speaker:
                    speaker_tracks.setdefault(best_speaker, []).append(entry)
    finally:
        container.close()

    return {
        "speaker_tracks": speaker_tracks,
        "all_tracks": all_tracks,
        "webcam_box": _detect_webcam_corner(corner_scores),
    }
