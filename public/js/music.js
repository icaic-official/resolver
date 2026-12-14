// Procedural music of the resolver, synthesized with the Web Audio API (no audio files).
//
// A step sequencer plays a minor-key score that it makes up as it goes, from two numbers:
//  - intensity (0–1): how far the resolver has come (suspense()). It sets the tempo, the key (a
//    semitone higher at every quarter) and which layers play: a pad and a few bell notes at the
//    start, then a pulsing bass, a heartbeat kick, ticking hats, an arpeggio, a backbeat and
//    tremolo strings.
//  - tension (0–1): short-lived, raised by what happens on the board and released when it lands.
//
// What happens on the board is part of the score rather than a sound effect on top of it:
//  - a reveal or a best score selected (scene().hold): the groove moves onto a suspended dominant
//    chord and thins a little over a few seconds, as a ticking clock fades in;
//  - reveal(): the score pops, and when the participant climbs, a riser, a drum roll and one
//    plucked note per row overtaken run up the scale to the tonic, which lands with the row: bell,
//    chord, boom and cymbal. All of it is scaled by jumpTension(), so one place is two quiet notes
//    and a jump over half the board the loudest moment of the show;
//  - pop() / sweep(): the rows of a whole-board stage showing their scores, as harp notes that
//    rise with the board;
//  - sort(): the rows sorting, as one voice per moving row that glides from the pitch of its old
//    position to that of its new one (up the board is up in pitch) and settles on the tonic chord;
//  - best() and fanfare(): the scan for a best score, and the medals, which turn the key to major.
//
// Browsers only start audio after a key press or click, so the keyboard and click handlers call
// unlock(). M switches between music with effects, effects only, and silence (remembered).
// setEnabled() is the admin page's Sound switch over all of it, off by default.

const MODE_KEY = 'icaic-resolver:sound';
const LEGACY_MUTE_KEY = 'icaic-resolver:muted';
export const SOUND_MODES = ['all', 'fx', 'off'];

const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));

/** Frequency of a MIDI note. */
export const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  melodic: [0, 2, 3, 5, 7, 9, 11], // ascending runs: the leading tone pulls into the tonic
  pentaMinor: [0, 3, 5, 7, 10],
  pentaMajor: [0, 2, 4, 7, 9],
  triad: [0, 3, 7],
};

/**
 * How far the resolver has come, 0–1, from its steps and the number of them done: silence in the
 * alphabetical order, rising through the validation stages (to about 0.3), the flagged standings,
 * and then with every reveal up to 1; the best scores stay just under that.
 */
export function suspense(steps, pos) {
  if (!steps?.length || pos <= 0) return 0;
  const p = Math.min(pos, steps.length);
  const count = (type, end) => { let c = 0; for (let i = 0; i < end; i++) if (steps[i].type === type) c++; return c; };
  const { type } = steps[p - 1];
  if (type === 'val') return 0.06 + 0.24 * (count('val', p) / count('val', steps.length));
  if (type === 'promote') return 0.36;
  if (type === 'reveal') return 0.38 + 0.62 * (count('reveal', p) / count('reveal', steps.length));
  return 0.92;
}

/**
 * Tension of a participant jumping `rows` places on a board of `n` rows, 0–1. Logarithmic, so the
 * first few places count the most; a jump over 60% of the board (at least 8 and at most 30 rows)
 * is full strength.
 */
export function jumpTension(rows, n) {
  if (!(rows > 0)) return 0;
  const full = clamp((Math.max(1, n) - 1) * 0.6, 8, 30);
  return Math.min(1, Math.log2(1 + rows) / Math.log2(1 + full));
}

/** MIDI note of a scale degree (0 = the tonic; negative degrees go below it). */
export function degreeMidi(scale, tonic, degree) {
  const oct = Math.floor(degree / scale.length);
  return tonic + 12 * oct + scale[degree - oct * scale.length];
}

/** The MIDI note nearest to `midi` (which may be fractional) whose pitch class above `tonic` is in `scale`. */
export function nearestMidi(midi, scale, tonic) {
  let best = Math.round(midi);
  let dist = Infinity;
  for (let m = Math.floor(midi) - 6; m <= Math.ceil(midi) + 6; m++) {
    if (!scale.includes((((m - tonic) % 12) + 12) % 12)) continue;
    const d = Math.abs(m - midi);
    if (d < dist) { dist = d; best = m; }
  }
  return best;
}

/** Progress (0–1) of a CSS cubic-bezier([x1, y1, x2, y2]) at `points` evenly spaced times. */
export function easeCurve([x1, y1, x2, y2], points) {
  const at = (a, b, u) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
  const out = new Float32Array(points);
  let u = 0;
  for (let k = 0; k < points; k++) {
    const x = k / (points - 1);
    while (u < 1 && at(x1, x2, u) < x) u += 0.002;
    out[k] = clamp(at(y1, y2, Math.min(1, u)));
  }
  out[points - 1] = 1;
  return out;
}

// Two bars (32 sixteenths) per chord, as semitones above the tonic; `bass` is the bass note.
const MINOR = [
  { id: 'i', tones: [0, 3, 7], bass: 0 },
  { id: 'VI', tones: [8, 0, 3], bass: -4 },
  { id: 'iv', tones: [5, 8, 0], bass: -7 },
  { id: 'Vsus', tones: [7, 0, 2], bass: -5 },
];
const DOMINANT = { id: 'V', tones: [7, 1, 4], bass: -5 }; // last bar of the cycle
const MAJOR = [
  { id: 'I', tones: [0, 4, 7], bass: 0 },
  { id: 'V', tones: [7, 11, 2], bass: -5 },
  { id: 'vi', tones: [9, 0, 4], bass: -3 },
  { id: 'IV', tones: [5, 9, 0], bass: -7 },
];
const HOLD = { id: 'hold', tones: [7, 0, 2], bass: -5 }; // suspended dominant: waits for the tonic
const CYCLE = 128;
const ARP = [0, 2, 4, 2, 5, 4, 2, 3];
const AHEAD = 0.14; // seconds scheduled ahead of the clock
const RATE = 0.07; // intensity per second: a jump (fast forward, undo) is eased in

