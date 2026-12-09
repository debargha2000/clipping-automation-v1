#!/usr/bin/env python3
"""Analyze active speaker/subject horizontal position across a clip window using PyAV + NumPy."""

from __future__ import annotations

import json
import sys
import av
import numpy as np


def _score_columns(rgb: np.ndarray, prev_luma: np.ndarray | None, sample_w: int, sample_h: int):
    r = rgb[:, :, 0].astype(np.float32)
    g = rgb[:, :, 1].astype(np.float32)
    b = rgb[:, :, 2].astype(np.float32)
    luma = 0.299 * r + 0.587 * g + 0.114 * b

    # Focus on upper-head/torso 8%..58% first so bottom HUDs/gameplay flashes distract less.
    y0 = max(0, int(sample_h * 0.08))
    y1 = max(y0 + 1, int(sample_h * 0.62))
    roi_r, roi_g, roi_b = r[y0:y1], g[y0:y1], b[y0:y1]

    # Skin-chroma likelihood mask with luminance guard against flat colored UI overlays.
    mx = np.maximum(np.maximum(roi_r, roi_g), roi_b)
    mn = np.minimum(np.minimum(roi_r, roi_g), roi_b)
    skin = (
        (roi_r > 75.0) & (roi_g > 35.0) & (roi_b > 20.0) &
        ((mx - mn) > 12.0) & (roi_r > roi_g) & (roi_r > roi_b) & (np.abs(roi_r - roi_g) > 10.0)
    ).astype(np.float32)
    skin_col = skin.mean(axis=0)

    if prev_luma is not None:
        diff = np.abs(luma[y0:y1] - prev_luma[y0:y1])
        shot_change = float(np.abs(luma - prev_luma).mean()) / 255.0
        motion_col = (diff.mean(axis=0) / 255.0)
    else:
        shot_change = 0.0
        motion_col = np.zeros(sample_w, dtype=np.float32)

    gx = np.abs(np.diff(luma[y0:y1], axis=1, prepend=luma[y0:y1, :1])).mean(axis=0) / 255.0
    # Weight skin + localized torso/face edges higher relative to transient screen motion flashes.
    salience = (motion_col * 2.2) + (skin_col * 1.15) + (gx * 0.45)

    # Full-frame skin + texture maps to score the 4 corner webcam quadrants reliably.
    full_mx = np.maximum(np.maximum(r, g), b)
    full_mn = np.minimum(np.minimum(r, g), b)
    full_skin = (
        (r > 75.0) & (g > 35.0) & (b > 20.0) &
        ((full_mx - full_mn) > 12.0) & (r > g) & (r > b) & (np.abs(r - g) > 10.0)
    ).astype(np.float32)
    full_motion = (np.abs(luma - prev_luma) / 255.0) if prev_luma is not None else np.zeros_like(luma)
    return salience, luma, shot_change, full_skin, full_motion


def _detect_webcam_corner(corner_scores: dict[str, list[float]]) -> dict | None:
    medians = {k: float(np.median(v)) if v else 0.0 for k, v in corner_scores.items()}
    best_key = max(medians, key=lambda k: medians[k])
    best_val = medians[best_key]
    others = sorted(v for k, v in medians.items() if k != best_key)
    second_val = others[-1] if others else 0.0
    if best_val < 0.04 or best_val < second_val * 1.25:
        return None
    mapping = {
        "tl": {"x": 0.0, "y": 0.0, "w": 0.32, "h": 0.36},
        "tr": {"x": 0.68, "y": 0.0, "w": 0.32, "h": 0.36},
        "bl": {"x": 0.0, "y": 0.64, "w": 0.32, "h": 0.36},
        "br": {"x": 0.68, "y": 0.64, "w": 0.32, "h": 0.36},
    }
    return mapping.get(best_key)


