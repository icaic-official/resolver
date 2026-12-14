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
//    that time; one that reaches its end is finished, and the clock waits for the browser to
//    deliver its finish (and transitionend, animationend) events before it moves on, so they
//    fire at the clock's time, not whenever the browser next draws. Nothing depends on how
//    often pictures are taken.
//  - a setTimeout(0) set while the clock moves waits 1 ms (the browser's own minimum is about
//    that), so a page polling with sleep(0) moves the clock on instead of looping at one time.
//
// Math.random is seeded too, so every run of the page is the same.

/** The script's source: `startMs` is what Date.now() reads at the start. */
export function pageClockSource(startMs) {
  return `(${clock})(${JSON.stringify(startMs)});`;
}

function clock(startMs) {
  let now = 0; // ms since the page started
  let seq = 0;
  let ticking = false; // the clock is moving: timers set now wait at least 1 ms
  const timers = new Map(); // id -> { at, seq, fn, args, every }
  let rafs = new Map(); // id -> callback
  let running = new Map(); // the animation frame callbacks being run
  let nextId = 1;
  const VSYNC = 1000 / 60;
  let vsyncs = 0; // display frames so far: the next is at (vsyncs + 1) * VSYNC
  const EPS = 1e-6;
  const realFrame = window.requestAnimationFrame.bind(window);
  const realTimeout = window.setTimeout.bind(window);

  // ---- time ----
  performance.now = () => now;
  const RealDate = Date;
  // A proxy rather than a subclass, so that Date() without new (a string) works too.
  window.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [startMs + now], newTarget),
    apply: () => new RealDate(startMs + now).toString(),
    get: (target, key) => (key === 'now' ? () => startMs + now : Reflect.get(target, key)),
  });

  let x = 0x9e3779b9;
  let draws = 0;
  Math.random = () => {
    draws++;
    x |= 0; x = (x + 0x6d2b79f5) | 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // ---- timers ----
  const add = (fn, ms, args, repeat) => {
    if (typeof fn !== 'function') return 0;
    const delay = Math.max(Number(ms) || 0, ticking ? 1 : 0);
    const id = nextId++;
    timers.set(id, { at: now + delay, seq: seq++, fn, args, every: repeat ? Math.max(1, delay) : 0 });
    return id;
  };
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (cb) => { const id = nextId++; rafs.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => { rafs.delete(id); running.delete(id); };

  // Lets the page's promise continuations (await sleep(...), awaited animation frames) run.
  const channel = new MessageChannel();
  const waiting = [];
  channel.port1.onmessage = () => waiting.shift()();
  const settle = () => new Promise((resolve) => { waiting.push(resolve); channel.port2.postMessage(0); });

  // ---- animations ----
  const started = new WeakMap(); // animation -> { at, done }
  let finished = false; // an animation was finished: its events are still to be delivered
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
      if (Number.isFinite(end) && t >= end) { s.done = true; finished = true; a.finish(); } else a.currentTime = t;
    }
  };
  // The browser delivers animation events when it next draws: wait for that (or 200 ms, should it
  // not draw), then for what the events set off, all at the clock's time.
  const deliver = async () => {
    while (finished) {
      finished = false;
      await new Promise((resolve) => { realFrame(() => resolve()); realTimeout(resolve, 200); });
      await settle();
      seek();
    }
  };

  const run = (fn, args) => {
    try { fn(...args); } catch (e) { console.error(e); }
  };
  const frame = async () => {
    running = rafs;
    rafs = new Map();
    for (const [id, cb] of running) if (running.has(id)) run(cb, [now]);
    running = new Map();
    await settle();
  };

  const advance = async (target) => {
    ticking = true;
    try {
      adopt();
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
          await deliver();
          await frame();
          adopt();
          continue;
        }
        if (!next) break;
        now = Math.max(now, next.at);
        seek();
        await deliver();
        if (next.every) { next.at += next.every; next.seq = seq++; } else timers.delete(id);
        run(next.fn, next.args);
        await settle();
        adopt();
      }
      now = Math.max(now, target);
      seek();
      await deliver();
    } finally {
      ticking = false;
    }
  };

  window.__clock = {
    now: () => now,
    /**
     * Moves the clock `ms` on: the timers and display frames due, in order of time, each timer
     * at its own time and the animation frames at every 1/60 s. tick(0) runs what is due now,
     * animation frames included (while the page loads, before the clock starts, and after a key
     * is pressed).
     */
    async tick(ms) {
      if (ms === 0) { adopt(); await frame(); }
      await advance(now + ms);
    },
    /** Puts what the page started outside the clock (loading, a key press) on it, at the time it is. */
    async sync() {
      seek();
      await deliver();
    },
    /** How many numbers Math.random has given. */
    draws: () => draws,
    /** Moves the clock on to `ms` from the start (frame n of a video at n * 1000 / fps exactly). */
    async to(ms) {
      await advance(Math.max(now, ms));
    },
  };
}
