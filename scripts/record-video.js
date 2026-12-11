#!/usr/bin/env node
// Renders the resolver's run to a video file, headless and without sound: from the first stage on
// autoplay to the medals, the same run that V records in the browser.
//
// The page runs on Chrome's virtual time and Chrome draws only when asked (begin-frame control):
// its clock (timers, animation frames, CSS transitions and animations) moves exactly one frame at
// a time, and each frame drawn goes to ffmpeg. Nothing waits on the wall clock, so every frame is
// exact. Math.random is seeded and the virtual clock starts at a fixed time, so the run is the same
// every time: a dry run without pictures finds its length, then --jobs Chromes each render one
// slice of it in parallel (fast-forwarding to their start without pictures), and ffmpeg joins the
// slices without re-encoding. That is what makes the render faster than real time.
//
// Begin-frame control exists on Linux only (Chrome: "not supported on MacOS yet"): elsewhere run it
// in Docker with `make video ARGS="..."` (see the Dockerfile and scripts/record-video-docker.sh).
//
//   node scripts/record-video.js --type individual \
//     --submissions results/individual-contest.json --reference ICAIC26-constants.csv \
//     --freeze 05:00:00 --duration 06:00:00 --out individual.mp4
//
// Needs ffmpeg on the PATH and chrome-headless-shell ($CHROME or --chrome).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createServer } from '../server.js';

const HELP = `Usage: node scripts/record-video.js --type <individual|team> --submissions <file.json> --out <file.mp4> [options]

  --type          individual or team (names the contestants and picks the reference scores)
  --submissions   submissions JSON, as the admin page takes it
  --reference     Scicomm reference scores CSV (without: raw scores, no normalisation)
  --freeze        freeze time from the start, e.g. 05:00:00
  --duration      contest duration, e.g. 06:00:00
  --title         header (default ICAIC <year>)
  --subtitle      subheader (default Individual Contest / Team Contest)
  --out           output file (.mp4), default <type>.mp4
  --width         video width in pixels, default 1920
  --height        video height in pixels, default 1080
  --fps           frames per second, default 30
  --lead          seconds of the board before autoplay starts, default 1
  --tail          seconds after the medals, default 8
  --crf           x264 quality (lower is better), default 18
  --jobs          Chromes rendering in parallel, default: a third of the CPUs, at least 1
  --max-minutes   give up when the medals have not come after this much video, default 30
  --chrome        path to chrome-headless-shell (default $CHROME)`;

const { values: a } = parseArgs({
  options: {
    type: { type: 'string' }, submissions: { type: 'string' }, reference: { type: 'string' },
    freeze: { type: 'string', default: '' }, duration: { type: 'string', default: '' },
    title: { type: 'string', default: '' }, subtitle: { type: 'string', default: '' },
    out: { type: 'string' }, width: { type: 'string', default: '1920' }, height: { type: 'string', default: '1080' },
    fps: { type: 'string', default: '30' }, lead: { type: 'string', default: '1' }, tail: { type: 'string', default: '8' },
    crf: { type: 'string', default: '18' }, jobs: { type: 'string', default: String(Math.max(1, Math.floor(os.availableParallelism() / 3))) },
    'max-minutes': { type: 'string', default: '30' }, chrome: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
if (a.help || !a.type || !a.submissions) { console.log(HELP); process.exit(a.help ? 0 : 1); }
if (!['individual', 'team'].includes(a.type)) fail(`--type must be individual or team, not "${a.type}"`);

const W = int('width'), H = int('height'), FPS = int('fps'), JOBS = int('jobs');
const FRAME_MS = 1000 / FPS;
const LEAD = Math.round(Number(a.lead) * FPS), TAIL = Math.round(Number(a.tail) * FPS);
const MAX_FRAMES = Number(a['max-minutes']) * 60 * FPS;
const OUT = path.resolve(a.out || `${a.type}.mp4`);
const CHROME = a.chrome || process.env.CHROME;
if (!CHROME) fail('no Chrome: set $CHROME or --chrome to a chrome-headless-shell (or run it in Docker: make video)');
if (process.platform !== 'linux') fail('frame-exact rendering needs Chrome on Linux: run it in Docker with `make video ARGS="..."`');
const submissionsText = read(a.submissions);
const referenceText = a.reference ? read(a.reference) : null;

function int(k) {
  const n = Number(a[k]);
  if (!Number.isInteger(n) || n <= 0) fail(`--${k} must be a positive whole number`);
  return n;
}
function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { fail(`cannot read ${file}: ${e.message}`); }
}
function fail(msg) { console.error(`record-video: ${msg}`); process.exit(1); }
const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

// ---- a minimal DevTools Protocol client ----
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(`${msg.error.message}${msg.error.data ? `: ${msg.error.data}` : ''}`)) : resolve(msg.result);
      } else if (msg.method) for (const l of this.listeners) l(msg);
    });
  }
  open() { return new Promise((resolve, reject) => { this.ws.addEventListener('open', resolve); this.ws.addEventListener('error', reject); }); }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  once(method, sessionId) {
    return new Promise((resolve) => {
      const l = (msg) => { if (msg.method === method && msg.sessionId === sessionId) { this.listeners.delete(l); resolve(msg.params); } };
      this.listeners.add(l);
    });
  }
  session(sessionId) {
    return { send: (m, p) => this.send(m, p, sessionId), once: (m) => this.once(m, sessionId) };
  }
}

