"""Turn a song into timed animation events.

Usage: uv run python analyze.py <song audio> <out dir>

Writes <out dir>/events.json (drum hits + beats) and <out dir>/audio.wav.
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import librosa
import numpy as np
from adtof_pytorch import PeakPicker, transcribe_to_midi

SR = 44100
HOP = 256  # ~5.8 ms per frame, fine enough for 60 fps video
# ADTOF output classes (General MIDI drum notes). "cymbal" is crash and ride together.
PIECES = {35: "kick", 38: "snare", 47: "tom", 42: "hat", 49: "cymbal"}


def separate_drums(song: Path, work: Path) -> Path:
    subprocess.run(
        [sys.executable, "-m", "demucs", "--two-stems", "drums", "-n", "htdemucs",
         "-o", str(work), str(song)],
        check=True,
    )
    return work / "htdemucs" / song.stem / "drums.wav"


def detect_hits(drums: Path) -> list[dict]:
    pred = transcribe_to_midi(drums, "/dev/null", return_activations=True, device="cpu")
    peaks = PeakPicker().pick(pred)[0]

    # ADTOF gives timing and class only; loudness comes from the onset strength of the drums track.
    y, _ = librosa.load(drums, sr=SR, mono=True)
    env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
    env_ref = np.percentile(env, 99) + 1e-9

    hits = []
    for note, times in peaks.items():
        for t in times:
            f = int(librosa.time_to_frames(t, sr=SR, hop_length=HOP))
            v = float(min(1.0, env[max(0, f - 2): f + 4].max() / env_ref))
            hits.append({"t": round(t, 4), "piece": PIECES[note], "v": round(v, 3)})
    return sorted(hits, key=lambda h: h["t"])


def main() -> None:
    song, out = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        drums = separate_drums(song, Path(tmp))
        hits = detect_hits(drums)

    y, _ = librosa.load(song, sr=SR, mono=True)
    tempo, beats = librosa.beat.beat_track(y=y, sr=SR, hop_length=HOP, units="time", trim=False)
    duration = len(y) / SR
    # The tracker can stop early in quiet or irregular parts; continue the grid to the end.
    if len(beats) > 1:
        period = float(np.median(np.diff(beats)))
        tail = np.arange(beats[-1] + period, duration, period)
        beats = np.concatenate([beats, tail])

    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(song), "-ac", "2",
                    "-ar", str(SR), str(out / "audio.wav")], check=True)
    events = {
        "duration": round(duration, 3),
        "tempo": round(float(np.atleast_1d(tempo)[0]), 1),
        "beats": [round(float(b), 4) for b in beats],
        "hits": hits,
    }
    (out / "events.json").write_text(json.dumps(events))
    counts = {p: sum(h["piece"] == p for h in hits) for p in PIECES.values()}
    print(f"duration {duration:.1f}s, tempo {events['tempo']} bpm, "
          f"{len(beats)} beats, hits {counts}")


if __name__ == "__main__":
    main()
