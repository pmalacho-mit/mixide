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
