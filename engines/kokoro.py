#!/usr/bin/env python3
"""Kokoro text-to-speech for Read Aloud: one text file in, one wav file out.

    read-aloud-kokoro --in part.txt --out part.wav --voice af_heart --lang en-us --speed 1

Models come from $READ_ALOUD_MODELS, default ~/.local/share/read-aloud/models.
scripts/install-kokoro.sh sets all of that up.
"""

from __future__ import annotations

import argparse
import os
import sys
import wave
from pathlib import Path

MODEL_FILE = "kokoro-v1.0.int8.onnx"
VOICES_FILE = "voices-v1.0.bin"

# Kokoro ships voices per language, and an English voice reading Spanish is noise. A voice whose
# prefix belongs to another language is replaced by that language's default.
DEFAULTS = {"es": "em_alex", "en-us": "af_heart", "en-gb": "bf_emma"}
PREFIXES = {"es": ("ef_", "em_"), "en-us": ("af_", "am_"), "en-gb": ("bf_", "bm_")}


def models_dir() -> Path:
    configured = os.environ.get("READ_ALOUD_MODELS")
    if configured:
        return Path(configured).expanduser()
    return Path.home() / ".local" / "share" / "read-aloud" / "models"


def normalize_lang(lang: str) -> str:
    tag = (lang or "en-us").lower()
    if tag.startswith("en"):
        return "en-gb" if tag in ("en-gb", "en-uk") else "en-us"
    if tag.startswith("es"):
        return "es"
    return tag


def pick_voice(voice: str, lang: str) -> str:
    prefixes = PREFIXES.get(lang)
    if not prefixes:
        return voice or DEFAULTS.get(lang, "af_heart")
    return voice if voice.startswith(prefixes) else DEFAULTS.get(lang, "af_heart")


def write_wav(target: Path, samples, rate: int) -> None:
    import numpy as np

    audio = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
    pcm = (audio * 32767.0).astype("<i2")
    with wave.open(str(target), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(int(rate))
        out.writeframes(pcm.tobytes())


def main() -> int:
    parser = argparse.ArgumentParser(description="Kokoro TTS for Read Aloud")
    parser.add_argument("--in", dest="source", help="text file to read")
    parser.add_argument("--out", dest="target", help="wav file to write")
    parser.add_argument("--voice", default="", help="Kokoro voice name, e.g. af_heart")
    parser.add_argument("--lang", default="en-us", help="language tag, e.g. en-us or es")
    parser.add_argument("--speed", type=float, default=1.0)
    parser.add_argument("--check", action="store_true", help="load the models and exit")
    args = parser.parse_args()

    models = models_dir()
    model = models / MODEL_FILE
    voices = models / VOICES_FILE
    for path in (model, voices):
        if not path.is_file():
            print(f"missing model file: {path}", file=sys.stderr)
            print("Run scripts/install-kokoro.sh once to download it.", file=sys.stderr)
            return 2

    from kokoro_onnx import Kokoro

    kokoro = Kokoro(str(model), str(voices))
    if args.check:
        print(f"kokoro ready: {model}")
        return 0
    if not args.source or not args.target:
        print("--in and --out are required", file=sys.stderr)
        return 2

    text = Path(args.source).read_text(encoding="utf-8").strip()
    lang = normalize_lang(args.lang)
    voice = pick_voice(args.voice, lang)
    target = Path(args.target)
    if not text:
        write_wav(target, [], 24000)  # a silent file, so the reader keeps its place
        return 0

    samples, rate = kokoro.create(text, voice=voice, speed=args.speed, lang=lang)
    write_wav(target, samples, rate)
    return 0


if __name__ == "__main__":
    sys.exit(main())
