"""Collect the author's answers from the listening page and unblind them, as Markdown.

    python3 spikes/sound/answers.py > /tmp/answers.md

Reads $MIXIDE_CACHE/spike01/answers/<set>.json (written by the page) and each set's manifest, maps
"Version B" back to its stretcher and "Chord 2" back to its key and detectors, and prints one
table per set plus a tally of stretcher preferences. Prints what is missing rather than guessing."""
import collections, json, os

CACHE = os.environ["MIXIDE_CACHE"]
LISTEN = os.path.join(CACHE, "spike01", "listen")
ANSWERS = os.path.join(CACHE, "spike01", "answers")


def load(set_id):
    m = json.load(open(os.path.join(LISTEN, set_id, "manifest.json")))
    p = os.path.join(ANSWERS, set_id + ".json")
    a = json.load(open(p)) if os.path.exists(p) else None
    return m, a


def stretch():
    m, a = load("stretch")
    print("## Stretchers (unblinded)\n")
    if not a:
        print("No answers saved yet.\n"); return
    print(f"Saved {a['savedAt']}.\n\n| Case | Best | Worst | Notes |\n| --- | --- | --- | --- |")
    best, worst = collections.Counter(), collections.Counter()
    answered = 0
    for c in m["cases"]:
        ans = a["answers"].get(c["id"], {})
        slug, cid = c["id"].rsplit("-", 1) if not c["id"].endswith("glide") else (c["id"][:-6], "glide")
        for suffix in ("tempo+3", "tempo+8", "tempo-8", "pitch+2", "pitch-3"):
            if c["id"].endswith(suffix):
                slug, cid = c["id"][: -len(suffix) - 1], suffix
        def who(v):
            if not v or not v.startswith("Version"):
                return v or "-"
            return m["meta"].get(f"{slug}/{cid}/{v[-1]}", "?")
        b, w = who(ans.get("best")), who(ans.get("worst"))
        if ans.get("best"):
            answered += 1; best[b] += 1
        if ans.get("worst"):
            worst[w] += 1
        print(f"| {c['title']} | {b} | {w} | {ans.get('notes', '').strip()} |")
    print(f"\nAnswered {answered} of {len(m['cases'])} cases. Best: {dict(best)}. Worst: {dict(worst)}.\n")


def simple(set_id, title, unblind=None):
    m, a = load(set_id)
    print(f"## {title}\n")
    if not a:
        print("No answers saved yet.\n"); return
    qs = []
    for c in m["cases"]:
        for q in c.get("questions", []):
            if q["id"] not in qs:
                qs.append(q["id"])
    print(f"Saved {a['savedAt']}.\n\n| Song | " + " | ".join(qs) + " | Notes |\n| --- | " + " | ".join("---" for _ in qs) + " | --- |")
    for c in m["cases"]:
        ans = a["answers"].get(c["id"], {})
        cells = []
        for q in qs:
            v = ans.get(q, "-")
            blind_key = f"{c['id']}/{v[-1]}" if isinstance(v, str) else None
            if isinstance(v, str) and v.startswith("Version") and blind_key in m.get("meta", {}):
                v = f"{v} = {m['meta'][blind_key]}"
            if unblind and isinstance(v, str) and v.startswith("Chord"):
                meta = m["meta"].get(f"{c['id']}/chord{v.split()[-1]}", {})
                v = f"{v} = {meta.get('key')} ({', '.join(meta.get('detectors', []))})"
            cells.append(v)
        print(f"| {c['title']} | " + " | ".join(cells) + f" | {ans.get('notes', '').strip()} |")
    print()


if __name__ == "__main__":
    stretch()
    simple("beats", "Beats")
    simple("keys", "Keys (unblinded)", unblind=True)
    simple("stems", "Stems")
    simple("render", "Renderer (unblinded)")
    log = os.path.join(CACHE, "spike01", "sound-log.jsonl")
    print("## Sound check\n")
    for line in open(log):
        e = json.loads(line)
        if e.get("what") in ("heard", "stream-done"):
            print(f"- {e['at']} {e['what']}: " + json.dumps({k: v for k, v in e.items() if k not in ('at', 'event', 'client', 'type', 'what', 'pageMs', 'arrivalsMs')}))
