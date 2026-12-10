// Sound effects of the resolver, synthesized with the Web Audio API (no audio files):
//  - zoom():  a whoosh while the rows of a batched stage sort;
//  - ticks(): slot-machine clicks as a row overtakes the others, slowing down with it;
//  - ding():  a bell once it reaches its place.
// Browsers only start audio after a key press or click, so the keyboard and click handlers call
// unlock(). M mutes and unmutes (remembered in localStorage).

const MUTE_KEY = 'icaic-resolver:muted';
let ctx = null;
let muted = false;
try { muted = localStorage.getItem(MUTE_KEY) === '1'; } catch { /* ignore */ }

function audio() {
  if (muted) return null;
  if (!ctx) {
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctx) return null;
    ctx = new Ctx();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

export function unlock() { audio(); }

export function isMuted() { return muted; }

export function toggleMuted() {
  muted = !muted;
  try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch { /* ignore */ }
  if (muted && ctx) ctx.suspend().catch(() => {});
  else audio();
  return muted;
}

let noiseBuf = null;
function noise(c) {
  if (!noiseBuf || noiseBuf.sampleRate !== c.sampleRate) {
    noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  return src;
}

/** A whoosh of `ms` milliseconds: filtered noise and a low tone sweeping up, then falling away. */
export function zoom(ms) {
  const c = audio();
  if (!c) return;
  const t0 = c.currentTime + 0.01;
  const d = Math.max(0.5, ms / 1000);
  const peak = t0 + d * 0.55;
  const end = t0 + d;

  const out = c.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(0.5, peak);
  out.gain.exponentialRampToValueAtTime(0.0001, end);
  out.connect(c.destination);

  const src = noise(c);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 1.4;
  bp.frequency.setValueAtTime(250, t0);
  bp.frequency.exponentialRampToValueAtTime(3200, peak);
  bp.frequency.exponentialRampToValueAtTime(500, end);
  src.connect(bp).connect(out);
  src.start(t0);
  src.stop(end + 0.05);

  const osc = c.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(70, t0);
  osc.frequency.exponentialRampToValueAtTime(520, peak);
  osc.frequency.exponentialRampToValueAtTime(140, end);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 1400;
  const og = c.createGain();
  og.gain.value = 0.12;
  osc.connect(lp).connect(og).connect(out);
  osc.start(t0);
  osc.stop(end + 0.05);
}

/** One slot-machine click at `at` (AudioContext time). */
function tick(c, at, pitch) {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(0.22, at + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.06);
  g.connect(c.destination);
  const osc = c.createOscillator();
  osc.type = 'square';
  osc.frequency.setValueAtTime(pitch, at);
  osc.frequency.exponentialRampToValueAtTime(pitch * 0.6, at + 0.05);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 3000;
  osc.connect(lp).connect(g);
  osc.start(at);
  osc.stop(at + 0.07);
}

/** Clicks at each of `timesMs` (from now): one per row overtaken. */
export function ticks(timesMs) {
  const c = audio();
  if (!c) return;
  const t0 = c.currentTime + 0.01;
  timesMs.forEach((ms, i) => tick(c, t0 + ms / 1000, i % 2 ? 1250 : 1050));
}

/** A bell, `delayMs` from now. */
export function ding(delayMs = 0) {
  const c = audio();
  if (!c) return;
  const at = c.currentTime + 0.01 + delayMs / 1000;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(0.4, at + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 1.6);
  g.connect(c.destination);
  for (const [f, v] of [[1318.5, 1], [2637, 0.35], [3951, 0.15]]) {
    const osc = c.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = f;
    const og = c.createGain();
    og.gain.value = v;
    osc.connect(og).connect(g);
    osc.start(at);
    osc.stop(at + 1.7);
  }
}
