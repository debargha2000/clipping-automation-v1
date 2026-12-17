#!/usr/bin/env python3
"""Local Text-to-Speech synthesis (Piper, pyttsx3, Windows SAPI, macOS say, espeak-ng, or optional synth tone)."""

from __future__ import annotations

import json
import math
import os
import shutil
import struct
import subprocess
import sys
import wave
from pathlib import Path


def _write_synth_wav(out_path: str, text: str) -> None:
    sr = 16000
    dur = max(0.8, min(15.0, len(text.split()) * 0.35))
    n = int(sr * dur)
    with wave.open(out_path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n):
            env = math.sin(math.pi * (i % 4000) / 4000.0)
            sample = int(2800 * env * math.sin(2.0 * math.pi * 210.0 * (i / sr)))
            frames.extend(struct.pack("<h", max(-32767, min(32767, sample))))
        wf.writeframes(bytes(frames))


def synthesize(text: str, out_wav: str, voice: str = "default", model_path: str | None = None) -> dict:
    clean_text = " ".join(str(text or "").split())[:2000]
    if not clean_text:
        raise ValueError("TTS text cannot be empty")
    Path(out_wav).parent.mkdir(parents=True, exist_ok=True)

    piper = os.environ.get("PIPER_BIN") or shutil.which("piper")
    if piper and model_path and os.path.exists(model_path):
        res = subprocess.run([piper, "--model", model_path, "--output_file", out_wav], input=clean_text, text=True, capture_output=True, check=False)
        if res.returncode == 0 and os.path.exists(out_wav) and os.path.getsize(out_wav) > 64:
            return {"engine": "piper", "path": out_wav}

    if sys.platform == "win32":
        ps_cmd = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            f"$s.SetOutputToWaveFile('{out_wav.replace(chr(39), chr(39)*2)}'); "
            f"$s.Speak('{clean_text.replace(chr(39), chr(39)*2)}'); "
            "$s.Dispose();"
        )
        res = subprocess.run(["powershell", "-NoProfile", "-Command", ps_cmd], capture_output=True, text=True, timeout=30, check=False)
        if res.returncode == 0 and os.path.exists(out_wav) and os.path.getsize(out_wav) > 64:
            return {"engine": "sapi", "path": out_wav}

    if sys.platform == "darwin" and shutil.which("say"):
        aiff = out_wav + ".aiff"
        res = subprocess.run(["say", "-o", aiff, clean_text], capture_output=True, text=True, timeout=30, check=False)
        if res.returncode == 0 and shutil.which("afconvert"):
            subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", aiff, out_wav], check=False)
            if os.path.exists(aiff):
                os.remove(aiff)
            if os.path.exists(out_wav):
                return {"engine": "say", "path": out_wav}

    espeak = shutil.which("espeak-ng") or shutil.which("espeak")
    if espeak:
        res = subprocess.run([espeak, "-w", out_wav, clean_text], capture_output=True, text=True, timeout=30, check=False)
        if res.returncode == 0 and os.path.exists(out_wav) and os.path.getsize(out_wav) > 64:
            return {"engine": "espeak", "path": out_wav}

    if os.environ.get("CLIPSMITH_TTS_ALLOW_SYNTH") == "1":
        _write_synth_wav(out_wav, clean_text)
        return {"engine": "synth", "path": out_wav}

    raise RuntimeError("No local TTS engine found (install Piper or espeak-ng, or configure NVIDIA_API_KEY).")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: tts.py <text> <out_wav> [voice] [model_path]\n")
        sys.exit(2)
    info = synthesize(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "default", sys.argv[4] if len(sys.argv) > 4 else None)
    sys.stdout.write(json.dumps(info))
