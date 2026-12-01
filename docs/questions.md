# Questions for the author

Open design questions found while building, each with a proposal. Implementations follow the proposal until the author says otherwise.

## 1. Bar 1 is the first real bar line: what about the beats before it? (2026-12-01)

The author decided that bar 1 is a source's first real bar line, not its start (4 of 11 test songs have 1 to 3 pickup beats before their first bar line). That leaves three details.

**a. What do `bars(n)` and `beats(n)` count from, when used as a place?** `api.ts` says a Musical point is "a count of that source's own bars or beats from its start". With a pickup, `bars(8)` from the start would not be `bar(9)`.
*Proposal:* Musical points count from bar 1, so `bars(8)` is `bar(9)` and `beats(0)` is bar 1's first beat. Musical *lengths* (`extend(bars(2))`) are unaffected.

**b. How is the pickup addressed?** `bar(0)` is an error and negative numbers count from the end.
*Proposal:* the pickup has no bar or beat numbers. It is reached with `start` and `seconds()`, and the visualizer labels it "pickup".

**c. Does the rule apply to slices that start mid-bar?** (This was the spec's open question.)
*Proposal:* yes, the same rule everywhere. A slice's bar 1 is the first bar line at or after the slice's start; the part before it is that slice's pickup. A slice cut on a bar line, which is the usual case, is unaffected.

## 2. startAt() places a layer's first sample, not its bar 1 (2026-12-01)

`api.ts` says a layer starts "at a Marker in another layer", and the core does exactly that: the layer's `start` goes at the marker. The examples write `har.startAt(sunOutro.start)` meaning "harbour's bar 1 on the first beat of sunrise's outro". With real songs a Track's start is the file's first sample, and bar 1 comes later: on all 11 analysed songs, by 13 ms to 1.44 s (4 of them have 2 or 3 pickup beats). So harbour's bar 1 lands late by its lead-in, out of phase. The examples only line up today because their synthetic stand-in songs begin on bar 1.
*Proposal:* let startAt() say which point of the layer to align: `har.startAt(sunOutro.start, har.bar(1))`, "put my bar 1 there" (the part before it then sounds before the marker; refused if that would be before the mix starts). The alternative needs no API change but every example changes: slice first, `harbour.slice(harbour.bar(1))`. Either way api.ts, checks.ts and the examples need the author.

## 3. Keyframes for a repeated piece's effects, after repeat() (2026-12-01)

`repeat()` returns `this`, so `piece.effects({ v: "reverb" }).repeat(4).v.mix(0.5)` type-checks. But each repetition plays the piece exactly as it was, effects included (their tails stop at the piece's end), so a keyframe placed on the repeat has no single meaning: the repetition it falls in, or all of them?
*Implemented:* a positioned error ("the effect "v" belongs to the piece that was repeated: set its keyframes before repeat(), or add a new effect after it"). gain() and pitch() after repeat() are the repeat's own controls, over the whole: gain on the sum, pitch added into every repetition.
*Proposal:* keep the error. If the types should refuse it too, repeat() would return the type without the earlier effects' handles (an api.ts change).

## 4. A delay's time in beats under a tempo ramp (2026-12-01)

`api.ts`: on a Source a delay's time "may be in that source's own beats, and then follows its tempo". `resolved.ts` has one number of seconds (`settings.time`). The core converts at the tempo where the clip (or repetition) starts, so under a ramp the delay does not follow.
*Proposal:* `settings.time` becomes a Curve in seconds, or the renderer gets the time in beats and converts through the clip's `tempo` samples.

## 5. NodeJSON's `name` and preview()'s own `name` (2026-12-01)

`resolved.ts`: `NodeJSON.name` is the variable a node was assigned to, and kind-specific fields keep their `api.ts` names, preview's `name` among them. For a preview node the two collide.
*Implemented:* on preview nodes `name` is the preview's name and the variable goes in `variable`.
*Proposal:* call the variable `variable` on every node.

## 6. Where sound plays by default (2026-12-01)

The spec has sound "played by a web page" and the visualizer as its own browser tab. The editor is itself a page in the author's Chrome, and VSCodium gives its webview frames `allow="autoplay"`. So the extension plays in a panel inside the editor: a click on a play button in the editor is enough, measured in headless Chromium with Chrome's default autoplay policy and seen working in the author's editor (`docs/results/03-extension.md`). The Mirror tab can play instead (`mixide.playIn: "visualizer"`).
*Implemented:* the editor's panel by default. The visualizer tab stays the place for the timeline.
*Proposal:* keep it. If the author agrees, spec sections 2 and 10 should say that the editor's panel is where sound plays while writing.
