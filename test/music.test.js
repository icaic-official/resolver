import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, suspense, jumpTension, degreeMidi, nearestMidi, easeCurve, hz } from '../public/js/music.js';

/**
 * Stand-in for an AudioContext: nodes and parameters accept anything, and the context records
 * when sources start and which automation calls are made.
 */
function fakeContext() {
  const ctx = { sampleRate: 8000, currentTime: 0, destination: {}, starts: [], calls: [], created: 0 };
  const param = () => new Proxy({ value: 0 }, {
    get: (t, k) => (k in t ? t[k] : (...args) => { ctx.calls.push([k, ...args]); }),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  const node = () => {
    ctx.created++;
    const own = { context: ctx };
    return new Proxy(own, {
      get(t, k) {
        if (k in t) return t[k];
        if (k === 'connect') return (dest) => dest;
        if (k === 'start') return (at) => { ctx.starts.push(at); };
        if (k === 'stop' || k === 'disconnect') return () => {};
        return (t[k] = param());
      },
      set: (t, k, v) => { t[k] = v; return true; },
    });
  };
  for (const k of ['Gain', 'Oscillator', 'BiquadFilter', 'DynamicsCompressor', 'Convolver', 'BufferSource', 'Delay', 'WaveShaper', 'StereoPanner']) {
    ctx[`create${k}`] = node;
  }
  ctx.createBuffer = (channels, length, sampleRate) => ({ sampleRate, getChannelData: () => new Float32Array(length) });
  return ctx;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** An engine on a fake context with a clock the test moves: run(seconds) plays that long. */
function rig(scene = {}) {
  const ctx = fakeContext();
  const state = { now: 0 };
  const engine = new Engine(ctx, { clock: () => state.now, random: rng(1) });
  engine.scene(scene);
  engine.start();
  const run = (seconds) => {
    const end = state.now + seconds;
    for (; state.now < end; state.now += 0.025) engine.tick();
  };
  return { ctx, engine, run, state };
}

const STEPS = [
  { type: 'val' }, { type: 'val' }, { type: 'val' }, { type: 'promote' },
  { type: 'reveal' }, { type: 'reveal' }, { type: 'reveal' }, { type: 'reveal' },
  { type: 'best' }, { type: 'best' }, { type: 'medals' },
];

test('suspense rises from silence through the stages to the last reveal', () => {
  assert.equal(suspense(STEPS, 0), 0);
  assert.equal(suspense([], 3), 0);
  const upToReveals = Array.from({ length: 9 }, (_, pos) => suspense(STEPS, pos));
  for (let i = 1; i < upToReveals.length; i++) assert.ok(upToReveals[i] > upToReveals[i - 1], `step ${i} raises the suspense`);
  assert.equal(suspense(STEPS, 8), 1); // the last reveal
  assert.ok(suspense(STEPS, 3) < 0.36); // validation stages stay low
  for (let pos = 0; pos <= STEPS.length + 2; pos++) {
    const v = suspense(STEPS, pos);
    assert.ok(v >= 0 && v <= 1);
  }
  assert.ok(suspense(STEPS, 9) > 0.8); // best scores stay near the top
});

test('jumpTension grows with the jump, fastest over the first places', () => {
  assert.equal(jumpTension(0, 50), 0);
  assert.equal(jumpTension(-2, 50), 0);
  let last = 0;
  for (let rows = 1; rows <= 30; rows++) {
    const v = jumpTension(rows, 60);
    assert.ok(v > last && v <= 1);
    last = v;
  }
  assert.equal(jumpTension(30, 60), 1);
  assert.equal(jumpTension(59, 60), 1);
  assert.ok(jumpTension(1, 60) - jumpTension(0, 60) > jumpTension(21, 60) - jumpTension(20, 60));
  // On a small board the whole board is a full jump.
  assert.equal(jumpTension(8, 10), 1);
  assert.ok(jumpTension(3, 10) < 1);
});

test('scale helpers', () => {
  const minor = [0, 2, 3, 5, 7, 8, 10];
  assert.equal(degreeMidi(minor, 62, 0), 62);
  assert.equal(degreeMidi(minor, 62, 2), 65);
  assert.equal(degreeMidi(minor, 62, 7), 74);
  assert.equal(degreeMidi(minor, 62, -1), 72 - 12);
  assert.equal(degreeMidi(minor, 62, -8), 62 - 24 + 10);
  assert.equal(nearestMidi(63.6, [0, 3, 7], 62), 65);
  assert.equal(nearestMidi(63.4, [0, 3, 7], 62), 62);
  assert.equal(nearestMidi(61, [0, 3, 7], 62), 62);
  assert.equal(nearestMidi(40.2, [0, 7], 62), 38);
  assert.ok(Math.abs(hz(69) - 440) < 1e-9);
  assert.ok(Math.abs(hz(57) - 220) < 1e-9);
});

test('easeCurve follows a cubic-bezier from 0 to 1', () => {
  const linear = easeCurve([0.25, 0.25, 0.75, 0.75], 11);
  linear.forEach((y, i) => assert.ok(Math.abs(y - i / 10) < 0.01));
  const slot = easeCurve([0.2, 0.75, 0.25, 1], 33);
  assert.equal(slot[0], 0);
  assert.equal(slot[32], 1);
  for (let i = 1; i < slot.length; i++) assert.ok(slot[i] >= slot[i - 1]);
  assert.ok(slot[8] > 0.6); // quick off the mark
});

test('the score gets busier as the intensity rises', () => {
  const density = [0, 0.3, 0.6, 1].map((intensity) => {
    const { ctx, run } = rig({ intensity });
    run(20);
    return ctx.starts.length;
  });
  for (let i = 1; i < density.length; i++) assert.ok(density[i] > density[i - 1] * 1.3, `denser at step ${i}: ${density}`);
});

test('the key and the tempo rise with the intensity', () => {
  const low = rig({ intensity: 0 }).engine;
  const high = rig({ intensity: 1 }).engine;
  assert.equal(low.tonic, 38);
  assert.equal(high.tonic, 42);
  assert.ok(high.stepDur() < low.stepDur());
});

test('a change of intensity is eased in', () => {
  const { engine, run } = rig({ intensity: 0.2 });
  run(2);
  engine.scene({ intensity: 0.9 });
  run(2);
  assert.ok(engine.I > 0.25 && engine.I < 0.5);
  run(20);
  assert.ok(Math.abs(engine.I - 0.9) < 1e-6);
});

test('a selection holds the groove; undoing it lets go', () => {
  const { engine, run } = rig({ intensity: 0.5 });
  run(3);
  engine.scene({ intensity: 0.5, hold: true });
  assert.equal(engine.mode, 'hold');
  run(3);
  assert.ok(engine.tensionAt(engine.now()) > 0.25);
  engine.scene({ intensity: 0.5, hold: false });
  assert.equal(engine.mode, 'groove');
  run(3);
  assert.equal(engine.tensionAt(engine.now()), 0);
});

/** Plays a selection and its reveal; returns what the reveal alone created. */
function playReveal(rows, extra = {}) {
  const r = rig({ intensity: 0.5 });
  r.run(2);
  r.engine.scene({ intensity: 0.5, hold: true });
  r.run(2);
  const before = { created: r.ctx.created, at: r.state.now };
  const moveMs = rows ? 800 + rows * 170 : 0;
  r.engine.reveal({
    delta: 20, rows, up: true, n: 48, leadMs: rows ? 1200 : 0, moveMs,
    timesMs: Array.from({ length: rows }, (_, i) => (moveMs * (i + 0.5)) / rows), ...extra,
  });
  const created = r.ctx.created - before.created;
  // The board redraws during the step: that must not let go of the hold.
  r.engine.scene({ intensity: 0.55, hold: false });
  return { ...r, created, landing: before.at + 0.02 + (rows ? 1.2 + moveMs / 1000 : 0.4) };
}

test('a reveal builds up with the jump and lands on the downbeat', () => {
  const small = playReveal(1);
  const medium = playReveal(6);
  const big = playReveal(25);
  assert.ok(medium.created > small.created * 1.5);
  assert.ok(big.created > medium.created * 1.5);

  // Tension climbs to the landing, higher for the bigger jump, then lets go.
  for (const r of [small, big]) {
    assert.equal(r.engine.mode, 'hold');
    assert.ok(Math.abs(r.engine.resync.time - r.landing) < 1e-6);
    const peak = r.engine.tensionAt(r.landing);
    assert.ok(peak > r.engine.tensionAt(r.landing - 1));
    assert.ok(r.engine.tensionAt(r.landing + 1) > 0); // and lets go slowly
    assert.equal(r.engine.tensionAt(r.landing + 5), 0);
  }
  assert.ok(big.engine.tensionAt(big.landing) > small.engine.tensionAt(small.landing) + 0.4);
  assert.ok(big.engine.tensionAt(big.landing) > 0.95);

  // The groove restarts where the row lands.
  big.run(big.landing - big.state.now + 0.5);
  assert.equal(big.engine.mode, 'groove');
  assert.equal(big.engine.resync, null);
  assert.ok(big.ctx.starts.some((t) => Math.abs(t - big.landing) < 1e-6));
  const sinceLanding = (big.state.now + 0.14 - big.landing) / big.engine.stepDur();
  assert.ok(Math.abs(big.engine.step - sinceLanding) < 2, `step ${big.engine.step} after ${sinceLanding} steps`);
});

test('a reveal that moves nobody lets the tension go', () => {
  const same = playReveal(0, { delta: 0 });
  assert.equal(same.engine.resync.step, null); // the groove keeps its place in the bar
  const step = same.engine.step;
  same.run(0.3);
  assert.ok(same.engine.step !== step && same.engine.step < step + 8);
  same.run(5);
  assert.equal(same.engine.mode, 'groove');
  assert.equal(same.engine.tensionAt(same.state.now), 0);
  assert.ok(same.created < playReveal(1).created);
});

test('sorting gives the rows that move the furthest a gliding voice each', () => {
  let tonic;
  const glides = (moves) => {
    const { ctx, engine, run } = rig({ intensity: 0.2 });
    run(1);
    engine.sort({ moves, n: 40, leadMs: 250, ms: 2000 });
    assert.equal(engine.mode, 'hold');
    const curves = ctx.calls.filter(([name]) => name === 'setValueCurveAtTime');
    run(4);
    assert.equal(engine.mode, 'groove');
    tonic = engine.tonic;
    return curves;
  };
  assert.equal(glides([[0, 5], [5, 0], [7, 8], [8, 7]]).length, 4);
  assert.equal(glides(Array.from({ length: 30 }, (_, i) => [i, 29 - i]).filter(([a, b]) => a !== b)).length, 12);

  // Up the board is up in pitch, and the glide ends on a note of the tonic chord.
  const [up, down] = glides([[30, 2], [2, 30]]).map(([, curve]) => curve);
  assert.ok(up[up.length - 1] > up[0]);
  assert.ok(down[down.length - 1] < down[0]);
  for (const curve of [up, down]) {
    const midi = 69 + 12 * Math.log2(curve[curve.length - 1] / 440);
    assert.ok(Math.abs(midi - Math.round(midi)) < 1e-3);
    assert.ok([0, 3, 7].includes((((Math.round(midi) - tonic) % 12) + 12) % 12));
  }

  // Nothing to sort, nothing to play.
  const still = rig({ intensity: 0.2 });
  still.engine.sort({ moves: [], n: 40, ms: 2000 });
  assert.equal(still.engine.mode, 'groove');
});

test('pops rise with the board, the scan lands, and the medals turn to the finale', () => {
  const { ctx, engine, run, state } = rig({ intensity: 0.3 });
  run(1);
  engine.sweep(600);
  for (let k = 0; k < 20; k++) { engine.pop(k / 19, k % 3 ? 15 : -5); run(0.1); }
  engine.pop(1, null);
  engine.scene({ intensity: 0.92, hold: true });
  engine.best({ timesMs: [0, 300, 700, 1200], ms: 1800 });
  run(3);
  assert.equal(engine.mode, 'groove');
  engine.scene({ intensity: 0.92, hold: true });
  engine.best({ timesMs: [], ms: 0 }); // the best scorer is the top row
  run(1);
  assert.equal(engine.mode, 'groove');

  engine.fanfare();
  engine.scene({ intensity: 0.92, finale: true });
  assert.equal(engine.mode, 'finale');
  run(5);
  assert.equal(engine.mode, 'finale');
  // Nothing interrupts the finale; undoing the medals returns to the groove.
  engine.reveal({ rows: 3, n: 20, moveMs: 1000, timesMs: [100, 400, 800] });
  engine.sort({ moves: [[0, 1], [1, 0]], n: 20 });
  assert.equal(engine.mode, 'finale');
  engine.scene({ intensity: 0.92, finale: false });
  assert.equal(engine.mode, 'groove');
  assert.ok(ctx.starts.every((t) => Number.isFinite(t) && t >= 0));
  assert.ok(state.now > 10);
});

test('cancel drops what the board was playing', () => {
  const { engine, run } = rig({ intensity: 0.5 });
  run(1);
  engine.scene({ intensity: 0.5, hold: true });
  engine.reveal({ delta: 30, rows: 10, n: 40, leadMs: 550, moveMs: 2500, timesMs: [100, 500] });
  const fx = engine.fx;
  engine.cancel();
  assert.notEqual(engine.fx, fx);
  assert.equal(engine.resync, null);
  assert.equal(engine.mode, 'groove');
  assert.equal(engine.tensionAt(engine.now() + 1), 0);
  run(2);
});

test('a selection eases into the hold instead of cutting the groove', () => {
  const { ctx, engine, run, state } = rig({ intensity: 0.8 });
  run(6);
  const count = (from, to) => ctx.starts.filter((t) => t >= from && t < to).length;
  const at = state.now;
  const step = engine.step;
  engine.scene({ intensity: 0.8, hold: true });
  assert.equal(engine.step, step); // the bar carries on
  run(5);
  const before = count(at - 1, at);
  assert.ok(count(at + 0.2, at + 1.2) > before * 0.75, 'the groove is still there a second into the hold');
  assert.ok(count(at + 3.5, at + 4.5) > before * 0.4, 'and only thinned once the hold has settled');
  assert.ok(engine.settle === 1);
});

test('what a hold added carries over a landing into the next hold', () => {
  const r = playReveal(3);
  r.run(r.landing - r.state.now + 0.5);
  assert.equal(r.engine.mode, 'groove');
  const settle = r.engine.settle;
  const tension = r.engine.tensionAt(r.state.now);
  assert.ok(settle > 0.6, `the clock and the strings are still fading: ${settle}`);
  assert.ok(tension > 0.3);
  // The next selection builds on what is left instead of starting over.
  r.engine.scene({ intensity: 0.55, hold: true });
  assert.ok(r.engine.tensionAt(r.state.now + 1) >= tension - 1e-9);
  r.run(0.5);
  assert.ok(r.engine.settle > settle);
});
