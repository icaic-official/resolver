#!/usr/bin/env node
// Renders the resolver's run to a video file, headless: from the first stage on autoplay to the
// medals, the same run that V records in the browser.
//
// It runs in your installed Google Chrome (or Playwright's Chromium, --browser chromium), headless,
// driven by Playwright, on macOS and Linux alike. The page runs on a clock of its own
// (scripts/page-clock.js) that moves only when told to: timers, animation frames, Date, and the CSS
// and Web Animations, all set to it before each picture. Each frame is the page exactly one frame
// later, however long the screenshot takes, so every frame is exact and the render can be slower
// than real time without it showing. Math.random is seeded and the clock starts at a fixed time, so
// the run is the same every time: a dry run without pictures finds its length, then --jobs pages
// each render one slice of it in parallel (fast-forwarding to their start without pictures; each
// checks that it is where the dry run was), and ffmpeg joins the slices without re-encoding.
//
// With --sound, the dry run logs the music's cues with the clock's time, and they are played
// afterwards on an OfflineAudioContext, by the same music engine, so the sound is in step with
// the picture to the sample.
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
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from '../server.js';
import { pageClockSource } from './page-clock.js';
import { parseSubmissionsJson, parseReferenceScoresCsv } from '../public/js/import.js';
import { timingError, checkReferences, referenceProblems } from '../public/js/checks.js';

const HELP = `Usage: node scripts/record-video.js --type <individual|team> --submissions <file.json> [options]

The contest, as the admin page takes it:
  --type          individual or team (names the contestants and picks the reference scores)
  --submissions   submissions JSON
  --reference     Scicomm reference scores CSV (without: raw scores, no normalisation)
  --freeze        freeze time from the start: HH:MM:SS, HH:MM or minutes, e.g. 05:00:00
  --duration      contest duration: HH:MM:SS, HH:MM or minutes, e.g. 06:00:00
  --title         header (default ICAIC <year>)
  --subtitle      subheader (default Individual Contest / Team Contest)
  --debug         show the debug columns, as the admin page's Debug setting
  --sound         with the music and sound effects, as the admin page's Sound setting (default: none)

The board, as the presenter's screen shows it:
  --text-size     the rows' text size in percent, as the + and - keys set it: 60 to 160, default 100
  --scale         device pixels per CSS pixel (the screen's scaling, e.g. 1.25 or 2), default 1;
                  the page is laid out at width/scale x height/scale

The video:
  --out           output file (.mp4), default <type>.mp4
  --width         video width in pixels, default 1920
  --height        video height in pixels, default 1080
  --fps           frames per second, default 60 (as the browser draws: at 30, fast scrolls judder)
  --lead          seconds of the board before autoplay starts, default 1
  --tail          extra seconds after the end (the medals' confetti gone, then 1 s), default 0
  --crf           x264 quality, 0 to 51 (lower is better), default 18
  --jobs          pages rendering in parallel, default: a third of the CPUs, at least 1
  --max-minutes   give up when the medals have not come after this much video, default 30
  --browser       chrome (your installed Google Chrome, the default) or chromium (Playwright's)
  -h, --help      this help`;

function fail(msg) { console.error(`record-video: ${msg}`); process.exit(1); }

