#!/usr/bin/env python3
"""whisper-cli wrapper for Hermes's command STT provider: same args, plus -ac sized to the clip (whisper pays a
fixed 30 s encoder window otherwise). ac = 50 frames/s * duration + 150 margin, capped at 1500 (= full window), so
the whole clip is always covered. Any problem reading the WAV -> plain call.

Point it at your whisper.cpp build with WHISPER_CLI (default: `whisper-cli` on PATH). Hermes config.yaml example:
  stt:
    provider: whispercpp
    providers:
      whispercpp:
        type: command
        command: python3 /path/to/retro-mac/voice/whisper_fast.py -m /path/to/models/ggml-base.en.bin -t 2 -f {input_path} -otxt -of {output_dir}/transcript -nt -np -ng
        format: txt
"""
import os
import shutil
import subprocess
import sys
import tempfile
import wave

CLI = os.path.expanduser(os.environ.get("WHISPER_CLI") or shutil.which("whisper-cli") or "whisper-cli")
args = sys.argv[1:]
extra = []
# Hermes may hand over non-WAV audio (e.g. a chat voice note in .ogg/opus) that whisper-cli can't decode:
# convert it to 16 kHz mono WAV with ffmpeg first (skipped if ffmpeg is missing; whisper-cli then gets the original).
try:
    i = args.index("-f") + 1
    ff = shutil.which("ffmpeg")
    if ff and not args[i].lower().endswith(".wav"):
        out = os.path.join(tempfile.mkdtemp(prefix="stt-"), "in.wav")
        subprocess.run([ff, "-y", "-loglevel", "error", "-i", args[i], "-ar", "16000", "-ac", "1", out],
                       check=True, timeout=60)
        args[i] = out
except Exception:
    pass
try:
    f = args[args.index("-f") + 1]
    w = wave.open(f)
    d = w.getnframes() / float(w.getframerate())
    if "-ac" not in args:
        extra = ["-ac", str(min(1500, int(d * 50) + 150))]
except Exception:
    pass
os.execv(CLI, [CLI] + args + extra)