/**
 * The music itself, on any AudioContext (an OfflineAudioContext too: pass `clock`, a function
 * giving the time to schedule from, and call tick() as it advances).
 */
export class Engine {
  constructor(ctx, { clock = null, random = Math.random } = {}) {
    this.ctx = ctx;
    this.clock = clock;
    this.rand = random;
    this.mode = 'groove'; // 'groove' | 'hold' | 'finale'
    this.step = 0;
    this.nextTime = null;
    this.target = 0; // intensity asked for
    this.I = 0; // intensity played, easing towards it
    this.key = 0; // semitones above D
    this.resync = null; // { time, step, mode }: where the sequencer restarts when an event lands
    this.tension = []; // breakpoints { t, v }
    this.started = false;
    this.pad = { id: '', voices: [] };
    this.walk = 5;
    this.landed = false;
    this.settle = 0;
    this.noiseBuf = null;
    this.graph();
  }

  now() { return this.clock ? this.clock() : this.ctx.currentTime; }

  get tonic() { return 38 + this.key; } // D2 and up

  // ---- signal chain ----

  graph() {
    const c = this.ctx;
    // Everything goes through a gentle compressor (the gain after it takes back the make-up gain
    // browsers add) and a soft clipper, so the loudest landing cannot distort.
    this.comp = c.createDynamicsCompressor();
    this.comp.threshold.value = -10;
    this.comp.knee.value = 8;
    this.comp.ratio.value = 4;
    this.comp.attack.value = 0.004;
    this.comp.release.value = 0.22;
    const trim = c.createGain();
    trim.gain.value = 0.42; // takes back the make-up gain, and half again for the clipper's range of ±2
    const clip = c.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 512 - 1) * 2;
      const a = Math.abs(x);
      curve[i] = Math.sign(x) * (a <= 0.6 ? a : 0.6 + 0.38 * Math.tanh((a - 0.6) / 0.38));
    }
    clip.curve = curve;
    this.out = this.comp.connect(trim).connect(clip);
    this.out.connect(c.destination);

    this.reverb = c.createConvolver();
    this.reverb.buffer = this.impulse(2.6);
    const wet = c.createGain();
    wet.gain.value = 0.85;
    this.reverb.connect(wet).connect(this.comp);

    this.music = this.bus(); // the score's switch (off for effects only)
    this.bg = this.bus(this.music); // the score, at a level that follows its energy
    this.bg.dry.gain.value = 0.3;
    this.bg.wet.gain.value = 0.3;
    this.fx = this.fxBus(); // what happens on the board

    // Pad: every chord's notes go through one filter that opens with the intensity.
    this.padFilter = c.createBiquadFilter();
    this.padFilter.type = 'lowpass';
    this.padFilter.frequency.value = 400;
    this.padFilter.Q.value = 0.6;
    this.send(this.padFilter, this.bg, 0.35);

    // Arpeggio echo.
    this.arpBus = c.createGain();
    const delay = c.createDelay(1);
    delay.delayTime.value = 0.34;
    const feedback = c.createGain();
    feedback.gain.value = 0.3;
    const echo = c.createGain();
    echo.gain.value = 0.4;
    this.arpBus.connect(delay).connect(feedback).connect(delay);
    delay.connect(echo).connect(this.bg.dry);
    this.send(this.arpBus, this.bg, 0.2);
  }

  /** A mixing bus: `dry` to the output, `wet` to the reverb (or to those of the bus `into`). */
  bus(into = { dry: this.comp, wet: this.reverb }) {
    const dry = this.ctx.createGain();
    dry.connect(into.dry);
    const wet = this.ctx.createGain();
    wet.connect(into.wet);
    return { dry, wet };
  }

  fxBus() {
    const bus = this.bus();
    bus.dry.gain.value = 0.7;
    bus.wet.gain.value = 0.7;
    return bus;
  }

  /** Connects a voice to a bus, with `reverb` of it sent to the reverb. */
  send(node, bus, reverb = 0) {
    node.connect(bus.dry);
    if (reverb > 0) {
      const g = this.ctx.createGain();
      g.gain.value = reverb;
      node.connect(g).connect(bus.wet);
    }
  }

  /** Volume of the score (0 for effects only). */
  setMusicLevel(level) {
    const t = this.ctx.currentTime;
    this.music.dry.gain.setTargetAtTime(level, t, 0.05);
    this.music.wet.gain.setTargetAtTime(level, t, 0.05);
  }

  impulse(seconds) {
    const c = this.ctx;
    const len = Math.floor(c.sampleRate * seconds);
    const buf = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let y = 0;
      for (let i = 0; i < len; i++) {
        y += 0.35 * (Math.random() * 2 - 1 - y); // darker than white noise
        d[i] = y * Math.exp(-i / (c.sampleRate * 0.5));
      }
    }
    return buf;
  }

  // ---- building blocks ----

  osc(type, freq, t, end, detune = 0) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (detune) o.detune.value = detune;
    o.start(t);
    o.stop(end);
    return o;
  }

  noise(t, end) {
    const c = this.ctx;
    if (!this.noiseBuf) {
      this.noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    src.start(t, this.rand() * 1.5);
    src.stop(end);
    return src;
  }

  filter(type, freq, q = 0.7) {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }

  /** A gain that rises to `peak` in `attack` seconds from `t` and dies away over `decay`. */
  env(t, attack, peak, decay) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    return g;
  }

  // ---- instruments ----

  kick(t, v) {
    const o = this.osc('sine', 130, t, t + 0.4);
    o.frequency.exponentialRampToValueAtTime(44, t + 0.11);
    o.connect(this.env(t, 0.003, 0.62 * v, 0.3)).connect(this.bg.dry);
  }

  bass(t, midi, v, bright, len) {
    const f = hz(midi);
    const lp = this.filter('lowpass', 180 + 1500 * bright, 1.2);
    lp.frequency.setValueAtTime(180 + 1500 * bright, t);
    lp.frequency.exponentialRampToValueAtTime(140, t + len);
    const g = this.env(t, 0.006, 0.24 * v, len);
    this.osc('sawtooth', f, t, t + len + 0.05).connect(lp);
    this.osc('sine', f, t, t + len + 0.05).connect(lp);
    lp.connect(g).connect(this.bg.dry);
  }

  hat(t, v, open) {
    const len = open ? 0.13 : 0.035;
    const hp = this.filter('highpass', 7200);
    this.noise(t, t + len + 0.05).connect(hp).connect(this.env(t, 0.001, 0.075 * v, len)).connect(this.bg.dry);
  }

  /** The clock of a hold: tick, tock. */
  clockTick(t, v, tock) {
    const bp = this.filter('bandpass', tock ? 1900 : 2600, 9);
    const g = this.env(t, 0.001, 0.3 * v, 0.045);
    this.noise(t, t + 0.1).connect(bp).connect(g);
    this.send(g, this.bg, 0.3);
  }

  snare(t, v, bus = this.bg) {
    const g = this.env(t, 0.001, 0.17 * v, 0.15);
    this.noise(t, t + 0.25).connect(this.filter('bandpass', 1900, 0.8)).connect(g);
    const o = this.osc('triangle', 195, t, t + 0.15);
    o.frequency.exponentialRampToValueAtTime(140, t + 0.08);
    const og = this.env(t, 0.001, 0.1 * v, 0.09);
    o.connect(og);
    this.send(g, bus, 0.25);
    og.connect(bus.dry);
  }

  /** A plucked note: the arpeggio, the pops of a stage, and the rows a participant overtakes. */
  pluck(t, midi, v, { bright = 0.5, decay = 0.3, bus = this.fx, reverb = 0.3, click = false, dest = null } = {}) {
    const f = hz(midi);
    const lp = this.filter('lowpass', 600 + 5000 * bright, 1);
    lp.frequency.setValueAtTime(600 + 5000 * bright, t);
    lp.frequency.exponentialRampToValueAtTime(500, t + decay);
    const g = this.env(t, 0.004, v, decay);
    this.osc('triangle', f, t, t + decay + 0.05).connect(lp);
    const sq = this.ctx.createGain();
    sq.gain.value = 0.22;
    this.osc('square', f, t, t + decay + 0.05).connect(sq).connect(lp);
    lp.connect(g);
    if (click) { // the click of a slot-machine reel under the note
      const cg = this.env(t, 0.001, v * 0.6, 0.02);
      this.noise(t, t + 0.05).connect(this.filter('bandpass', 3200, 2)).connect(cg).connect(bus.dry);
    }
    if (dest) g.connect(dest); else this.send(g, bus, reverb);
  }

  bell(t, midi, v, decay = 1.6, bus = this.fx) {
    const f = hz(midi);
    const g = this.env(t, 0.006, v, decay);
    for (const [ratio, level] of [[1, 1], [2, 0.35], [3.01, 0.13], [4.2, 0.05]]) {
      const pg = this.ctx.createGain();
      pg.gain.value = level;
      this.osc('sine', f * ratio, t, t + decay + 0.1).connect(pg).connect(g);
    }
    this.send(g, bus, 0.6);
  }

  cymbal(t, v, decay) {
    const g = this.env(t, 0.003, v, decay);
    this.noise(t, t + decay + 0.1).connect(this.filter('highpass', 5200)).connect(g);
    this.send(g, this.fx, 0.4);
  }

  boom(t, v) {
    const o = this.osc('sine', 96, t, t + 1);
    o.frequency.exponentialRampToValueAtTime(36, t + 0.45);
    o.connect(this.env(t, 0.004, v, 0.85)).connect(this.fx.dry);
    const g = this.env(t, 0.002, v * 0.5, 0.12);
    this.noise(t, t + 0.2).connect(this.filter('lowpass', 220)).connect(g).connect(this.fx.dry);
  }

  /** A chord of detuned saws, bright at the hit and closing as it fades. */
  stab(t, midis, v, cutoff, decay) {
    const lp = this.filter('lowpass', cutoff, 0.8);
    lp.frequency.setValueAtTime(cutoff, t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(300, cutoff * 0.3), t + decay);
    const g = this.env(t, 0.012, v / Math.sqrt(midis.length), decay);
    for (const m of midis) {
      this.osc('sawtooth', hz(m), t, t + decay + 0.1, -8).connect(lp);
      this.osc('sawtooth', hz(m), t, t + decay + 0.1, 8).connect(lp);
    }
    lp.connect(g);
    this.send(g, this.fx, 0.45);
  }

  /** Noise sweeping up (or down) to its loudest at `t1`. */
  riser(t0, t1, v, up, rel) {
    const bp = this.filter('bandpass', 400, 1.3);
    const hi = 1500 + 5000 * rel;
    bp.frequency.setValueAtTime(up ? 300 : hi, t0);
    bp.frequency.exponentialRampToValueAtTime(up ? hi : 300, t1);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t1);
    g.gain.linearRampToValueAtTime(0, t1 + 0.09);
    this.noise(t0, t1 + 0.15).connect(bp).connect(g);
    this.send(g, this.fx, 0.3);
  }

  /** Saws gliding from one note to another, swelling until `t1`. */
  swell(t0, t1, from, to, v) {
    const lp = this.filter('lowpass', 700, 0.8);
    lp.frequency.setValueAtTime(700, t0);
    lp.frequency.exponentialRampToValueAtTime(2600, t1);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t1);
    g.gain.linearRampToValueAtTime(0, t1 + 0.12);
    for (const detune of [-9, 9]) {
      const o = this.osc('sawtooth', hz(from), t0, t1 + 0.2, detune);
      o.frequency.exponentialRampToValueAtTime(hz(to), t1);
      o.connect(lp);
    }
    lp.connect(g);
    this.send(g, this.fx, 0.35);
  }

  /** Drum roll from `t0`, growing to `v` at `t1`; a big one has timpani under it. */
  roll(t0, t1, v, rel) {
    const gap = 0.09 - 0.035 * rel;
    for (let t = t0; t < t1 - 0.02; t += gap) {
      const p = (t - t0) / (t1 - t0);
      this.snare(t, v * (0.12 + 0.88 * p ** 1.7), this.fx);
    }
    if (rel < 0.7) return;
    for (let t = t0; t < t1 - 0.05; t += gap * 2) {
      const p = (t - t0) / (t1 - t0);
      const o = this.osc('sine', hz(this.tonic - 5) * 1.06, t, t + 0.5);
      o.frequency.exponentialRampToValueAtTime(hz(this.tonic - 5), t + 0.06);
      o.connect(this.env(t, 0.004, 0.3 * rel * (0.2 + 0.8 * p ** 1.5), 0.4)).connect(this.fx.dry);
    }
  }

  /** Filtered noise and a low tone sweeping up, then falling away: the board in motion. */
  whoosh(t0, t1, v) {
    const peak = t0 + (t1 - t0) * 0.55;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, peak);
    g.gain.exponentialRampToValueAtTime(0.0001, t1);
    const bp = this.filter('bandpass', 250, 1.4);
    bp.frequency.setValueAtTime(250, t0);
    bp.frequency.exponentialRampToValueAtTime(3200, peak);
    bp.frequency.exponentialRampToValueAtTime(500, t1);
    this.noise(t0, t1 + 0.05).connect(bp).connect(g);
    this.send(g, this.fx, 0.25);
  }

  // ---- sequencer ----

  start() {
    if (this.started) return;
    this.started = true;
    this.nextTime = this.now() + 0.06;
    // Tremolo strings: always running, silent until the intensity or the tension calls for them.
    const c = this.ctx;
    const t = this.nextTime;
    this.strGain = c.createGain();
    this.strGain.gain.value = 0;
    const trem = c.createGain();
    trem.gain.value = 0.6;
    this.strLfo = c.createOscillator();
    this.strLfo.frequency.value = 8;
    const depth = c.createGain();
    depth.gain.value = 0.4;
    this.strLfo.connect(depth).connect(trem.gain);
    this.strLfo.start(t);
    const lp = this.filter('lowpass', 2800, 0.7);
    this.strOscs = [[1, -7], [1, 7], [2, 4]].map(([octave, detune]) => {
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.detune.value = detune;
      o.frequency.value = hz(this.tonic + 31) * octave;
      const og = c.createGain();
      og.gain.value = octave === 1 ? 1 : 0.4;
      o.connect(og).connect(lp);
      o.start(t);
      return { o, octave };
    });
    lp.connect(trem).connect(this.strGain);
    this.send(this.strGain, this.bg, 0.5);
  }

  stepDur() {
    const I = this.mode === 'finale' ? 0.62 : this.I;
    return 15 / (70 + 46 * I);
  }

  /** Schedules the steps that fall within the next AHEAD seconds. */
  tick() {
    if (!this.started) return;
    const now = this.now();
    if (this.nextTime < now - 0.1) this.nextTime = now + 0.03; // fell behind (a throttled tab): skip, don't catch up
    while (this.nextTime < now + AHEAD) {
      const dur = this.stepDur();
      const r = this.resync;
      if (r && r.time - this.nextTime < dur * 0.6) {
        // An event lands here: restart on its downbeat rather than play a step just before it.
        this.nextTime = Math.max(r.time, this.nextTime - dur * 0.5);
        if (r.step != null) this.step = r.step;
        this.mode = r.mode;
        this.resync = null;
        this.landed = true;
      }
      const t = this.nextTime;
      this.I += clamp(this.target - this.I, -RATE * dur, RATE * dur);
      this.playStep(t, dur);
      this.step = (this.step + 1) % CYCLE;
      this.nextTime = t + dur;
    }
  }

  tensionAt(t) {
    const p = this.tension;
    if (!p.length) return 0;
    if (t <= p[0].t) return p[0].v;
    for (let i = 1; i < p.length; i++) {
      if (t < p[i].t) return p[i - 1].v + (p[i].v - p[i - 1].v) * ((t - p[i - 1].t) / (p[i].t - p[i - 1].t));
    }
    return p[p.length - 1].v;
  }

  /** Tension moves to `v` between `t0` and `t1`, replacing whatever was planned from `t0`. */
  rampTension(v, t0, t1) {
    const from = this.tensionAt(t0);
    const now = this.now();
    while (this.tension.length > 1 && this.tension[1].t <= now) this.tension.shift(); // what is over
    this.tension = this.tension.filter((p) => p.t < t0);
    this.tension.push({ t: t0, v: from }, { t: Math.max(t1, t0 + 0.01), v });
  }

  updateKey() { this.key = Math.round(clamp(this.target) * 4); }

  chordAt(step) {
    if (this.mode === 'hold') return HOLD;
    if (this.mode === 'finale') return MAJOR[step >> 5];
    return step >= CYCLE - 16 ? DOMINANT : MINOR[step >> 5];
  }

  playStep(t, dur) {
    const hold = this.mode === 'hold';
    const finale = this.mode === 'finale';
    const s = this.step % 16;
    const bar = this.step >> 4;
    // The key rises at the top of a cycle, or with a hold; a landing stays in the key it was played in.
    if (this.mode === 'groove' && this.step === 0 && !this.landed) this.updateKey();
    this.landed = false;
    const T = this.tensionAt(t);
    // How far a hold has settled in, 0–1: it eases in over four seconds and out again as slowly, so
    // what a hold added is still there after it lands, and carries into the next one.
    this.settle = clamp(this.settle + (hold ? dur : -dur) / 4);
    const settle = this.settle;
    // Energy: what the layers go by. A hold keeps the groove going over its chord, thinned a little
    // as it settles, and the tension builds on that.
    const E = clamp((finale ? 0.62 : this.I * (1 - 0.3 * settle)) + 0.5 * T);
    const chord = this.chordAt(this.step);
    const tonic = this.tonic;

    // Quiet at the start and in a hold, full only at the height of the suspense.
    const level = 0.3 + 0.6 * E;
    this.bg.dry.gain.setTargetAtTime(level, t, 0.4);
    this.bg.wet.gain.setTargetAtTime(level, t, 0.4);
    this.padTo(chord, t, hold);
    this.padFilter.frequency.setTargetAtTime(380 + 3000 * E ** 1.4, t, 0.3);
    const strings = 0.5 * clamp((E - 0.6) / 0.4) + 0.25 * settle + T;
    this.strGain.gain.setTargetAtTime(0.055 * Math.min(1.25, strings), t, 0.35);
    this.strLfo.frequency.setTargetAtTime(7 + 7 * T, t, 0.3);

    const bassNote = tonic + chord.bass;
    // A ticking clock fades in over the groove with a hold, and out after it.
    const every = T > 0.8 ? 1 : T > 0.5 ? 2 : 4;
    if (settle > 0.05 && s % every === 0) this.clockTick(t, (s % 4 === 0 ? 1 : 0.55) * settle, (s / every) % 2 === 1);
    if (hold) {
      // A quiet groove gains a heartbeat and a pulse.
      if (E < 0.5) {
        const v = settle * (E < 0.2 ? 1 : 0.6); // above 0.2 the groove has the first of these already
        if ((s === 8 || s === 11) && v > 0.05) this.kick(t, (s === 8 ? 0.6 : 0.4) * v);
        if (E < 0.2 && (s === 0 || s === 3) && v > 0.05) this.kick(t, (s === 0 ? 0.6 : 0.4) * v);
      }
      if (E < 0.12 && s % 4 === 0) this.bass(t, bassNote, 0.7 * settle + 0.05, 0.15, dur * 3);
    }

    // Bass: a held note at first, then quarters, eighths and a gallop.
    if (E < 0.12) {
      if (!hold && this.step % 32 === 0) this.bass(t, bassNote, 0.4, 0.05, dur * 30);
    } else if (E < 0.4) {
      if (s % 4 === 0) this.bass(t, bassNote, 0.8, E, dur * 3.5);
    } else if (E < 0.75) {
      if (s % 2 === 0) this.bass(t, bassNote, s % 4 === 0 ? 1 : 0.7, E, dur * 1.8);
    } else if (s % 4 !== 1) {
      this.bass(t, bassNote + (s % 4 === 2 ? 12 : 0), s % 4 === 0 ? 1 : 0.72, E, dur * 1.1);
    }

    // Kick: a heartbeat that fills in to four on the floor.
    if (E >= 0.8) {
      if (s % 4 === 0) this.kick(t, 1);
      else if (s === 7 || s === 15) this.kick(t, 0.5);
    } else if (E >= 0.5) {
      if (s === 0 || s === 8) this.kick(t, 0.9);
      else if (s === 3 || s === 11) this.kick(t, 0.6);
    } else if (E >= 0.2) {
      if (s === 0) this.kick(t, 0.8);
      else if (s === 3) this.kick(t, 0.5);
    }

    if (E >= 0.7) this.hat(t, s % 4 === 2 ? 1 : s % 2 ? 0.45 : 0.7, s % 4 === 2);
    else if (E >= 0.33 && s % 2 === 0) this.hat(t, s % 4 === 2 ? 0.9 : 0.55, false);

    if (E >= 0.6 && (s === 4 || s === 12)) this.snare(t, 0.6 + 0.4 * E);

    // Arpeggio over the chord: a 3+3+2 figure, then eighths, then running sixteenths.
    if (E >= 0.42) {
      const plays = E >= 0.85 ? true : E >= 0.62 ? s % 2 === 0 || s === 3 || s === 11 : [0, 3, 6, 8, 11, 14].includes(s);
      if (plays) {
        const ladder = chord.tones.flatMap((o) => [tonic + 24 + o, tonic + 36 + o]).sort((a, b) => a - b);
        const note = ladder[(ARP[s % 8] + (bar % 2)) % ladder.length];
        this.pluck(t, note, 0.06 * (s % 4 === 0 ? 1.2 : 0.85), { bright: 0.15 + 0.5 * E, decay: 0.22, dest: this.arpBus });
      }
    }

    // Bell melody: a random walk over the pentatonic scale, sparser once the groove is busy.
    if ([0, 6, 10, 14].includes(s) && this.rand() < (E < 0.35 ? 0.42 : 0.28)) {
      const jump = [-2, -1, -1, 1, 1, 2][Math.floor(this.rand() * 6)];
      this.walk = clamp(this.walk + jump, 0, 10);
      const scale = finale ? SCALES.pentaMajor : SCALES.pentaMinor;
      this.bell(t, degreeMidi(scale, tonic + 24, this.walk), 0.075, 1.8, this.bg);
    }
  }

  /** Crossfades the pad to a chord (no change when it already plays). */
  padTo(chord, t, quick) {
    const id = `${this.key}:${chord.id}`;
    if (this.pad.id === id) return;
    for (const v of this.pad.voices) {
      v.g.gain.setTargetAtTime(0, t, 0.35);
      for (const o of v.oscs) o.stop(t + 3);
    }
    const tonic = this.tonic;
    const notes = chord.tones.map((o) => tonic + 24 + (o >= 7 ? o - 12 : o));
    notes.push(tonic + 12 + chord.bass);
    this.pad = {
      id,
      voices: notes.map((m) => {
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.setTargetAtTime(0.04, t, quick ? 0.12 : 0.3);
        const oscs = [-7, 7].map((detune) => {
          const o = this.ctx.createOscillator();
          o.type = 'sawtooth';
          o.frequency.value = hz(m);
          o.detune.value = detune;
          o.connect(g);
          o.start(t);
          return o;
        });
        g.connect(this.padFilter);
        return { g, oscs };
      }),
    };
    // The strings double the chord's root above the pad: in a hold, the dominant left hanging.
    const top = hz(notes[0] + 12);
    for (const { o, octave } of this.strOscs) o.frequency.setTargetAtTime(top * octave, t, 0.12);
  }

  // ---- what the board does ----

  /**
   * Where the resolver stands. intensity – suspense(); finale – the medals are shown;
   * hold – a reveal or a best score is selected and waits for the press that shows it.
   */
  scene({ intensity = 0, finale = false, hold = false } = {}) {
    this.target = clamp(intensity);
    if (!this.started) { this.I = this.target; this.updateKey(); }
    if (finale) {
      if (this.mode !== 'finale') { this.mode = 'finale'; this.step = 0; this.resync = null; this.tension = []; }
      return;
    }
    if (this.mode === 'finale') { this.mode = 'groove'; this.step = 0; this.resync = null; }
    // An event that is playing owns the mode until it lands.
    if (this.resync) return;
    if (hold && this.mode === 'groove') this.hold(0.3);
    else if (!hold && this.mode === 'hold') this.release();
  }

  /** Stops the groove on the suspended dominant, in the key the intensity has reached. */
  hold(tension) {
    if (this.mode === 'finale') return;
    this.updateKey();
    this.mode = 'hold';
    this.resync = null; // the groove keeps its place in the bar: nothing restarts with the press
    const t = this.now();
    // Never down: what is left of the last landing's tension stays, and this builds on it.
    this.rampTension(Math.max(tension, this.tensionAt(t)), t, t + 2);
  }

  /** Back to the groove without a landing (a selection undone). */
  release() {
    if (this.mode !== 'hold') return;
    this.mode = 'groove';
    const t = this.now();
    this.rampTension(0, t, t + 3);
  }

  /** The sequencer restarts on `step` at `time`, where an event lands (null: it keeps its place). */
  land(time, step = 0, mode = 'groove') {
    this.resync = { time, step, mode };
  }

  /**
   * A flagged submission revealed. delta – change of the score; rows – places the participant
   * moves (0: stays), up – towards the top; n – rows on the board; leadMs – from now until the row
   * starts moving, moveMs – how long it moves, timesMs – when it passes each row, from the start
   * of the move; top – it lands in first place.
   */
  reveal({ delta = 0, rows = 0, up = true, n = 0, leadMs = 0, moveMs = 0, timesMs = [], top = false } = {}) {
    if (this.mode === 'finale') return;
    if (this.mode !== 'hold') this.hold(0.3);
    const t0 = this.now() + 0.02;
    const tonic = this.tonic;
    const gain = Math.min(1, Math.sqrt(Math.abs(delta) / 100));

    // The score itself: two bright notes up when it improved, a dull knock when it did not.
    if (delta > 0) {
      this.pluck(t0, tonic + 31, 0.09 + 0.12 * gain, { bright: 0.4 + 0.5 * gain, decay: 0.35 });
      this.pluck(t0 + 0.09, tonic + 38, 0.09 + 0.12 * gain, { bright: 0.4 + 0.5 * gain, decay: 0.5 });
    } else {
      this.pluck(t0, tonic + 19, 0.12, { bright: 0.05, decay: 0.2 });
    }

    if (!rows) {
      // Nobody overtaken: the groove takes over again where it is in the bar, and the tension
      // drains away slowly.
      const tL = t0 + 0.4;
      if (delta > 0) this.bell(tL, tonic + 36, 0.08 + 0.1 * gain, 1.3);
      else this.boom(tL, 0.14);
      this.rampTension(0, t0, tL + 4);
      this.land(tL, null);
      return;
    }

    const rel = jumpTension(rows, n);
    const tM = t0 + leadMs / 1000;
    const tL = tM + moveMs / 1000;
    this.build({ t0, tM, tL, rel, up, timesMs });
    this.hit(tL, rel, up, top);
    this.rampTension(0.3 + 0.7 * rel, t0, tL);
    this.rampTension(0, tL, tL + 4);
    this.land(tL);
  }

  /** The run-up to a landing at `tL`: riser, swell, roll, and a note per row passed from `tM`. */
  build({ t0, tM, tL, rel, up, timesMs }) {
    const tonic = this.tonic;
    if (rel > 0.12) {
      this.riser(t0, tL, 0.04 + 0.2 * rel ** 1.5, up, rel);
      // From the dominant to the tonic it resolves to: a fourth up, or a fifth down.
      this.swell(t0, tL, tonic + 19, tonic + (up ? 24 : 12), 0.025 + 0.085 * rel);
    }
    if (rel >= 0.3) this.roll(tM, tL, 0.9 * rel, rel);

    // One note per row passed, walking the scale so that the last is a step from the tonic the
    // landing plays: the further the jump, the longer the run and the higher it ends.
    const count = timesMs.length;
    const span = Math.min(count, Math.round(5 + 16 * rel));
    const peak = this.peak(rel, up);
    let last = -1;
    timesMs.forEach((ms, i) => {
      const t = tM + ms / 1000;
      if (i < count - 1 && t - last < 0.04) return; // a fast stretch: not every row sounds
      last = t;
      const away = Math.round(span * (1 - (i + 1) / count)) + 1;
      const midi = up ? degreeMidi(SCALES.melodic, peak, -away) : degreeMidi(SCALES.minor, peak, away);
      const p = (i + 1) / count;
      this.pluck(t, midi, (0.07 + 0.09 * p) * (0.7 + 0.5 * rel), { bright: 0.3 + 0.5 * p, decay: 0.16 + 0.25 * p, click: true });
    });
  }

  /** The tonic a move ends on: higher the bigger the jump, low for a fall. */
  peak(rel, up) { return this.tonic + (up ? (rel > 0.5 ? 48 : 36) : 24); }

  /** A landing: bell, chord, boom, and from a real jump a cymbal; first place adds a flourish. */
  hit(t, rel, up, top) {
    const tonic = this.tonic;
    this.bell(t, this.peak(rel, up), 0.13 + 0.15 * rel, 1.4 + 1.2 * rel);
    if (up) {
      this.stab(t, [12, 19, 24, 26, 31].map((o) => tonic + o), 0.07 + 0.3 * rel, 1200 + 3400 * rel, 0.9 + 1.5 * rel);
      if (rel > 0.25) this.cymbal(t, 0.24 * rel ** 1.5, 0.8 + 2.2 * rel);
    } else {
      this.stab(t, [12, 15, 19, 20].map((o) => tonic + o), 0.07 + 0.22 * rel, 900, 1.3);
    }
    this.boom(t, 0.12 + 0.5 * rel);
    if (top) {
      [7, 12, 19, 24].forEach((o, i) => this.bell(t + 0.11 * (i + 1), tonic + 36 + o, 0.11, 1.8));
      this.cymbal(t + 0.44, 0.1, 2.5);
    }
  }

  /**
   * A row of a whole-board stage shows its new score. frac – how far up the board the row is
   * (0 bottom, 1 top), which is also how high the note is; delta – change of its score.
   */
  pop(frac, delta) {
    if (this.mode === 'finale') return;
    const t = this.now() + 0.01;
    const gain = delta == null ? 0 : Math.min(1, Math.sqrt(Math.abs(delta) / 100));
    const midi = degreeMidi(SCALES.pentaMinor, this.tonic + 24, Math.round(clamp(frac) * 12));
    const down = delta < 0;
    this.pluck(t, down ? midi - 12 : midi, 0.035 + 0.09 * gain, { bright: down ? 0.08 : 0.25 + 0.5 * gain, decay: 0.45, reverb: 0.5 });
  }

  /** The board flying over the standings: a harp run down (or up) over `ms`. */
  sweep(ms, down = true) {
    if (this.mode === 'finale') return;
    const t0 = this.now() + 0.01;
    const d = ms / 1000;
    const notes = 10;
    for (let i = 0; i < notes; i++) {
      const p = i / (notes - 1);
      const eased = p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) ** 2;
      const degree = Math.round((down ? 1 - p : p) * 12);
      this.pluck(t0 + d * eased, degreeMidi(SCALES.pentaMinor, this.tonic + 24, degree), 0.05, { bright: 0.35, decay: 0.4, reverb: 0.5 });
    }
    this.whoosh(t0, t0 + d, 0.07);
  }

  /**
   * The rows of a whole-board stage sorting. moves – [from, to] positions of the rows that change
   * place; n – rows on the board; leadMs – how long they hang lifted before moving; ms and ease –
   * duration and cubic-bezier of the move.
   * The groove stops on the dominant, and the rows that move the furthest (twelve at most) each
   * get a voice at the pitch of their position, top of the board highest: a cluster while they
   * hang, gliding up or down with the rows, and arriving on the notes of the tonic chord.
   */
  sort({ moves = [], n = 0, leadMs = 0, ms = 1000, ease = [0.45, 0, 0.25, 1] } = {}) {
    if (this.mode === 'finale' || !moves.length) return;
    this.hold(0.35);
    const c = this.ctx;
    const t0 = this.now() + 0.02;
    const tM = t0 + leadMs / 1000;
    const d = ms / 1000;
    const tL = tM + d;
    const tonic = this.tonic;
    const pitch = (i) => tonic + 48 - 36 * (n > 1 ? i / (n - 1) : 0);
    const voices = [...moves].sort((a, b) => Math.abs(b[1] - b[0]) - Math.abs(a[1] - a[0])).slice(0, 12);
    const curve = easeCurve(ease, 48);
    const level = 0.2 / Math.sqrt(voices.length);
    voices.forEach(([from, to], k) => {
      const f0 = hz(nearestMidi(pitch(from), SCALES.minor, tonic));
      const f1 = hz(nearestMidi(pitch(to), SCALES.triad, tonic));
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f0;
      o.frequency.setValueCurveAtTime(curve.map((y) => f0 * (f1 / f0) ** y), tM, d);
      const lp = this.filter('lowpass', 1700, 0.7);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(level * 0.55, t0 + Math.max(0.12, leadMs / 1000));
      g.gain.linearRampToValueAtTime(level * 1.3, tL);
      g.gain.setTargetAtTime(0, tL + 0.3, 0.45);
      o.connect(lp).connect(g);
      o.start(t0);
      o.stop(tL + 3);
      // Spread across the stereo field, so the voices can be told apart.
      if (c.createStereoPanner && voices.length > 1) {
        const pan = c.createStereoPanner();
        pan.pan.value = -0.7 + 1.4 * (((k * 5) % voices.length) / (voices.length - 1));
        g.connect(pan);
        this.send(pan, this.fx, 0.4);
      } else this.send(g, this.fx, 0.4);
    });
    this.whoosh(tM, tL, 0.28);
    const rel = Math.min(0.75, 0.3 + 0.5 * (moves.length / Math.max(1, n)));
    this.hit(tL, rel, true, false);
    this.rampTension(0.35 + 0.5 * rel, t0, tL);
    this.rampTension(0, tL, tL + 4);
    this.land(tL);
  }

  /**
   * The light scanning a task's column for its best score: a note per row it passes (timesMs),
   * and the landing `ms` from now.
   */
  best({ timesMs = [], ms = 0 } = {}) {
    if (this.mode === 'finale') return;
    if (this.mode !== 'hold') this.hold(0.3);
    const t0 = this.now() + 0.02;
    const tL = t0 + ms / 1000;
    const rel = 0.7;
    if (ms > 0) {
      this.build({ t0, tM: t0, tL, rel, up: true, timesMs });
      this.rampTension(1, t0, tL);
    }
    this.hit(tL, rel, true, true);
    this.rampTension(0, tL, tL + 4);
    this.land(tL);
  }

  /** The medals: everything resolves to the major key, where the score stays. */
  fanfare() {
    const t = this.now() + 0.03;
    const tonic = this.tonic;
    this.mode = 'finale';
    this.tension = [];
    this.land(t, 0, 'finale');
    this.stab(t, [12, 19, 24, 28, 31, 36].map((o) => tonic + o), 0.42, 5200, 3.2);
    this.cymbal(t, 0.3, 3.5);
    this.boom(t, 0.6);
    [0, 4, 7, 12, 16, 19, 24].forEach((o, i) => this.bell(t + 0.1 * i, tonic + 36 + o, 0.12, 2.2));
  }

  /** Cuts off what the board was playing (a restart in the middle of a step). */
  cancel() {
    const old = this.fx;
    const t = this.ctx.currentTime;
    old.dry.gain.setTargetAtTime(0, t, 0.02);
    old.wet.gain.setTargetAtTime(0, t, 0.02);
    this.fx = this.fxBus();
    this.resync = null;
    this.tension = [];
    if (this.mode === 'hold') { this.mode = 'groove'; this.step = 0; }
  }
}