let a;
try {
  ({ values: a } = parseArgs({
    strict: true,
    options: {
      type: { type: 'string' }, submissions: { type: 'string' }, reference: { type: 'string' },
      freeze: { type: 'string', default: '' }, duration: { type: 'string', default: '' },
      title: { type: 'string', default: '' }, subtitle: { type: 'string', default: '' },
      debug: { type: 'boolean', default: false }, sound: { type: 'boolean', default: false },
      'text-size': { type: 'string', default: '100' }, scale: { type: 'string', default: '1' },
      out: { type: 'string' }, width: { type: 'string', default: '1920' }, height: { type: 'string', default: '1080' },
      fps: { type: 'string', default: '60' }, lead: { type: 'string', default: '1' }, tail: { type: 'string', default: '0' },
      crf: { type: 'string', default: '18' }, jobs: { type: 'string', default: String(Math.max(1, Math.floor(os.availableParallelism() / 3))) },
      'max-minutes': { type: 'string', default: '30' }, browser: { type: 'string', default: 'chrome' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }));
} catch (e) {
  fail(`${e.message}\nRun with --help for the options.`);
}
if (a.help) { console.log(HELP); process.exit(0); }
if (!a.type || !a.submissions) fail('--type and --submissions are needed. Run with --help for the options.');
if (!['individual', 'team'].includes(a.type)) fail(`--type must be individual or team, not "${a.type}"`);
if (!['chrome', 'chromium'].includes(a.browser)) fail(`--browser must be chrome or chromium, not "${a.browser}"`);

/** A number option, checked: `int` for whole numbers, within [min, max]. */
function num(k, { min = -Infinity, max = Infinity, int = false, above = false } = {}) {
  const raw = String(a[k]).trim().replace(/%$/, '');
  const n = raw === '' ? NaN : Number(raw);
  const ok = Number.isFinite(n) && (!int || Number.isInteger(n)) && (above ? n > min : n >= min) && n <= max;
  if (!ok) {
    const range = max === Infinity ? `${above ? 'above' : 'at least'} ${min}` : `from ${min} to ${max}`;
    fail(`--${k} must be ${int ? 'a whole number' : 'a number'} ${range}, not "${a[k]}"`);
  }
  return n;
}

// ---- the options, checked before anything starts ----
const W = num('width', { min: 2, int: true }), H = num('height', { min: 2, int: true });
if (W % 2 || H % 2) fail('--width and --height must be even (H.264 video)');
const FPS = num('fps', { min: 1, max: 240, int: true });
const JOBS = num('jobs', { min: 1, int: true });
const CRF = num('crf', { min: 0, max: 51, int: true });
const LEAD = Math.round(num('lead', { min: 0, max: 600 }) * FPS);
const TAIL = Math.round(num('tail', { min: 0, max: 600 }) * FPS);
const MAX_FRAMES = num('max-minutes', { min: 0, above: true }) * 60 * FPS;
// The + and - keys keep the text size in tenths from 60% to 160% (app.js FONT_MIN / FONT_MAX).
const ROW_FONT = num('text-size', { min: 60, max: 160 }) / 100;
const SCALE = num('scale', { min: 0.5, max: 4 });
const VW = Math.round(W / SCALE), VH = Math.round(H / SCALE);
if (Math.abs(VW * SCALE - W) > 1e-6 || Math.abs(VH * SCALE - H) > 1e-6) {
  fail(`--scale ${SCALE} does not divide ${W}x${H} into whole CSS pixels: pick a scale such as 1, 1.25, 1.5 or 2`);
}
const timing = timingError(a.freeze, a.duration);
if (timing) fail(timing);

const OUT = path.resolve(a.out || `${a.type}.mp4`);
try { fs.accessSync(path.dirname(OUT), fs.constants.W_OK); } catch { fail(`cannot write to ${path.dirname(OUT)}`); }
if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).error) fail('ffmpeg is not on the PATH: install it (brew install ffmpeg, apt install ffmpeg)');

function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { return fail(`cannot read ${file}: ${e.message}`); }
}
const submissionsText = read(a.submissions);
const referenceText = a.reference ? read(a.reference) : null;
const contestName = path.basename(a.submissions).replace(/\.[^.]+$/, '');

// The same checks as the admin page, with the same messages: errors stop here, warnings are shown.
let data, ref = null;
try { data = parseSubmissionsJson(submissionsText, { contestName }); } catch (e) { fail(`${a.submissions}: ${e.message}`); }
if (referenceText != null) {
  try { ref = parseReferenceScoresCsv(referenceText); } catch (e) { fail(`${a.reference}: ${e.message}`); }
}
const warnings = [...data.warnings, ...(ref ? ref.warnings : [])];
if (ref) warnings.push(...referenceProblems(ref.references, checkReferences(ref.references, a.type, data.problems), a.type));
console.log(`Loaded ${data.participants.length} participants, ${data.submissions.length} submissions${warnings.length ? `\n  ${warnings.join('\n  ')}` : ''}`);

