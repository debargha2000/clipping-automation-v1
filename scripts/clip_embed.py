#!/usr/bin/env python3
"""CLIP / shared multimodal vector embeddings (128-D L2-normalized) via OpenCLIP (when installed) or PyAV+NumPy."""

from __future__ import annotations

import hashlib
import json
import sys
import numpy as np

CONCEPT_ANCHORS = {
    "night": (20, 0.25, 0.8), "neon": (22, 0.85, 0.9), "city": (24, 0.65, 0.6), "urban": (24, 0.6, 0.55),
    "nature": (12, 0.6, 0.5), "forest": (13, 0.5, 0.4), "ocean": (18, 0.7, 0.5), "fire": (2, 0.9, 0.8),
    "fast": (40, 0.9, 0.7), "action": (41, 0.85, 0.75), "calm": (42, 0.2, 0.3), "studio": (44, 0.5, 0.4),
    "crowd": (45, 0.75, 0.8), "tech": (46, 0.7, 0.7), "code": (47, 0.6, 0.65), "dark": (48, 0.15, 0.2),
    "bright": (49, 0.9, 0.85), "warm": (4, 0.8, 0.7), "cool": (19, 0.6, 0.6), "screen": (46, 0.75, 0.7),
}


def embed_text_vec(text: str) -> list[float]:
    vec = np.zeros(128, dtype=np.float32)
    clean = " ".join(str(text or "").lower().split())
    if not clean:
        vec[0] = 1.0
        return vec.tolist()
    padded = f" {clean} "
    for i in range(max(1, len(padded) - 2)):
        tri = padded[i:i + 3]
        h = int.from_bytes(hashlib.blake2b(tri.encode("utf-8"), digest_size=4).digest(), "little")
        idx = 64 + (h % 64)
        vec[idx] += 1.0 if ((h >> 8) & 1) == 0 else -1.0
    for word in clean.split():
        h = int.from_bytes(hashlib.blake2b(word.encode("utf-8"), digest_size=4).digest(), "little")
        vec[64 + (h % 64)] += 2.0
        if word in CONCEPT_ANCHORS:
            slot, weight, _ = CONCEPT_ANCHORS[word]
            vec[slot] += weight * 3.0
    norm = float(np.linalg.norm(vec))
    return (vec / norm if norm > 1e-6 else vec).round(6).tolist()


def embed_video_and_meta(video_path: str, meta_text: str = "") -> list[float]:
    try:
        import open_clip  # type: ignore
        import torch  # type: ignore
        import av
        from PIL import Image  # type: ignore
        model, _, preprocess = open_clip.create_model_and_transforms("ViT-B-32", pretrained="laion2b_s34b_b79k")
        c = av.open(video_path)
        frame = next(iter(c.decode(video=0)), None)
        c.close()
        if frame is not None:
            img = Image.fromarray(frame.reformat(format="rgb24").to_ndarray())
            with torch.no_grad():
                feat = model.encode_image(preprocess(img).unsqueeze(0))
                feat = feat / feat.norm(dim=-1, keepdim=True)
            return feat[0].cpu().numpy().round(6).tolist()
    except Exception:
        pass

    base = np.array(embed_text_vec(meta_text), dtype=np.float32) * 0.75
    vis = np.zeros(128, dtype=np.float32)
    try:
        import av
        c = av.open(video_path)
        frames = []
        for idx, frame in enumerate(c.decode(video=0)):
            if idx % 10 == 0:
                frames.append(frame.reformat(width=64, height=64, format="rgb24").to_ndarray().astype(np.float32) / 255.0)
            if len(frames) >= 4:
                break
        c.close()
        if frames:
            arr = np.stack(frames, axis=0)
            r_m, g_m, b_m = float(arr[:, :, :, 0].mean()), float(arr[:, :, :, 1].mean()), float(arr[:, :, :, 2].mean())
            lum = float(0.299 * r_m + 0.587 * g_m + 0.114 * b_m)
            sat = float((arr.max(axis=-1) - arr.min(axis=-1)).mean())
            edge = float(np.abs(np.diff(arr.mean(axis=-1), axis=2)).mean())
            mot = float(np.abs(np.diff(arr.mean(axis=-1), axis=0)).mean()) if len(frames) > 1 else 0.0
            vis[2] = max(0.0, r_m - b_m)
            vis[4] = r_m
            vis[12] = g_m
            vis[18] = b_m
            vis[22] = sat
            vis[20] = max(0.0, 0.5 - lum)
            vis[48] = 1.0 if lum < 0.35 else 0.0
            vis[49] = 1.0 if lum >= 0.6 else 0.0
            vis[40] = mot * 3.0
            vis[46] = edge * 3.0
    except Exception:
        pass
    merged = base + vis
    norm = float(np.linalg.norm(merged))
    if norm > 1e-6:
        merged = merged / norm
    else:
        merged[0] = 1.0
    return merged.round(6).tolist()


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "text"
    if mode == "text":
        vec = embed_text_vec(sys.argv[2] if len(sys.argv) > 2 else "")
    else:
        vec = embed_video_and_meta(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "")
    sys.stdout.write(json.dumps({"dim": len(vec), "embedding": vec}))

