#!/usr/bin/env node
// Renders the resolver's run to a video file, headless and without sound: from the first stage on
// autoplay to the medals, the same run that V records in the browser.
//
// It runs in your installed Google Chrome (or Playwright's Chromium, --browser chromium), headless,
// driven by Playwright. The page runs on a clock of its own (scripts/page-clock.js) that moves only
// when told to: timers, animation frames, Date, and the CSS and Web Animations, all set to it before
// each picture. Each frame is the page exactly one frame later, however long the screenshot takes,
// so every frame is exact and the render can be slower than real time without it showing.
// Math.random is seeded and the clock starts at a fixed time, so the run is the same every time: a
// dry run without pictures finds its length, then --jobs pages each render one slice of it in
// parallel (fast-forwarding to their start without pictures), and ffmpeg joins the slices without
// re-encoding.
//
//   node scripts/record-video.js --type individual \
//     --submissions results/individual-contest.json --reference ICAIC26-constants.csv \
//     --freeze 05:00:00 --duration 06:00:00 --out individual.mp4
//
// Needs ffmpeg on the PATH, npm install, and Google Chrome (or, for --browser chromium,
// npx playwright install chromium).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from '../server.js';
import { pageClockSource } from './page-clock.js';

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
  --fps           frames per second, default 60 (as the browser draws: at 30, fast scrolls judder)
  --lead          seconds of the board before autoplay starts, default 1
  --tail          extra seconds after the end (the medals' confetti gone, then 1 s), default 0
  --crf           x264 quality (lower is better), default 18
  --jobs          pages rendering in parallel, default: a third of the CPUs, at least 1
  --max-minutes   give up when the medals have not come after this much video, default 30
  --browser       chrome (your installed Google Chrome, the default) or chromium (Playwright's)`;

const { values: a } = parseArgs({
  options: {
    type: { type: 'string' }, submissions: { type: 'string' }, reference: { type: 'string' },
    freeze: { type: 'string', default: '' }, duration: { type: 'string', default: '' },
    title: { type: 'string', default: '' }, subtitle: { type: 'string', default: '' },
    out: { type: 'string' }, width: { type: 'string', default: '1920' }, height: { type: 'string', default: '1080' },
    fps: { type: 'string', default: '60' }, lead: { type: 'string', default: '1' }, tail: { type: 'string', default: '0' },
    crf: { type: 'string', default: '18' }, jobs: { type: 'string', default: String(Math.max(1, Math.floor(os.availableParallelism() / 3))) },
    'max-minutes': { type: 'string', default: '30' }, browser: { type: 'string', default: 'chrome' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
if (a.help || !a.type || !a.submissions) { console.log(HELP); process.exit(a.help ? 0 : 1); }
if (!['individual', 'team'].includes(a.type)) fail(`--type must be individual or team, not "${a.type}"`);
if (!['chrome', 'chromium'].includes(a.browser)) fail(`--browser must be chrome or chromium, not "${a.browser}"`);

const W = int('width'), H = int('height'), FPS = int('fps'), JOBS = int('jobs');
const FRAME_MS = 1000 / FPS;
const LEAD = Math.round(Number(a.lead) * FPS), TAIL = Math.round(Number(a.tail) * FPS);
const MAX_FRAMES = Number(a['max-minutes']) * 60 * FPS;
const OUT = path.resolve(a.out || `${a.type}.mp4`);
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

/**
 * One run of the resolver in its own page, frame by frame from the lead to the medals and the
 * tail. Frames from `from` up to `to` (frame numbers from the start of the lead; `to` null: to the
 * end) go to ffmpeg into `file`; with no file, none is drawn as a picture. `progress(frames)` is
 * called every second of video. Returns the number of frames of the whole run, when it went to
 * the end.
 */
async function run({ from = 0, to = null, file = null, progress = () => {} }) {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  let ffmpeg = null;
  try {
    // 1. The contest, as the admin page would load it: submissions in IndexedDB, settings in localStorage.
    const admin = await context.newPage();
    await admin.goto(`${origin}/admin.html`);
    const loaded = await admin.evaluate(`(async () => {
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
    await admin.close();
    if (!file) console.log(`Loaded ${loaded.participants} participants, ${loaded.submissions} submissions${loaded.warnings.length ? `\n  ${loaded.warnings.join('\n  ')}` : ''}`);

    // 2. The resolver, on its own clock, one frame at a time.
    const page = await context.newPage();
    await page.addInitScript(pageClockSource(START_MS));
    // The run's end: the medals' confetti gone from the screen, then a moment of the board, as V
    // in the browser stops its recording.
    await page.addInitScript(`addEventListener('resolver:run-done', () => { window.__runDone = true; })`);
    let f = 0;
    // Reports a call still waiting after 10 s, with the frame it is at.
    const watch = (promise, what) => {
      const t = setTimeout(() => console.error(`\n[slice from ${from}] stuck at frame ${f} (${fmt(f / FPS)}) on ${what}`), 10000);
      return promise.finally(() => clearTimeout(t));
    };
    // Frame n is the page at n / FPS seconds: its picture, then the clock moves on to the next.
    const frame = async (picture) => {
      const img = picture ? await watch(page.screenshot({ type: 'jpeg', quality: 95, caret: 'initial' }), 'the screenshot') : null;
      await watch(page.evaluate(`window.__clock.tick(${FRAME_MS})`), 'the page');
      return img;
    };

    // Loading takes real time (files, IndexedDB) while the clock stays at 0: what is due at 0 runs.
    await page.goto(`${origin}/index.html`);
    for (let i = 0; ; i++) {
      await page.evaluate('window.__clock.tick(0)');
      if (await page.evaluate(`document.fonts.status === 'loaded' && !!document.querySelector('.team-row')`)) break;
      if (await page.evaluate(`document.getElementById('empty')?.classList.contains('hidden') === false`)) {
        throw new Error('the resolver shows no contest: check the submissions file');
      }
      if (i > 300) throw new Error('the resolver did not load: is the contest data valid?');
      await new Promise((r) => setTimeout(r, 20));
    }

    if (file) ffmpeg = startFfmpeg(file);
    const end = to ?? Infinity;
    const step = async () => {
      const picture = file && f >= from && f < end;
      const img = await frame(picture);
      if (picture) await ffmpeg.write(img);
      f++;
      if (f % FPS === 0) {
        progress(f);
        if (process.env.RV_DEBUG && f % (5 * FPS) === 0) console.error(`\n[${fmt(f / FPS)}] ${await page.evaluate(`document.getElementById('phase').textContent + ' | ' + document.getElementById('phaseNote').textContent + ' | ' + document.title`)}`);
      }
    };

    // The board as it stands, then autoplay (the A key) to the medals, then the tail.
    while (f < LEAD && f < end) await step();
    if (f < end) await page.keyboard.press('a');
    let doneAt = null;
    while (f < end) {
      await step();
      if (doneAt == null && await page.evaluate('!!window.__runDone')) doneAt = f;
      if (doneAt != null && f >= doneAt + TAIL) break;
      if (doneAt == null && f > MAX_FRAMES) throw new Error(`no medals after ${a['max-minutes']} minutes of video`);
    }
    if (ffmpeg) await ffmpeg.end();
    ffmpeg = null;
    return f;
  } finally {
    if (ffmpeg) ffmpeg.kill();
    await context.close();
  }
}

// ---- main ----
const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ ...(a.browser === 'chrome' ? { channel: 'chrome' } : {}), args: ['--hide-scrollbars', '--mute-audio'] });
} catch (e) {
  server.close();
  fail(a.browser === 'chrome'
    ? `cannot start Google Chrome: install it, or use --browser chromium:\n${e.message}`
    : `cannot start Playwright's Chromium: npx playwright install chromium:\n${e.message}`);
}
const started = Date.now();
// The page's clock starts now (the default title has the year), the same in every page of the render.
const START_MS = Math.floor(started / 1000) * 1000;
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
    process.stdout.write(`\r  rendering with ${jobs} page${jobs > 1 ? 's' : ''}: ${Math.round((100 * sum) / total)}% in ${fmt(wall())}   `);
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
  await browser.close();
  server.close();
}
