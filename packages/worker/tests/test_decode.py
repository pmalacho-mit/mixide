"""The one decoder, and the failures ffmpeg's exit status does not catch (brief 01)."""
import subprocess

import numpy as np
import pytest
import soundfile as sf

from mixide_worker.decode import DecodeError, decode, probe

SR = 44100


def encode(wav, out, *args):
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(wav), *args, str(out)], check=True)
    return out


@pytest.fixture
def click(tmp_path):
    """3 s of silence with a click at exactly 0.5 s, at 48 kHz mono so decode must resample and upmix."""
    x = np.zeros(3 * 48000, np.float32)
    x[24000:24020] = 0.9
    p = tmp_path / "click.wav"
    sf.write(p, x, 48000)
    return p


@pytest.mark.parametrize("ext,codec", [("m4a", "aac"), ("mp3", "libmp3lame"), ("m4a", "alac"), ("flac", "flac")])
def test_decodes_to_44k_stereo_16bit_without_moving_the_click(tmp_path, click, ext, codec):
    src = encode(click, tmp_path / f"c-{codec}.{ext}", "-c:a", codec)
    info = decode(src, tmp_path / "out.wav")
    i = sf.info(tmp_path / "out.wav")
    assert (i.samplerate, i.channels, i.subtype) == (SR, 2, "PCM_16")
    assert info["frames"] == i.frames and abs(info["seconds"] - 3) < 0.1
    y, _ = sf.read(tmp_path / "out.wav")
    at = int(np.argmax(np.abs(y[:, 0])))
    assert abs(at - SR // 2) <= 32, f"{codec}: the click moved {at - SR // 2} samples"


def test_not_audio_fails_with_a_reason(tmp_path):
    p = tmp_path / "notes.mp3"
    p.write_text("not audio at all\n" * 100)
    with pytest.raises(DecodeError, match="ffprobe cannot read it"):
        decode(p, tmp_path / "out.wav")
    assert not (tmp_path / "out.wav").exists()


def test_truncated_m4a_fails(tmp_path, click):
    """moov at the end (ffmpeg's default): cut in half, the index is gone."""
    src = encode(click, tmp_path / "c.m4a", "-c:a", "aac")
    data = src.read_bytes()
    cut = tmp_path / "cut.m4a"
    cut.write_bytes(data[: len(data) // 2])
    with pytest.raises(DecodeError):
        decode(cut, tmp_path / "out.wav")
    assert not (tmp_path / "out.wav").exists()


def test_partial_m4a_fails_with_the_lengths(tmp_path):
    """moov at the front: ffmpeg decodes what is there and exits 0; the length check catches it."""
    rng = np.random.default_rng(0)
    long = tmp_path / "long.wav"
    sf.write(long, (rng.standard_normal((20 * SR, 2)) * 0.1).astype(np.float32), SR)
    src = encode(long, tmp_path / "fast.m4a", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart")
    data = src.read_bytes()
    cut = tmp_path / "cut.m4a"
    cut.write_bytes(data[: len(data) // 2])
    with pytest.raises(DecodeError, match=r"partial file: decoded .* of the 20\.0\d* s the container declares"):
        decode(cut, tmp_path / "out.wav")
    assert not (tmp_path / "out.wav").exists()


def test_copy_protected_tag_is_refused_before_decoding(tmp_path, click):
    """A FairPlay file's sample entry is 'drms' where a normal AAC file has 'mp4a'."""
    src = encode(click, tmp_path / "c.m4a", "-c:a", "aac")
    data = src.read_bytes()
    assert data.count(b"mp4a") >= 1
    drm = tmp_path / "drm.m4a"
    drm.write_bytes(data.replace(b"mp4a", b"drms", 1))
    assert probe(drm)["tag"] == "drms"
    with pytest.raises(DecodeError, match="copy-protected"):
        decode(drm, tmp_path / "out.wav")
