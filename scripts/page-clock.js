// The page's clock for scripts/record-video.js: a script run in the page before its own, which
// replaces every clock the page reads with one that moves only when `window.__clock.tick(ms)` is
// called, so that each frame of the video is the page exactly `ms` later, however long the
// screenshot takes.
//
//  - performance.now(), Date and Date.now() read the clock;
//  - setTimeout / setInterval run when the clock reaches them, in order, each at its own time;
//  - requestAnimationFrame callbacks run at 60 Hz, as on a 60 Hz display: at every 1/60 s of the
//    clock, whatever the video's frame rate, so the page runs the same at any --fps (a video
//    frame only samples it);
//  - CSS transitions, CSS animations and Web Animations (document.getAnimations()) are paused when
//    they appear and set to the clock's time before every timer, every animation frame and each
//    picture, so a transition started or changed by a timer starts from where things are at
//    that time; one that reaches its end is finished, so its finish and transitionend events
//    fire as in the browser. Nothing depends on how often pictures are taken.
//
// Math.random is seeded too, so every run of the page is the same.

/** The script's source: `startMs` is what Date.now() reads at the start. */
export function pageClockSource(startMs) {
  return `(${clock})(${JSON.stringify(startMs)});`;
}

function clock(startMs) {
  let now = 0; // ms since the page started
  let seq = 0;
  let inTimer = false;
  const timers = new Map(); // id -> { at, seq, fn, args, every }
  let rafs = new Map(); // id -> callback
  let nextId = 1;
  const VSYNC = 1000 / 60;
  let vsyncs = 0; // display frames so far: the next is at (vsyncs + 1) * VSYNC
  const EPS = 1e-6; // frame times add up in floating point

  // ---- time ----
  performance.now = () => now;
  const RealDate = Date;
  class ClockDate extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(startMs + now); }
    static now() { return startMs + now; }
  }
  window.Date = ClockDate;

  let x = 0x9e3779b9;
  Math.random = () => {
    x |= 0; x = (x + 0x6d2b79f5) | 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // ---- timers ----
  // A timer set from a timer waits at least 1 ms, so a timer that sets itself again with no delay
  // (polling) moves the clock on instead of running forever at the same time.
  const add = (fn, ms, args, repeat) => {
    if (typeof fn !== 'function') return 0;
    const delay = Math.max(Number(ms) || 0, inTimer ? 1 : 0);
    const id = nextId++;
    timers.set(id, { at: now + delay, seq: seq++, fn, args, every: repeat ? Math.max(1, delay) : 0 });
    return id;
  };
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (cb) => { const id = nextId++; rafs.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => { rafs.delete(id); };

  // Lets the page's promise continuations (await sleep(...), awaited animation frames) run.
  const channel = new MessageChannel();
  const waiting = [];
  channel.port1.onmessage = () => waiting.shift()();
  const settle = () => new Promise((resolve) => { waiting.push(resolve); channel.port2.postMessage(0); });

  // ---- animations ----
  const started = new WeakMap(); // animation -> { at, done }
  const adopt = () => {
    for (const a of document.getAnimations()) {
      if (started.has(a)) continue;
      started.set(a, { at: now, done: false });
      a.pause();
    }
  };
  const seek = () => {
    adopt();
    for (const a of document.getAnimations()) {
      const s = started.get(a);
      if (s.done) continue;
      const t = (now - s.at) * (a.playbackRate || 1);
      const end = a.effect ? a.effect.getComputedTiming().endTime : Infinity;
      if (Number.isFinite(end) && t >= end) { s.done = true; a.finish(); } else a.currentTime = t;
    }
  };

  const run = (fn, args) => {
    try { fn(...args); } catch (e) { console.error(e); }
  };

  window.__clock = {
    now: () => now,
    /**
     * Moves the clock `ms` on: the timers and display frames due, in order of time, each timer
     * at its own time and the animation frames at every 1/60 s. tick(0) runs what is due now,
     * animation frames included (while the page loads, before the clock starts).
     */
    async tick(ms) {
      adopt();
      const target = now + ms;
      if (ms === 0) {
        const due = rafs;
        rafs = new Map();
        for (const cb of due.values()) run(cb, [now]);
        await settle();
      }
      for (;;) {
        let id = null, next = null;
        for (const [k, t] of timers) {
          if (t.at <= target + EPS && (!next || t.at < next.at || (t.at === next.at && t.seq < next.seq))) { id = k; next = t; }
        }
        const vsync = (vsyncs + 1) * VSYNC;
        if (vsync <= target + EPS && (!next || vsync <= next.at)) {
          now = Math.max(now, vsync);
          vsyncs++;
          seek();
          const due = rafs;
          rafs = new Map();
          for (const cb of due.values()) run(cb, [now]);
          await settle();
          adopt();
          continue;
        }
        if (!next) break;
        now = Math.max(now, next.at);
        seek();
        if (next.every) { next.at += next.every; next.seq = seq++; } else timers.delete(id);
        inTimer = true;
        run(next.fn, next.args);
        inTimer = false;
        await settle();
        adopt();
      }
      now = Math.max(now, target);
      seek();
    },
  };
}
