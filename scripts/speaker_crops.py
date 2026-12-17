#!/usr/bin/env python3
"""Speaker crop computation and multi-speaker split-screen layouts (2, 3, and 4 speakers)."""

from __future__ import annotations

from typing import Dict, List

import numpy as np


def compute_speaker_crops(
    tracks: Dict[str, List[Dict]],
    video_width: int,
    video_height: int,
    crop_width: int,
    smoothing_sec: float = 0.45,
) -> Dict[str, Dict]:
    """Compute smoothed horizontal crop keyframes per tracked speaker."""
    crops: Dict[str, Dict] = {}
    safe_w = max(1, int(video_width))
    _ = crop_width

    for speaker, entries in (tracks or {}).items():
        if not entries:
            continue
        entries_sorted = sorted(entries, key=lambda e: float(e["t"]))
        segments: List[List[Dict]] = []
        cur = [entries_sorted[0]]
        for entry in entries_sorted[1:]:
            if float(entry["t"]) - float(cur[-1]["t"]) < 1.2:
                cur.append(entry)
            else:
                segments.append(cur)
                cur = [entry]
        segments.append(cur)

        keyframes: List[Dict] = []
        for idx, seg in enumerate(segments):
            xs = [e["bbox"][0] + e["bbox"][2] * 0.5 for e in seg]
            x_norm = float(np.clip(np.median(xs) / float(safe_w), 0.1, 0.9))
            t_val = round(float(seg[0]["t"]), 2)
            prev_x = keyframes[-1]["x"] if keyframes else x_norm
            keyframes.append({"t": t_val, "x": round(x_norm, 3), "cut": idx > 0 and abs(x_norm - prev_x) >= 0.18})

        for i in range(len(keyframes) - 1):
            dt = keyframes[i + 1]["t"] - keyframes[i]["t"]
            if dt < float(smoothing_sec) and not keyframes[i + 1]["cut"]:
                keyframes[i + 1]["x"] = round((keyframes[i]["x"] + keyframes[i + 1]["x"]) * 0.5, 3)

        med_x = float(np.median([k["x"] for k in keyframes])) if keyframes else 0.5
        crops[speaker] = {"keyframes": keyframes, "medianX": round(med_x, 3)}
    return crops


def compute_dual_speaker_layout(
    speaker_crops: Dict[str, Dict],
    video_width: int,
    video_height: int,
) -> Dict:
    """Compute split-screen descriptor for 2, 3, or 4 tracked speakers."""
    _ = (video_width, video_height)
    speakers = sorted((speaker_crops or {}).keys())
    count = len(speakers)
    if count < 2:
        return {"enabled": False, "speakerCount": count}
    layout = "side_by_side" if count == 2 else ("grid_3" if count == 3 else "grid_4")
    return {
        "enabled": True,
        "layout": layout,
        "speakerCount": min(4, count),
        "speakers": speakers[:4],
        "speaker_a": speakers[0],
        "speaker_b": speakers[1],
        "crop_a": speaker_crops[speakers[0]],
        "crop_b": speaker_crops[speakers[1]],
        "crops": {sp: speaker_crops[sp] for sp in speakers[:4]},
    }
