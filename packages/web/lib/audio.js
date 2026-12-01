// Playback in the page (the VM has no sound device; spec section 2). One AudioContext per page,
// created on the first click. Long audio (songs, renders) plays through an <audio> element so it
// starts at once and seeks over HTTP ranges; short sounds (clicks, chords) are synthesised.
import { NOTES } from "./music.js";

let ctx = null;
let master = null;
const gateListeners = [];

/** The AudioContext, or null before the page has had a click. */
export function audioContext() { return ctx; }

/** Shows "Enable audio" until clicked (browsers block sound before a gesture). */
export function audioGate() {
  if (ctx) return;
  const b = document.createElement("button");
  b.className = "audio-gate";
  b.textContent = "Enable audio";
  b.onclick = () => enable();
  document.body.append(b);
  const anyClick = () => { enable(); document.removeEventListener("pointerdown", anyClick, true); };
  document.addEventListener("pointerdown", anyClick, true);
}

export function enable() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  if (ctx.state !== "running") ctx.resume();
  document.querySelector(".audio-gate")?.remove();
  for (const f of gateListeners.splice(0)) f(ctx);
  return ctx;
}
export function onAudioEnabled(f) { if (ctx) f(ctx); else gateListeners.push(f); }

/**
 * A player for one long sound at a time. `pos()` is where in the media the listener is now,
 * corrected for the output device's latency (264 ms on the author's Mac in brief 01).
 */
export class Player {
  constructor() {
    this.el = new Audio();
    this.el.preload = "auto";
    this.el.crossOrigin = "anonymous";
    this.node = null;
    this.url = null;
    this.listeners = new Set();
    this.raf = 0;
    this.el.addEventListener("ended", () => this.emit());
    this.el.addEventListener("pause", () => this.emit());
    this.el.addEventListener("play", () => this.tick());
  }
  connect() {
    if (this.node || !ctx) return;
    this.node = ctx.createMediaElementSource(this.el);
    this.gain = ctx.createGain();
    this.node.connect(this.gain).connect(master);
  }
  get playing() { return !this.el.paused && !this.el.ended; }
  /** Play `url` from `offset` seconds. */
  async play(url, offset = 0) {
    enable();
    this.connect();
    if (this.url !== url) { this.el.src = url; this.url = url; }
    this.el.currentTime = Math.max(0, offset);
    await this.el.play();
  }
  stop() { this.el.pause(); }
  toggle() { if (this.playing) this.stop(); else if (this.url) this.el.play(); }
  /** Seconds into the media that the listener hears now. */
  pos() {
    const lat = ctx ? (ctx.outputLatency || ctx.baseLatency || 0) : 0;
    return this.playing ? Math.max(0, this.el.currentTime - lat) : this.el.currentTime;
  }
  setGainDb(db) { if (this.gain) this.gain.gain.value = 10 ** (db / 20); }
  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit() { for (const f of this.listeners) f(this); }
  tick() {
    cancelAnimationFrame(this.raf);
    const loop = () => { this.emit(); if (this.playing) this.raf = requestAnimationFrame(loop); };
    loop();
  }
}

/**
 * A metronome locked to a Player: a click on every beat time (media seconds), a brighter one on
 * bar lines. Scheduled a little ahead from the element's clock.
 */
export class Clicker {
  constructor(player) {
    this.player = player;
    this.beats = [];
    this.bars = new Set();
    this.on = false;
    this.timer = 0;
    this.lastScheduled = -1;
  }
  set(beats, barTimes) { this.beats = beats; this.bars = new Set(barTimes.map((t) => t.toFixed(3))); this.lastScheduled = -1; }
  toggle(on = !this.on) {
    this.on = on;
    clearInterval(this.timer);
    if (on) { enable(); this.lastScheduled = -1; this.timer = setInterval(() => this.schedule(), 40); }
    return on;
  }
  schedule() {
    if (!ctx || !this.player.playing) { this.lastScheduled = -1; return; }
    const mediaNow = this.player.el.currentTime;
    const ahead = 0.15;
    for (const t of this.beats) {
      if (t <= this.lastScheduled || t < mediaNow) continue;
      if (t > mediaNow + ahead) break;
      const when = ctx.currentTime + (t - mediaNow) / (this.player.el.playbackRate || 1);
      blip(when, this.bars.has(t.toFixed(3)));
      this.lastScheduled = t;
    }
  }
}

function blip(when, accent) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = accent ? 2000 : 1000;
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(accent ? 0.5 : 0.3, when + 0.002);
  g.gain.exponentialRampToValueAtTime(0.001, when + (accent ? 0.06 : 0.035));
  o.connect(g).connect(master);
  o.start(when);
  o.stop(when + 0.08);
}

/** A soft sustained triad of `key` ("A#m", "C") for `seconds`, to hear whether a key fits. */
export function playChord(key, seconds = 6, level = 0.08) {
  const c = enable();
  const minor = key.endsWith("m");
  const root = NOTES.indexOf(minor ? key.slice(0, -1) : key);
  const f0 = 130.81 * 2 ** (root / 12);
  const out = c.createGain();
  const t = c.currentTime;
  out.gain.setValueAtTime(0, t);
  out.gain.linearRampToValueAtTime(level, t + 1);
  out.gain.setValueAtTime(level, t + seconds - 1);
  out.gain.linearRampToValueAtTime(0, t + seconds);
  const lp = c.createBiquadFilter();
  lp.type = "lowpass"; lp.frequency.value = 1800;
  out.connect(lp).connect(master);
  const oscs = [];
  for (const semis of [0, minor ? 3 : 4, 7, 12]) {
    for (const det of [-4, 4]) {
      const o = c.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = f0 * 2 ** (semis / 12);
      o.detune.value = det;
      const g = c.createGain(); g.gain.value = 0.25;
      o.connect(g).connect(out);
      o.start(t); o.stop(t + seconds + 0.1);
      oscs.push(o);
    }
  }
  return { stop() { out.gain.cancelScheduledValues(c.currentTime); out.gain.setTargetAtTime(0, c.currentTime, 0.1); } };
}