const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function startFfmpeg(file) {
  const proc = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-',
    // The screenshots are JPEGs: full range, BT.601. Converted to what players expect and assume
    // (PowerPoint and Windows' players ignore the tags): TV range, BT.709, tagged as such.
    // setparams writes the primaries and the transfer: the -color_* options alone do not (ffmpeg 9).
    '-vf', 'scale=in_range=pc:in_color_matrix=bt601:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', String(CRF), '-profile:v', 'high', '-r', String(FPS), file,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => {
    proc.on('exit', (code, signal) => (code === 0 ? resolve() : reject(new Error(`ffmpeg stopped (${signal || `exit ${code}`}) while encoding ${path.basename(file)}`))));
    proc.on('error', (e) => reject(new Error(`cannot run ffmpeg: ${e.message}`)));
  });
  done.catch(() => {}); // reported by write() or end()
  proc.stdin.on('error', () => {}); // a broken pipe: ffmpeg stopped, and `done` says why
  // Waits for the pipe to take the frame, or for ffmpeg to stop.
  const write = (buf) => Promise.race([
    new Promise((resolve) => (proc.stdin.write(buf) ? resolve() : proc.stdin.once('drain', resolve))),
    done.then(() => { throw new Error('ffmpeg stopped before the last frame'); }),
  ]);
  return { write, end: () => { proc.stdin.end(); return done; }, kill: () => proc.kill('SIGKILL') };
}

