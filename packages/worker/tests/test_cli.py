"""The command line's failure paths: each names the song and the reason, stdout stays JSON lines."""
import json
import subprocess
import sys

from conftest import env_for


def run(root, cache, *args):
    r = subprocess.run([sys.executable, "-m", "mixide_worker", *args], cwd=root, env=env_for(root, cache),
                       capture_output=True, text=True, timeout=120)
    return r, [json.loads(line) for line in r.stdout.splitlines()]


def test_unknown_hash_and_missing_file_fail_by_name(workspace):
    root, cache = workspace
    r, events = run(root, cache, "stems", "0123456789abcdef", str(root / "songs" / "nope.mp3"))
    assert r.returncode == 1
    failed = [(e["song"], e["reason"]) for e in events if e["event"] == "failed"]
    assert failed[0] == ("0123456789abcdef", "no analysis in the cache for hash 0123456789abcdef")
    assert failed[1][0] == "songs/nope.mp3" and failed[1][1].startswith("no such file")
    assert events[-1]["event"] == "summary" and events[-1]["failed"] == 2


def test_empty_songs_directory_is_not_an_error(workspace):
    root, cache = workspace
    (root / "songs" / ".gitkeep").write_text("")
    r, events = run(root, cache, "analyze")
    assert r.returncode == 0, r.stderr
    assert events[0] == {"event": "start", "command": "analyze", "songs": 0}


def test_missing_cache_variable_fails_loudly(workspace):
    root, cache = workspace
    env = env_for(root, cache)
    del env["MIXIDE_CACHE"]
    (root / "songs" / "x.mp3").write_bytes(b"\0" * 100)
    r = subprocess.run([sys.executable, "-m", "mixide_worker", "analyze"], cwd=root, env=env,
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 1
    assert "MIXIDE_CACHE is not set" in r.stdout