def analyze_framing(video_path: str, start_sec: float, duration_sec: float) -> dict:
    start = max(0.0, float(start_sec))
    dur = max(1.0, float(duration_sec))
    end = start + dur

    container = av.open(video_path)
    try:
        vstream = container.streams.video[0]
        try:
            vstream.thread_type = "AUTO"
            vstream.codec_context.skip_frame = "NONREF"
        except Exception:
            pass
        src_w = int(vstream.width or 1920)
        src_h = int(vstream.height or 1080)
        if src_w <= src_h:
            return {"keyframes": [{"t": 0.0, "x": 0.5}], "medianX": 0.5}

        crop_frac = min(1.0, (src_h * (9.0 / 16.0)) / float(src_w))
        sample_w, sample_h = 240, 135
        win_cols = max(16, min(sample_w - 1, int(round(sample_w * crop_frac))))

        # Seek slightly before start_sec to hit the preceding keyframe cleanly.
        seek_t = max(0.0, start - 2.0)
        if seek_t > 0:
            container.seek(int(seek_t * av.time_base), any_frame=False, backward=True)

        raw_samples: list[tuple[float, float, bool]] = []
        corner_scores: dict[str, list[float]] = {"tl": [], "tr": [], "bl": [], "br": []}
        bimodal_hits = 0
        prev_luma = None
        last_sampled_pts = -999.0
        est_fps = max(1.0, float(vstream.average_rate or 30))
        frame_idx = 0

        cw = max(8, int(round(sample_w * 0.30)))
        ch = max(8, int(round(sample_h * 0.34)))

        for frame in container.decode(video=0):
            frame_idx += 1
            if frame.pts is not None and vstream.time_base is not None:
                pts = float(frame.pts * vstream.time_base)
            else:
                pts = seek_t + (frame_idx / est_fps)
            if pts < start - 0.35:
                continue
            if pts > end + 0.25:
                break
            if pts - last_sampled_pts < 0.38:
                continue
            last_sampled_pts = pts

            rgb = frame.reformat(width=sample_w, height=sample_h, format="rgb24").to_ndarray()
            sal_col, luma, shot_change, full_skin, full_motion = _score_columns(rgb, prev_luma, sample_w, sample_h)
            prev_luma = luma

            quads = {
                "tl": (0, ch, 0, cw),
                "tr": (0, ch, sample_w - cw, sample_w),
                "bl": (sample_h - ch, sample_h, 0, cw),
                "br": (sample_h - ch, sample_h, sample_w - cw, sample_w),
            }
            for qk, (qy0, qy1, qx0, qx1) in quads.items():
                sk = float(np.mean(full_skin[qy0:qy1, qx0:qx1]))
                mot = float(np.mean(full_motion[qy0:qy1, qx0:qx1]))
                corner_scores[qk].append(sk * 1.6 + mot * 0.5)

            # Slide window across valid crop positions [0 .. sample_w - win_cols].
            csum = np.concatenate([[0.0], np.cumsum(sal_col)])
            max_x0 = max(1, sample_w - win_cols)
            window_scores = csum[win_cols:win_cols + max_x0 + 1] - csum[:max_x0 + 1]
            best_x0 = int(np.argmax(window_scores))
            # Subtle bias toward center (0.5) when activity signal across frame is nearly flat/uniform.
            peak_score = float(window_scores[best_x0]) / float(win_cols)
            med_score = float(np.median(window_scores)) / float(win_cols)
            if peak_score - med_score < 0.025:
                x_norm = 0.5
            else:
                x_norm = max(0.0, min(1.0, best_x0 / float(max(1, max_x0))))

            third = max(8, sample_w // 3)
            left_peak = float(np.percentile(sal_col[:third], 90))
            mid_mean = float(np.mean(sal_col[third : sample_w - third])) + 1e-4
            right_peak = float(np.percentile(sal_col[sample_w - third :], 90))
            if left_peak > mid_mean * 1.45 and right_peak > mid_mean * 1.45:
                bimodal_hits += 1

            rel_t = max(0.0, round(pts - start, 2))
            raw_samples.append((rel_t, round(x_norm, 3), shot_change >= 0.13))
    finally:
        container.close()
    if not raw_samples:
        return {"keyframes": [{"t": 0.0, "x": 0.5, "cut": False}], "medianX": 0.5, "dualSpeaker": False}

    # Segment by shot cuts, stabilize each shot using median position (rock-steady framing!).
    shots: list[tuple[bool, list[tuple[float, float]]]] = [(False, [(raw_samples[0][0], raw_samples[0][1])])]
    for rel_t, xn, is_cut in raw_samples[1:]:
        if is_cut and (rel_t - shots[-1][1][0][0]) >= 0.8:
            shots.append((True, [(rel_t, xn)]))
        else:
            shots[-1][1].append((rel_t, xn))

    keyframes: list[dict] = []
    all_x: list[float] = []
    for s_idx, (is_cut, shot) in enumerate(shots):
        vals = [x for _, x in shot]
        all_x.extend(vals)
        med = round(float(np.median(vals)), 3)
        t_start = 0.0 if s_idx == 0 else shot[0][0]
        if not keyframes or abs(keyframes[-1]["x"] - med) >= 0.09:
            keyframes.append({"t": t_start, "x": med, "cut": bool(is_cut)})

    dual_speaker = (bimodal_hits / float(len(raw_samples))) >= 0.42 and (src_w / float(max(1, src_h))) >= 1.55
    median_x = round(float(np.median(all_x)), 3) if all_x else 0.5
    webcam_box = _detect_webcam_corner(corner_scores)
    return {
        "keyframes": keyframes or [{"t": 0.0, "x": median_x, "cut": False}],
        "medianX": median_x,
        "dualSpeaker": bool(dual_speaker),
        "webcamBox": webcam_box,
    }


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.stderr.write("Usage: analyze_framing.py <video_path> <start_sec> <duration_sec>\n")
        sys.exit(2)
    result = analyze_framing(sys.argv[1], float(sys.argv[2]), float(sys.argv[3]))
    sys.stdout.write(json.dumps(result))