function ffmpeg(args, what) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg could not ${what} (exit ${code})`))));
    p.on('error', (e) => reject(new Error(`cannot run ffmpeg: ${e.message}`)));
  });
}

/** What the page shows and has drawn at random so far: the same in every run at the same frame. */
const FINGERPRINT = `(() => {
  const s = document.body.innerHTML + '|' + window.__clock.draws();
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0;
  return window.__clock.now() + ':' + h;
})()`;

/**
 * One run of the resolver in its own page, frame by frame from the lead to the medals and the
 * tail. Frames from `from` up to `to` (frame numbers from the start of the lead; `to` null: to the
 * end) go to ffmpeg into `file`; with no file, none is drawn as a picture. Every second of video,
 * the page's fingerprint is kept (the dry run) or checked against `prints` (a slice), and
 * `progress(frames)` is called. Returns { frames, doneAt, prints, music }.
 */
async function run({ from = 0, to = null, file = null, prints = null, progress = () => {} }) {
  const context = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: SCALE });
  let encoder = null;
  try {
    // 1. The contest, as the admin page would load it: submissions in IndexedDB, settings in localStorage.
    const admin = await context.newPage();
    await admin.goto(`${origin}/admin.html`);
    await admin.evaluate(async ([data, settings, rowFont, sound]) => {
      const { saveCache, saveSettings, saveUpload } = await import('/js/storage.js');
      await saveUpload(settings.contestType, data);
      await saveCache(data);
      saveSettings(settings);
      localStorage.setItem('icaic-resolver:rowFontScale', String(rowFont));
      localStorage.setItem('icaic-resolver:sound', sound ? 'all' : 'off');
    }, [data, {
      contestType: a.type, year: '', titleOverride: a.title, subtitleOverride: a.subtitle,
      freezeMinutes: a.freeze, durationMinutes: a.duration,
      referenceScores: ref ? ref.references : [], referenceFileName: a.reference ? path.basename(a.reference) : '',
      sound: a.sound, debug: a.debug,
    }, ROW_FONT, a.sound]);
    await admin.close();

    // 2. The resolver, on its own clock, one frame at a time.
    const page = await context.newPage();
    await page.addInitScript(pageClockSource(START_MS));
    // The run's end: the medals' confetti gone from the screen, then a moment of the board, as V
    // in the browser stops its recording. The music is logged, not played (music.js).
    await page.addInitScript(`addEventListener('resolver:run-done', () => { window.__runDone = true; }); window.__musicLog = [];`);
    let f = 0;
    // A call still waiting after 15 s is reported, and after 2 minutes given up.
    const watch = (promise, what) => {
      let warn, stop;
      const stuck = new Promise((resolve, reject) => {
        warn = setTimeout(() => console.error(`\n[slice from ${fmt(from / FPS)}] waiting at frame ${f} (${fmt(f / FPS)}) on ${what}`), 15000);
        stop = setTimeout(() => reject(new Error(`stuck at frame ${f} (${fmt(f / FPS)}) on ${what}`)), 120000);
      });
      return Promise.race([promise, stuck]).finally(() => { clearTimeout(warn); clearTimeout(stop); });
    };
    // Frame n is the page at n / FPS seconds: its picture, then the clock moves on to the next.
    const frame = async (picture) => {
      const img = picture ? await watch(page.screenshot({ type: 'jpeg', quality: 95, caret: 'initial' }), 'the screenshot') : null;
      await watch(page.evaluate(`window.__clock.to(${((f + 1) * 1000) / FPS})`), 'the page');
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
    // Whatever started while the page loaded, in real time, is put on the clock.
    await page.evaluate('window.__clock.sync()');

    if (file) encoder = startFfmpeg(file);
    const end = to ?? Infinity;
    const kept = [];
    const step = async () => {
      const picture = file && f >= from && f < end;
      const img = await frame(picture);
      if (picture) await encoder.write(img);
      f++;
      if (f % FPS === 0) {
        const print = await page.evaluate(FINGERPRINT);
        if (prints && f >= from && prints[f / FPS - 1] !== undefined && prints[f / FPS - 1] !== print) {
          throw new Error(`the page at ${fmt(f / FPS)} is not as in the dry run: the run is not the same every time, so the slices would not join up`);
        }
        kept.push(print);
        progress(f);
        if (process.env.RV_DEBUG && f % (5 * FPS) === 0) console.error(`\n[${fmt(f / FPS)}] ${await page.evaluate(`document.getElementById('phase').textContent + ' | ' + document.getElementById('phaseNote').textContent + ' | ' + document.title`)}`);
      }
    };

    // The board as it stands, then autoplay (the A key) to the medals, then the tail.
    while (f < LEAD && f < end) await step();
    if (f < end) {
      await page.keyboard.press('a');
      await page.evaluate('window.__clock.sync()');
    }
    let doneAt = null;
    while (f < end) {
      await step();
      if (doneAt == null && await page.evaluate('!!window.__runDone')) doneAt = f;
      if (doneAt != null && f >= doneAt + TAIL) break;
      if (doneAt == null && f > MAX_FRAMES) throw new Error(`no medals after ${a['max-minutes']} minutes of video`);
    }
    const music = a.sound && !file ? await page.evaluate('window.__musicLog') : null;
    if (encoder) await encoder.end();
    encoder = null;
    return { frames: f, doneAt, prints: kept, music };
  } finally {
    if (encoder) encoder.kill();
    await context.close().catch(() => {});
  }
}

/**
 * The music of the run as a WAV file: the cues logged by the dry run, played at their times by
 * music.js's engine on an OfflineAudioContext, as the page's engine plays them live (it starts
 * with the first key press and is ticked every 25 ms).
 */
async function renderMusic(log, seconds, file) {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/index.html?nothing`, { waitUntil: 'commit' });
    await page.evaluate(async ([log, seconds]) => {
      const { Engine } = await import('/js/music.js');
      let x = 0x2545f491; // seeded, as the page is
      Math.random = () => {
        x |= 0; x = (x + 0x6d2b79f5) | 0;
        let t = Math.imul(x ^ (x >>> 15), 1 | x);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const RATE = 48000, QUANTUM = 128;
      const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
      let engine = null, lastScene = null;
      const actions = []; // { t (s), seq, fn }
      let seq = 0;
      const at = (t, fn) => actions.push({ t, seq: seq++, fn });
      for (const { t, name, args } of log) {
        const s = t / 1000;
        if (name === 'unlock') {
          at(s, () => {
            if (engine) return;
            engine = new Engine(ctx);
            engine.setMusicLevel(1);
            if (lastScene) engine.scene(lastScene);
            engine.start();
          });
        } else if (name === 'scene') {
          at(s, () => { lastScene = args[0]; engine?.scene(args[0]); });
        } else {
          at(s, () => engine?.[name](...args));
        }
      }
      const first = log.find((e) => e.name === 'unlock');
      if (first) for (let t = first.t / 1000 + 0.025; t < seconds; t += 0.025) at(t, () => engine?.tick());
      actions.sort((p, q) => p.t - q.t || p.seq - q.seq);
      // One suspension per render quantum with something to do, in order.
      const groups = new Map();
      for (const act of actions) {
        const q = Math.max(1, Math.round((act.t * RATE) / QUANTUM));
        if (q * QUANTUM >= ctx.length) continue;
        if (!groups.has(q)) groups.set(q, []);
        groups.get(q).push(act.fn);
      }
      for (const [q, fns] of groups) {
        ctx.suspend((q * QUANTUM) / RATE).then(() => { for (const fn of fns) { try { fn(); } catch (e) { console.error(e); } } ctx.resume(); });
      }
      const buf = await ctx.startRendering();
      // 16-bit PCM WAV.
      const n = buf.length, ch = [buf.getChannelData(0), buf.getChannelData(1)];
      const out = new DataView(new ArrayBuffer(44 + n * 4));
      const str = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
      str(0, 'RIFF'); out.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
      out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 2, true);
      out.setUint32(24, RATE, true); out.setUint32(28, RATE * 4, true); out.setUint16(32, 4, true); out.setUint16(34, 16, true);
      str(36, 'data'); out.setUint32(40, n * 4, true);
      for (let i = 0, o = 44; i < n; i++) for (let c = 0; c < 2; c++, o += 2) out.setInt16(o, Math.max(-1, Math.min(1, ch[c][i])) * 0x7fff, true);
      window.__wav = new Uint8Array(out.buffer);
    }, [log, seconds]);
    const size = await page.evaluate('window.__wav.length');
    const fd = fs.openSync(file, 'w');
    try {
      const CHUNK = 6 * 1024 * 1024;
      for (let o = 0; o < size; o += CHUNK) {
        const b64 = await page.evaluate(([o, n]) => {
          const part = window.__wav.subarray(o, o + n);
          let s = '';
          for (let i = 0; i < part.length; i += 0x8000) s += String.fromCharCode(...part.subarray(i, i + 0x8000));
          return btoa(s);
        }, [o, CHUNK]);
        fs.writeSync(fd, Buffer.from(b64, 'base64'));
      }
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    await page.close().catch(() => {});
  }
}

