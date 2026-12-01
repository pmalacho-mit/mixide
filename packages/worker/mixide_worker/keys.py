"""Keys: MixIDE notation (sharps, "m" for minor, as api.ts's Key type), Camelot codes, the two
audio key detectors (Essentia KeyExtractor with the edma profile, libkeyfinder), and a key from
pitch-class weights (Krumhansl-Schmuckler or Temperley profiles), used for notes."""
import subprocess

import numpy as np

from .paths import WorkerError, keyfinder_cli

NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLATS = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#", "Cb": "B", "Fb": "E"}
# Camelot: minor keys are A, major keys B. 8B is C major, 8A is A minor.
CAMELOT_MAJOR = {"B": 1, "F#": 2, "C#": 3, "G#": 4, "D#": 5, "A#": 6, "F": 7, "C": 8, "G": 9, "D": 10, "A": 11, "E": 12}

# Key profiles, C first. Krumhansl and Kessler (1982); Temperley (2001, Kostka-Payne corpus).
PROFILES = {
    "krumhansl": (
        [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
        [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    ),
    "temperley": (
        [0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400],
        [0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330],
    ),
}


def norm(key: str) -> str:
    """'Eb' + 'm' style, 'Ebm', or 'A#m' -> MixIDE notation ('D#m'). Raises on anything else."""
    minor = key.endswith("m")
    root = key[:-1] if minor else key
    root = FLATS.get(root, root)
    if root not in NOTES:
        raise ValueError(f"not a key: {key!r}")
    return root + ("m" if minor else "")


def camelot(key: str) -> str:
    minor = key.endswith("m")
    root = key[:-1] if minor else key
    if minor:  # the relative major is 3 semitones up
        return f"{CAMELOT_MAJOR[NOTES[(NOTES.index(root) + 3) % 12]]}A"
    return f"{CAMELOT_MAJOR[root]}B"


def relation(a: str, b: str) -> str:
    """How two keys relate: same, relative (Am/C), parallel (Am/A), fifth (Camelot neighbour), other."""
    if a == b:
        return "same"
    ca, cb = camelot(a), camelot(b)
    na, nb = int(ca[:-1]), int(cb[:-1])
    if na == nb:
        return "relative"
    if a.rstrip("m") == b.rstrip("m"):
        return "parallel"
    if ca[-1] == cb[-1] and abs(na - nb) % 12 in (1, 11):
        return "fifth"
    return "other"


def essentia_edma(mono, sr):
    """(key, strength) from Essentia's KeyExtractor with the edma profile."""
    import essentia.standard as es
    k, scale, strength = es.KeyExtractor(profileType="edma", sampleRate=sr)(np.asarray(mono, dtype=np.float32))
    return norm(k + ("m" if scale == "minor" else "")), float(strength)


def libkeyfinder(stereo, sr):
    """libkeyfinder's key, or None when it hears silence."""
    cli = keyfinder_cli()
    if not cli.exists():
        raise WorkerError(f"libkeyfinder command line not found at {cli} (set MIXIDE_KEYFINDER, or build it "
                          "with spikes/env/build-keyfinder.sh)")
    data = np.ascontiguousarray(stereo, dtype="<f4").tobytes()
    r = subprocess.run([str(cli), str(sr)], input=data, capture_output=True)
    if r.returncode != 0:
        raise WorkerError(f"libkeyfinder failed: {r.stderr.decode(errors='replace').strip()}")
    out = r.stdout.decode().strip()
    return None if out == "silence" else norm(out)


def from_pitch_classes(weights, profile="krumhansl"):
    """(key, r): the key whose profile correlates best with 12 pitch-class weights (C first), with
    the Pearson correlation. (None, 0.0) when there are no weights."""
    w = np.asarray(weights, dtype=float)
    if w.shape != (12,) or not np.any(w > 0) or np.allclose(w, w[0]):
        return None, 0.0
    major, minor = (np.asarray(p, dtype=float) for p in PROFILES[profile])
    best = (None, -2.0)
    for tonic in range(12):
        for prof, suffix in ((major, ""), (minor, "m")):
            r = float(np.corrcoef(w, np.roll(prof, tonic))[0, 1])
            if r > best[1]:
                best = (NOTES[tonic] + suffix, r)
    return best


def summarise(candidates):
    """The `key` object of analysis.json from its candidates: the chosen key is Essentia's edma;
    `agree` is true when every candidate that gave a key gave the same one."""
    edma = next((c for c in candidates if c["detector"] == "essentia-edma"), None)
    if edma is None or edma.get("key") is None:
        raise WorkerError("Essentia gave no key")
    keys = {c["key"] for c in candidates if c.get("key")}
    return {
        "key": edma["key"],
        "camelot": camelot(edma["key"]),
        "confidence": edma["strength"],
        "agree": len(keys) == 1,
        "candidates": candidates,
    }
