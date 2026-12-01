"""One JSON object per line on stdout, for the engine; everything else goes to stderr.

Libraries print to stdout on their own (basic-pitch from Python, Essentia from C++). `claim_stdout`
keeps the real stdout for events only and points file descriptor 1 at stderr, so whatever else
is printed, by Python or by C, cannot be mistaken for an event."""
import json
import os
import sys

_out = None


def claim_stdout() -> None:
    global _out
    if _out is not None:
        return
    sys.stdout.flush()
    _out = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
    os.dup2(2, 1)


def emit(event: str, **fields) -> None:
    line = json.dumps({"event": event, **fields}, ensure_ascii=False)
    out = _out or sys.stdout
    out.write(line + "\n")
    out.flush()


def say(text: str) -> None:
    """Human-readable output (the summary table): stderr."""
    print(text, file=sys.stderr, flush=True)
