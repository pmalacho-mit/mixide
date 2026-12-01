"""Spike 5: HT-Demucs on one song, in its own process so peak memory is per song.

    $MIXIDE_CACHE/venv/bin/python spikes/stems/separate.py "<song name>"

Reads the decoded WAV (the one decoder), writes four full-length stems to
$MIXIDE_CACHE/spike01/stems/<name>/ and 30-second excerpts to the listening set, and prints one JSON
line with time, peak memory and disk used. Audio I/O is soundfile, not torchaudio (whose version
does not match torch here)."""
import json, os, re, resource, sys, time
import numpy as np, soundfile as sf

CACHE = os.environ["MIXIDE_CACHE"]
WAV = os.path.join(CACHE, "spike01", "wav")
STEMS = os.path.join(CACHE, "spike01", "stems")
LISTEN = os.path.join(CACHE, "spike01", "listen", "stems")


def main():
    name = sys.argv[1]
    import torch
    torch.set_num_threads(os.cpu_count())
    from demucs.pretrained import get_model
    from demucs.apply import apply_model

    t0 = time.time()
    model = get_model("htdemucs")
    model.eval()
    load = time.time() - t0

    x, sr = sf.read(os.path.join(WAV, name + ".wav"), dtype="float32")
    assert sr == model.samplerate, (sr, model.samplerate)
    wav = torch.from_numpy(x.T.copy())
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std()
    t0 = time.time()
    with torch.no_grad():
        out = apply_model(model, ((wav - mean) / std)[None], device="cpu", shifts=1, split=True, overlap=0.25, progress=False, num_workers=0)[0]
    took = time.time() - t0
    out = out * std + mean

    d = os.path.join(STEMS, name)
    os.makedirs(d, exist_ok=True)
    os.makedirs(LISTEN, exist_ok=True)
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    dur = len(x) / sr
    lo = int((dur / 2 - 15) * sr)
    disk = 0
    for stem, audio in zip(model.sources, out.numpy()):
        p = os.path.join(d, stem + ".wav")
        sf.write(p, audio.T, sr, subtype="PCM_16")
        disk += os.path.getsize(p)
        sf.write(os.path.join(LISTEN, f"{slug}-{stem}.wav"), np.clip(audio.T[lo:lo + 30 * sr], -1, 1), sr, subtype="PCM_16")
    # the stems should add back up to the song
    resid = out.sum(0).numpy() - x.T
    recon_db = 10 * np.log10(np.mean(resid ** 2) / np.mean(x ** 2))
    print(json.dumps({
        "song": name, "seconds": round(dur, 1), "modelLoadSeconds": round(load, 1), "separateSeconds": round(took, 1),
        "speedX": round(dur / took, 2), "peakRssMB": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
        "stemsDiskMB": round(disk / 1e6, 1), "sources": model.sources, "sumMinusSongDb": round(float(recon_db), 1),
        "threads": torch.get_num_threads(),
    }))


if __name__ == "__main__":
    main()