// ---- the page's one engine ----

let ctx = null;
let engine = null;
let lastScene = null;
let soundMode = 'all';
let enabled = false; // the admin page's Sound setting: nothing plays, whatever the mode, while it is off
try {
  const saved = localStorage.getItem(MODE_KEY);
  if (SOUND_MODES.includes(saved)) soundMode = saved;
  else if (localStorage.getItem(LEGACY_MUTE_KEY) === '1') soundMode = 'off';
} catch { /* ignore */ }

// The headless video render (scripts/record-video.js) sets window.__musicLog to an array: the
// calls below are then logged with the page's time instead of played, and the render plays them
// afterwards on an OfflineAudioContext, in step with the video.
const logging = () => Array.isArray(globalThis.__musicLog);
function logged(name, ...args) {
  if (!logging()) return false;
  if (enabled && soundMode !== 'off') globalThis.__musicLog.push({ t: performance.now(), name, args: JSON.parse(JSON.stringify(args)) });
  return true;
}

function ensure() {
  if (!enabled || soundMode === 'off' || logging()) return null;
  if (!ctx) {
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctx) return null;
    ctx = new Ctx();
    engine = new Engine(ctx);
    engine.setMusicLevel(soundMode === 'fx' ? 0 : 1);
    if (lastScene) engine.scene(lastScene);
    engine.start();
    setInterval(() => engine.tick(), 25);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return engine;
}