async function evaluate(s, expression) {
  const r = await s.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

function launchChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'resolver-video-'));
  const proc = spawn(CHROME, [
    '--headless', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--deterministic-mode', '--enable-begin-frame-control', '--run-all-compositor-stages-before-draw',
    '--disable-threaded-animation', '--disable-threaded-scrolling', '--disable-checker-imaging',
    '--disable-new-content-rendering-timeout', '--disable-gpu', '--hide-scrollbars', '--mute-audio',
    '--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none', `--window-size=${W},${H}`,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise((resolve) => proc.on('exit', resolve));
  const wsUrl = new Promise((resolve, reject) => {
    let buf = '';
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve(m[1]);
    });
    proc.on('error', (e) => reject(new Error(`cannot run ${CHROME}: ${e.message}`)));
    exited.then((code) => reject(new Error(`Chrome exited (${code}) before it was ready:\n${buf}`)));
  });
  const close = async () => {
    try { proc.kill(); } catch { /* gone */ }
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* left in the temp folder */ }
  };
  return { wsUrl, close };
}

function startFfmpeg(file) {
  const proc = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', a.crf, '-pix_fmt', 'yuv420p', '-r', String(FPS), file,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => {
    proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`))));
    proc.on('error', (e) => reject(new Error(`cannot run ffmpeg: ${e.message}`)));
  });
  const write = (buf) => new Promise((resolve) => (proc.stdin.write(buf) ? resolve() : proc.stdin.once('drain', resolve)));
  return { write, end: () => { proc.stdin.end(); return done; }, kill: () => proc.kill() };
}

// The page's randomness and clock start the same in every Chrome, so every run is the same. An
// animation frame's timestamp is the page's performance.now(), which under begin-frame control
// would otherwise count from the compositor's frame times instead (the clock's count compares the two).
const DETERMINISM = `(() => {
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf(() => cb(performance.now()));
  let x = 0x9e3779b9;
  Math.random = () => {
    x |= 0; x = (x + 0x6d2b79f5) | 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();`;

/**
 * One run of the resolver in its own Chrome, frame by frame from the lead to the medals and the
 * tail. Frames from `from` up to `to` (frame numbers from the start of the lead; `to` null: to the
 * end) go to ffmpeg into `file`; with no file, none is drawn as a picture. `progress(frames)` is
 * called every second of video. Returns the number of frames of the whole run, when it went to
 * the end.
 */
async function run({ from = 0, to = null, file = null, progress = () => {} }) {
  const chrome = launchChrome();
  let ffmpeg = null, cdp = null;
  try {
    cdp = new Cdp(await chrome.wsUrl);
    await cdp.open();

    // 1. The contest, as the admin page would load it: submissions in IndexedDB, settings in localStorage.
    {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', enableBeginFrameControl: false });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      const s = cdp.session(sessionId);
      await s.send('Page.enable');
      await s.send('Page.navigate', { url: `${origin}/admin.html` });
      for (let i = 0; !(await evaluate(s, `document.readyState === 'complete'`)); i++) {
        if (i > 200) throw new Error('the admin page did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      const loaded = await evaluate(s, `(async () => {
        const { parseSubmissionsJson, parseReferenceScoresCsv } = await import('/js/import.js');
        const { saveCache, saveSettings, saveUpload } = await import('/js/storage.js');
        const data = parseSubmissionsJson(${JSON.stringify(submissionsText)}, { contestName: ${JSON.stringify(path.basename(a.submissions).replace(/\.[^.]+$/, ''))} });
        const ref = ${referenceText == null ? 'null' : `parseReferenceScoresCsv(${JSON.stringify(referenceText)})`};
        await saveUpload(${JSON.stringify(a.type)}, data);
        await saveCache(data);
        saveSettings({
          contestType: ${JSON.stringify(a.type)}, year: '',
          titleOverride: ${JSON.stringify(a.title)}, subtitleOverride: ${JSON.stringify(a.subtitle)},
          freezeMinutes: ${JSON.stringify(a.freeze)}, durationMinutes: ${JSON.stringify(a.duration)},
          referenceScores: ref ? ref.references : [], referenceFileName: ${JSON.stringify(a.reference ? path.basename(a.reference) : '')},
          sound: false, debug: false,
        });
        localStorage.setItem('icaic-resolver:sound', 'off');
        return { participants: data.participants.length, submissions: data.submissions.length, warnings: [...data.warnings, ...(ref ? ref.warnings : [])] };
      })()`);
      await cdp.send('Target.closeTarget', { targetId });
      if (!file) console.log(`Loaded ${loaded.participants} participants, ${loaded.submissions} submissions${loaded.warnings.length ? `\n  ${loaded.warnings.join('\n  ')}` : ''}`);
    }

    // 2. The resolver, drawn frame by frame on virtual time.
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', width: W, height: H, enableBeginFrameControl: true });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const s = cdp.session(sessionId);
    await s.send('Page.enable');
    await s.send('Page.addScriptToEvaluateOnNewDocument', { source: DETERMINISM });
    await s.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await s.send('Emulation.setVirtualTimePolicy', { policy: 'pause', initialVirtualTime: START_TIME });

    let ticks = 1000; // the time the compositor animates by: virtual, in ms
    let last = null;
    const frame = async (picture) => {
      const expired = s.once('Emulation.virtualTimeBudgetExpired');
      await s.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget: FRAME_MS });
      await expired;
      ticks += FRAME_MS;
      const r = await s.send('HeadlessExperimental.beginFrame', {
        frameTimeTicks: ticks, interval: FRAME_MS, ...(picture ? { screenshot: { format: 'jpeg', quality: 95 } } : {}),
      });
      if (r.screenshotData) last = Buffer.from(r.screenshotData, 'base64');
      else if (picture && !last) {
        // Nothing changed since the frames without pictures: draw this one as it stands.
        const r2 = await s.send('HeadlessExperimental.beginFrame', { frameTimeTicks: ticks, interval: FRAME_MS, noDisplayUpdates: true, screenshot: { format: 'jpeg', quality: 95 } });
        if (r2.screenshotData) last = Buffer.from(r2.screenshotData, 'base64');
      }
      return last;
    };

    await s.send('Page.navigate', { url: `${origin}/index.html` });
    for (let i = 0; ; i++) {
      await frame(false);
      if (await evaluate(s, `document.readyState === 'complete' && document.fonts.status === 'loaded' && !!document.querySelector('.team-row')`)) break;
      if (i > FPS * 60) throw new Error('the resolver did not load: is the contest data valid?');
    }
    if (await evaluate(s, `document.getElementById('empty')?.classList.contains('hidden') === false`)) {
      throw new Error('the resolver shows no contest: check the submissions file');
    }

    if (file) ffmpeg = startFfmpeg(file);
    const end = to ?? Infinity;
    let f = 0;
    const step = async () => {
      const picture = file && f >= from && f < end;
      const img = await frame(picture);
      if (picture) await ffmpeg.write(img);
      f++;
      if (f % FPS === 0) {
        progress(f);
        if (process.env.RV_DEBUG && f % (5 * FPS) === 0) console.error(`\n[${fmt(f / FPS)}] ${await evaluate(s, `document.getElementById('phase').textContent + ' | ' + document.getElementById('phaseNote').textContent + ' | ' + document.title`)}`);
      }
    };

    // The board as it stands, then autoplay (the A key) to the medals, then the tail.
    while (f < LEAD && f < end) await step();
    if (f < end) {
      for (const type of ['keyDown', 'keyUp']) {
        await s.send('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, ...(type === 'keyDown' ? { text: 'a' } : {}) });
      }
    }
    let medalsAt = null;
    while (f < end) {
      await step();
      if (medalsAt == null && f % FPS === 0 && await evaluate(s, `!!document.querySelector('.foot.final')`)) medalsAt = f;
      if (medalsAt != null && f >= medalsAt + TAIL) break;
      if (medalsAt == null && f > MAX_FRAMES) throw new Error(`no medals after ${a['max-minutes']} minutes of video`);
    }
    if (ffmpeg) await ffmpeg.end();
    ffmpeg = null;
    return f;
  } finally {
    if (ffmpeg) ffmpeg.kill();
    try { cdp?.ws.close(); } catch { /* closed */ }
    await chrome.close();
  }
}

// ---- main ----
const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const started = Date.now();
// The page's clock starts now (the default title has the year), the same in every Chrome of the render.
const START_TIME = Math.floor(started / 1000);
const wall = () => (Date.now() - started) / 1000;
const parts = [];

try {
  // The run's length, without pictures.
  const total = await run({ progress: (f) => process.stdout.write(`\r  finding the length: ${fmt(f / FPS)} of video in ${fmt(wall())}   `) });
  console.log(`\r  the run is ${fmt(total / FPS)} of video (found in ${fmt(wall())})                 `);

  // Slices, rendered in parallel.
  const jobs = Math.min(JOBS, Math.max(1, Math.floor(total / FPS / 10)));
  const size = Math.ceil(total / jobs);
  const done = new Array(jobs).fill(0);
  const report = () => {
    const sum = done.reduce((x, y) => x + y, 0);
    process.stdout.write(`\r  rendering with ${jobs} Chrome${jobs > 1 ? 's' : ''}: ${Math.round((100 * sum) / total)}% in ${fmt(wall())}   `);
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resolver-parts-'));
  for (let k = 0; k < jobs; k++) parts.push(path.join(tmp, `part-${k}.mp4`));
  await Promise.all(parts.map((file, k) => {
    const from = k * size, to = Math.min(total, (k + 1) * size);
    return run({ from, to, file, progress: (f) => { done[k] = Math.max(0, Math.min(f, to) - from); report(); } });
  }));
  done.fill(size); report();

  // Joined without re-encoding.
  const list = path.join(tmp, 'parts.txt');
  fs.writeFileSync(list, parts.map((p) => `file '${p}'`).join('\n'));
  await new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', OUT], { stdio: 'inherit' });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg could not join the slices (${code})`))));
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  const video = total / FPS;
  console.log(`\nSaved ${OUT}: ${W}x${H}, ${FPS} fps, ${fmt(video)}, no sound; rendered in ${fmt(wall())} (${(video / wall()).toFixed(1)}x real time)`);
} catch (e) {
  console.error(`\nrecord-video: ${e.message}`);
  process.exitCode = 1;
} finally {
  server.close();
}