// ---- main ----
const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ ...(a.browser === 'chrome' ? { channel: 'chrome' } : {}), args: ['--hide-scrollbars', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resolver-parts-'));

try {
  // The run's length, without pictures.
  const dry = await run({ progress: (f) => process.stdout.write(`\r  finding the length: ${fmt(f / FPS)} of video in ${fmt(wall())}   `) });
  const total = dry.frames;
  console.log(`\r  the run is ${fmt(total / FPS)} of video (found in ${fmt(wall())})                 `);

  // The music, from the dry run's cues.
  let wav = null;
  if (a.sound) {
    wav = path.join(tmp, 'music.wav');
    process.stdout.write(`  playing the music (${dry.music.length} cues)...`);
    await renderMusic(dry.music, total / FPS, wav);
    console.log(` done in ${fmt(wall())}`);
  }

  // Slices, rendered in parallel, each checked against the dry run as it goes.
  const jobs = Math.min(JOBS, Math.max(1, Math.floor(total / FPS / 10)));
  const size = Math.ceil(total / jobs);
  const done = new Array(jobs).fill(0);
  const report = () => {
    const sum = done.reduce((x, y) => x + y, 0);
    process.stdout.write(`\r  rendering with ${jobs} page${jobs > 1 ? 's' : ''}: ${Math.round((100 * sum) / total)}% in ${fmt(wall())}   `);
  };
  const parts = Array.from({ length: jobs }, (_, k) => path.join(tmp, `part-${k}.mp4`));
  const slices = await Promise.all(parts.map((file, k) => {
    const from = k * size, to = Math.min(total, (k + 1) * size);
    return run({ from, to: k === jobs - 1 ? null : to, file, prints: dry.prints, progress: (f) => { done[k] = Math.max(0, Math.min(f, to) - from); report(); } });
  }));
  const last = slices[slices.length - 1];
  if (last.frames !== total || last.doneAt !== dry.doneAt) {
    throw new Error(`the last slice ended at frame ${last.frames} (the run at ${last.doneAt}), the dry run at ${total} (${dry.doneAt}): the run is not the same every time`);
  }
  done.fill(size); report();

  // Joined without re-encoding the picture; the music encoded alongside.
  const list = path.join(tmp, 'parts.txt');
  fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  await ffmpeg([
    '-f', 'concat', '-safe', '0', '-i', list, ...(wav ? ['-i', wav] : []),
    '-map', '0:v', ...(wav ? ['-map', '1:a', '-c:a', 'aac', '-b:a', '192k'] : []),
    '-c:v', 'copy', '-movflags', '+faststart', '-t', String(total / FPS), OUT,
  ], 'join the slices');
  const video = total / FPS;
  console.log(`\nSaved ${OUT}: ${W}x${H}, ${FPS} fps, ${fmt(video)}, ${wav ? 'with sound' : 'no sound'}; rendered in ${fmt(wall())} (${(video / wall()).toFixed(1)}x real time)`);
} catch (e) {
  console.error(`\nrecord-video: ${e.message}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  await browser.close().catch(() => {});
  server.close();
}