/** The engine, once a key press or click has started it and unless the sound is off. */
const live = () => (engine && enabled && soundMode !== 'off' ? engine : null);

export function unlock() { if (!logged('unlock')) ensure(); }

let recordDest = null;
/** The music as a MediaStream, to record it with the screen; null while the sound is off. */
export function audioStream() {
  if (!ensure()) return null;
  if (!recordDest) {
    recordDest = ctx.createMediaStreamDestination();
    engine.out.connect(recordDest);
  }
  return recordDest.stream;
}

export function getSoundMode() { return soundMode; }

export function isEnabled() { return enabled; }

/**
 * Turns all sound on or off (the admin page's Sound setting). Turned on, it starts with the next
 * key press or click, from where the resolver stands then.
 */
export function setEnabled(on) {
  on = Boolean(on);
  if (on === enabled) return;
  enabled = on;
  if (!on) {
    if (ctx) ctx.suspend().catch(() => {});
  } else if (engine && soundMode !== 'off') {
    // Nothing was scheduled while it was off.
    engine.cancel();
    if (lastScene) engine.scene(lastScene);
  }
}

/** Music and effects → effects only → off. Returns the new mode. */
export function cycleSoundMode() {
  if (!enabled) return soundMode;
  const was = soundMode;
  soundMode = SOUND_MODES[(SOUND_MODES.indexOf(soundMode) + 1) % SOUND_MODES.length];
  try { localStorage.setItem(MODE_KEY, soundMode); } catch { /* ignore */ }
  if (soundMode === 'off') {
    if (ctx) ctx.suspend().catch(() => {});
  } else if (ensure()) {
    engine.setMusicLevel(soundMode === 'fx' ? 0 : 1);
    if (was === 'off') {
      // Nothing was scheduled while it was off: pick up from where the resolver stands now.
      engine.cancel();
      if (lastScene) engine.scene(lastScene);
    }
  }
  return soundMode;
}

export function scene(s) {
  lastScene = s;
  if (!logged('scene', s)) live()?.scene(s);
}

export function reveal(o) { if (!logged('reveal', o)) live()?.reveal(o); }
export function pop(frac, delta) { if (!logged('pop', frac, delta)) live()?.pop(frac, delta); }
export function sweep(ms, down) { if (!logged('sweep', ms, down)) live()?.sweep(ms, down); }
export function sort(o) { if (!logged('sort', o)) live()?.sort(o); }
export function best(o) { if (!logged('best', o)) live()?.best(o); }
export function fanfare() { if (!logged('fanfare')) live()?.fanfare(); }
export function cancel() { if (!logged('cancel')) live()?.cancel(); }
