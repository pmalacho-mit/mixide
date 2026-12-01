# Spike 5: stems

Date: 2026-12-01. Measured by an agent on 4 arm64 cores with 7.7 GiB of memory and no swap. Listening is for the author.

```
$MIXIDE_CACHE/venv/bin/python spikes/stems/separate.py "<song>"     # one process per song, so peak memory is per song
```

HT-Demucs (`htdemucs`, demucs 4.0.1; 4.1.0 does not install on arm64, see `01-environment.md`), CPU, 4 threads, `shifts=1`, `overlap=0.25`, split into segments. Audio is read from the decoded WAV with `soundfile`, not through torchaudio, whose version does not match torch's here. The model (84 MB) downloads from `dl.fbaipublicfiles.com` on first use; loading it takes 3.0 s the first time, 0.2 to 0.3 s after.

Three songs: two of ordinary length with different material (Fireball: pop vocals; Doin' it Right: vocoder vocals over synths) and the longest song (All My Friends, 7:42) to see how memory grows.

| Song | Length | Separation time | Speed | Peak memory | Stems on disk (16-bit WAV) | Stems summed minus song |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 03 Fireball (feat. John Ryan) | 3:56 | 96.2 s | 2.46x | 2369 MB | 166.7 MB | -30.1 dB |
| 12 Doin' it Right | 4:11 | 96.9 s | 2.59x | 2398 MB | 177.3 MB | -33.2 dB |
| 05 All My Friends | 7:42 | 184.0 s | 2.51x | 3263 MB | 326.2 MB | -30.0 dB |

- **Speed:** about 2.5x real time, so a 4-minute song takes about 1.6 minutes, all 4 cores busy. Acceptable for the cancellable background job the spec describes; far too slow to wait for in the edit loop, so stems must be cached.
- **Memory:** 2.4 GB for a 4-minute song, 3.3 GB for 7:42: it grows with length, because the whole song and all four stems are held in memory. On this 8 GB VM with no swap, a 15-minute track would come close to the limit while the editor and engine also run. Separating in overlapping pieces of a few minutes would bound it.
- **Disk:** four 16-bit stems are four times the decoded song, about 0.7 MB per second (170 MB per 4-minute song). FLAC would roughly halve that.
- **Sanity:** the four stems add back up to the song within -30 dB.
- **ONNX:** not tried. The brief asks for it if HT-Demucs is too slow or runs out of memory, and it did neither.

## For the author: listening

On the spike page, tab "Stems": for each song, 30 seconds from the middle as four files (vocals, drums, bass, other). Listen for bleed, warbling and lost transients.

| Song | Usable? | Worst stem | Notes |
| --- | --- | --- | --- |
| *pending* | | | |
