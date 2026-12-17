#!/usr/bin/env python3
"""Face region detection via YuNet (when OpenCV + model exist) or PyAV/NumPy skin+torso clustering."""

from __future__ import annotations

import os
import sys
import urllib.request
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

try:
    import cv2  # type: ignore
except Exception:
    cv2 = None

YUNET_MODEL_PATH = os.environ.get(
    "CLIPSMITH_YUNET_MODEL",
    str(Path(__file__).resolve().parent / "face_detection_yunet_2023mar.onnx"),
)


def load_yunet(model_path: str = YUNET_MODEL_PATH, input_size: Tuple[int, int] = (320, 320)):
    """Load OpenCV YuNet detector when cv2 & ONNX model are available locally."""
    if cv2 is None or not hasattr(cv2, "FaceDetectorYN_create"):
        return None
    path_obj = Path(model_path)
    if not path_obj.exists():
        if os.environ.get("CLIPSMITH_ALLOW_MODEL_DOWNLOAD") != "1":
            return None
        url = "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx"
        print(f"[yunet] Downloading model to {model_path}...", file=sys.stderr)
        path_obj.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(url, model_path)
    return cv2.FaceDetectorYN_create(
        model=str(path_obj),
        config="",
        input_size=input_size,
        score_threshold=0.65,
        nms_threshold=0.3,
        top_k=50,
        backend_id=cv2.dnn.DNN_BACKEND_OPENCV,
        target_id=cv2.dnn.DNN_TARGET_CPU,
    )


def detect_faces_pyav(rgb: np.ndarray) -> List[Dict]:
    """Dependency-free skin-chroma face cluster fallback running on RGB uint8 NumPy arrays."""
    h, w = rgb.shape[:2]
    r = rgb[:, :, 0].astype(np.float32)
    g = rgb[:, :, 1].astype(np.float32)
    b = rgb[:, :, 2].astype(np.float32)
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    skin = (
        (r > 75.0) & (g > 35.0) & (b > 20.0)
        & ((mx - mn) > 12.0) & (r > g) & (r > b) & (np.abs(r - g) > 10.0)
    ).astype(np.float32)

    y0, y1 = int(h * 0.05), max(int(h * 0.05) + 1, int(h * 0.72))
    col_density = skin[y0:y1, :].mean(axis=0)
    if float(np.max(col_density)) < 0.05:
        return []

    win = max(12, w // 6)
    csum = np.concatenate([[0.0], np.cumsum(col_density)])
    # Pick up to 2 well-separated peaks (left/right or dominant region)
    peaks: List[Tuple[int, float]] = []
    for x0 in range(0, max(1, w - win + 1), max(4, win // 3)):
        score = float(csum[min(w, x0 + win)] - csum[x0]) / float(win)
        if score >= 0.06:
            peaks.append((x0, score))
    peaks.sort(key=lambda item: item[1], reverse=True)

    faces: List[Dict] = []
    for x0, score in peaks:
        cx = x0 + win * 0.5
        if any(abs(cx - (f["bbox"][0] + f["bbox"][2] * 0.5)) < w * 0.25 for f in faces):
            continue
        box_h = max(24.0, (y1 - y0) * 0.55)
        faces.append({
            "bbox": [float(x0), float(y0), float(win), float(box_h)],
            "confidence": round(min(0.95, 0.45 + score), 3),
            "landmarks": [],
        })
        if len(faces) >= 4:
            break
    return faces


def detect_faces_yunet(detector, frame_rgb_or_bgr: np.ndarray, is_rgb: bool = True) -> List[Dict]:
    """Detect faces using YuNet when initialized, otherwise skin-cluster fallback."""
    if detector is None or cv2 is None:
        return detect_faces_pyav(frame_rgb_or_bgr)
    bgr = frame_rgb_or_bgr[:, :, ::-1] if is_rgb else frame_rgb_or_bgr
    h, w = bgr.shape[:2]
    detector.setInputSize((w, h))
    _, faces = detector.detect(bgr)
    results: List[Dict] = []
    if faces is not None:
        for face in faces:
            x, y, w_box, h_box, conf = face[:5]
            if conf > 0.65:
                results.append({
                    "bbox": [float(x), float(y), float(w_box), float(h_box)],
                    "confidence": float(conf),
                    "landmarks": face[5:].reshape(-1, 2).tolist() if len(face) > 5 else [],
                })
    return results if results else detect_faces_pyav(frame_rgb_or_bgr if is_rgb else bgr[:, :, ::-1])
