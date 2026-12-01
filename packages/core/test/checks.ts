// What the API accepts and refuses. This file only needs to type-check:
//   npm run check
// Every line under "Refused" must stay a compile error.
import {
  type Track, type Mix, type Playable,
  bars, beats, seconds, parallel, serial, fromSampler,
} from "../src/api.ts";

declare const harbour: Track<{ bpm: 124; key: "Em"; camelot: "9A"; seconds: 356; bars: 184; markers: "drop" }>;
declare const glasshouse: Track<{ bpm: 126; key: "Bm"; camelot: "10A"; seconds: 366; bars: 192; markers: never }>;

// ── Accepted ──

// A Track stays a Track through every call: metadata and cue points survive.
const cut = harbour.gain(-3).tempo(124).slice(harbour.bar(17)).stem("vocals");
const bpm: 124 = cut.meta.bpm;
cut.marker("drop");

// effects() can come anywhere in a chain. Controls from different effects and from
// the source itself then chain freely, in any order.
const har = harbour
  .gain(0, harbour.bar(-8))
  .effects({ sweep: "highpass", verb: "reverb" })
  .sweep.cutoff(20, harbour.bar(-24))
  .verb.mix(0.3, harbour.bar(-8), "linear")
  .sweep.cutoff(1500, harbour.end, "exp")
  .tempo(126, harbour.end, "linear")
  .gain(-60, harbour.end, "linear")
  .effects({ bassFade: "lowpass" })
  .bassFade.cutoff(200, harbour.end, "exp")
  .sweep.q(0.7);

// Calling effects() again adds more, after the earlier ones, which are still there.
// Kinds that need settings are written as objects.
const more = har
  .effects({ echo: { type: "delay", time: beats(3) }, pump: { type: "duck", by: glasshouse.stem("drums") } })
  .echo.mix(0.4)
  .pump.depth(-6)
  .verb.decay(2)
  .bassFade.q(1);

// Cutting keeps the effects, so a piece can be given further keyframes.
const [body, outro] = more.split(harbour.bar(-16));
outro.echo.feedback(0.6, harbour.bar(-4)).meta.bpm;

// A Mix can be given effects, faded and placed, using its layers' markers.
const pair: Mix = parallel(har, glasshouse.startAt(harbour.bar(-16)));
pair.effects({ lp: "lowpass" }).lp.cutoff(18000, harbour.bar(-16)).gain(-2);

// One call with two keys is the same type as two calls in the same order.
const oneCall = harbour.effects({ sweep: "highpass", verb: "reverb" });
const twoCalls = harbour.effects({ sweep: "highpass" }).effects({ verb: "reverb" });
oneCall.sweep.cutoff(200).verb.mix(0.2);
twoCalls.sweep.cutoff(200).verb.mix(0.2);

// A reverb tail is cut at the source's end unless the source is extended.
// The drop is placed at the build's original end, so the tail rings over it.
const build = harbour.slice(harbour.bar(1), harbour.bar(9));
const ringing = build.effects({ verb: "reverb" }).verb.mix(0.4).extend(bars(2));
parallel(ringing, glasshouse.startAt(build.end));

// Bars and beats are accepted by a Source, about itself.
harbour.extend(bars(2)).gain(-6, bars(8)).slice(bars(16), bars(32));
harbour.effects({ sweep: "highpass" }).sweep.cutoff(400, beats(4));
// Seconds and markers are accepted everywhere.
pair.extend(seconds(4)).gain(-6, seconds(30)).slice(harbour.bar(9));
glasshouse.startAt(seconds(10));
fromSampler(seconds(2), () => [0, 0]);

// preview() can sit anywhere in a chain and hands back the same kind of thing.
const staged = harbour
  .tempo(124)
  .preview("harbour, pinned") //                                   the whole song at this stage
  .effects({ sweep: "highpass" })
  .sweep.cutoff(1500, harbour.end, "exp")
  .preview("sweep only", harbour.bar(-16)) //                      from 16 bars before the end
  .gain(-60, harbour.end, "linear")
  .preview("last four bars", harbour.bar(-4), harbour.end);
staged.sweep.q(1).meta.bpm;
pair.preview("the overlap", harbour.bar(-16), harbour.end);

// A piece can find its own beats, and still be a Track.
harbour.slice(harbour.bar(65), harbour.bar(97)).redetect({ bpm: 96 }).bar(1);

// Helpers written against Playable give back exactly what they were given.
const quiet = <S extends Playable>(s: S): S => s.gain(-12);
quiet(more).echo.mix(0.2).meta.key;

// ── Refused ──

// @ts-expect-error a Mix has no tempo: set it on the sources inside
pair.tempo(126);
// @ts-expect-error a Mix has no bar numbers: use a layer's marker
pair.bar(17);
// @ts-expect-error a tempo keyframe must be at a marker, not at a time in seconds
harbour.tempo(126, seconds(30));
// @ts-expect-error a position is a Marker or a Length, never a bare number
harbour.gain(-6, 16);
// @ts-expect-error there is no effect called "echo" on this source
har.echo.mix(0.5);
// @ts-expect-error a high-pass filter has no "mix" control
har.sweep.mix(0.5);
// @ts-expect-error the name "verb" is already taken on this source
har.effects({ verb: "reverb" });
// @ts-expect-error "gain" is a built-in property and cannot name an effect
harbour.effects({ gain: "volume" });
// @ts-expect-error there is no kind of effect called "flanger"
harbour.effects({ fx: "flanger" });
// @ts-expect-error a delay needs its time: { type: "delay", time: beats(3) }
harbour.effects({ echo: "delay" });
// @ts-expect-error a number cannot name an effect: JavaScript would move it to the front
harbour.effects({ 1: "reverb" });
// @ts-expect-error whose bars? place a layer with a marker or seconds
glasshouse.startAt(bars(4));
// @ts-expect-error a Mix has no bars to extend by
pair.extend(bars(2));
// @ts-expect-error a Mix has no bars to cut at
pair.slice(bars(8));
// @ts-expect-error a Mix has no bars to place a keyframe at
pair.gain(-6, bars(8));
// @ts-expect-error nor do its effects' keyframes
pair.effects({ lp: "lowpass" }).lp.cutoff(400, bars(8));
// @ts-expect-error a delay on a Mix needs its time in seconds
pair.effects({ echo: { type: "delay", time: beats(3) } });
// @ts-expect-error a sampler has no beats: its length is in seconds
fromSampler(bars(2), () => [0, 0]);
// @ts-expect-error a preview needs a name
harbour.preview();
// @ts-expect-error a Mix has no bars to start a preview at
pair.preview("x", bars(8));
// @ts-expect-error harbour has no cue point called "outro"
harbour.marker("outro");
// @ts-expect-error the analysed tempo is 124
const wrong: 126 = harbour.meta.bpm;
// @ts-expect-error serial and parallel take sources and mixes, not lengths
serial(harbour, bars(8));

export { bpm, body, wrong };
