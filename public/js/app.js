import { buildModel, StagedResolver, formatScore, formatPlace, formatTimeMs, debugHeader, debugRow, CONTEST_TYPES, MEDALS } from './model.js';
import { loadState, loadSettings } from './storage.js';
import * as music from './music.js';
import * as fx from './fx.js';
import { startRecording, stopRecording, isRecording } from './record.js';
import { revealInfo, revealPace, batchPace, bestScanMs, ROWS_ON_SCREEN, LIFT_MS, CLOCK_STEP_MS, FOCUS_SCROLL_MS } from './pacing.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (teamId, alias) => `${teamId}|${alias}`;
const msSetting = (val, fallback) => {
  const n = Number(val);
  return val !== '' && val != null && Number.isFinite(n) && n >= 0 ? n : fallback;
};

let rawData, model, resolver, settings, storageKey;
let rowH = 48;
let busy = false;
let animGen = 0;
let lastDrawOpts = {};
let autoplay = false;
let resetArmed = 0;
let manualTop = null; // first visible row held (scroll wheel, or after a row moved); null follows the cursor
let wheelAcc = 0;
let selectedPos = null; // position of the reveal (or best score) selected but not yet revealed
let lastPace = null; // pacing of the reveal last selected or shown (see revealPace), for autoplay's pauses
const rowEls = new Map();
let headProbEls = [];
let measureCtx = null;
const medalEls = new Map(); // medal key → its block at the left of the rows
const FONT_KEY = 'icaic-resolver:rowFontScale';
const FONT_MIN = 0.6;
const FONT_MAX = 1.6;
let rowFont = 1; // text size of the rows, as a factor of the default

function setupModel() {
  model = buildModel(rawData, settings);
  resolver = new StagedResolver(model);
  // Debug mode only adds to what is drawn and sound to what is heard, and the reference file's name
  // is only shown in the admin page, so they keep the saved position.
  const { debug, sound, referenceFileName, ...keyed } = settings;
  storageKey = `resolver:${rawData.contestId}:${rawData.fetchedAt}:${rawData.importedAt || ''}:${hash(JSON.stringify(keyed))}`;
  restore();
}

async function init() {
  const state = await loadState();
  settings = state.settings;
  if (!state.data) {
    $('app').classList.add('hidden');
    $('empty').classList.remove('hidden');
    return;
  }
  rawData = state.data;
  setupModel();

  document.title = model.title;
  $('title').textContent = model.title;
  $('subtitle').textContent = model.subtitle || '';
  buildBoard();
  loadRowFont();
  applyDebug();
  music.setEnabled(settings.sound);
  document.fonts?.ready.then(() => { layout(); drawInstant(); });
  // A font that arrives later changes what fits, such as the phase on its one line.
  document.fonts?.addEventListener?.('loadingdone', () => { inkCache.clear(); layout(); drawInstant(busy ? lastDrawOpts : {}); });

  window.addEventListener('resize', () => { layout(); drawInstant(busy ? lastDrawOpts : {}); });
  new ResizeObserver(snapViewport).observe($('viewport'));
  document.addEventListener('keydown', onKey);
  window.addEventListener('wheel', onWheel, { passive: false });
  // Debug mode and sound follow the admin page's toggles without a reload.
  window.addEventListener('storage', () => {
    const saved = loadSettings();
    const debug = Boolean(saved.debug);
    if (debug !== Boolean(settings.debug)) { settings.debug = debug; applyDebug(); }
    settings.sound = Boolean(saved.sound);
    music.setEnabled(settings.sound);
  });
  document.addEventListener('click', (e) => {
    const copy = e.target.closest('button.copy');
    if (copy) onCopy(copy);
    else if (!e.target.closest('a, button') && !spaceOnly()) { music.unlock(); next(); }
  });
}

/** Shows or hides the debug columns (validation score and submission time per task, validation total, total submission time). */
function applyDebug() {
  document.body.classList.toggle('debug', Boolean(settings.debug));
  layout();
  drawInstant(busy ? lastDrawOpts : {});
}

function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && typeof saved.pos === 'number') {
      resolver.setPos(saved.pos);
    }
  } catch { /* ignore */ }
}
function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify(resolver.state)); } catch { /* ignore */ }
}

function buildBoard() {
  const head = $('head');
  head.innerHTML = '';
  const h = (cls, html) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; head.appendChild(d); };
  h('c-medal', '');
  h('c-place', '#');
  h('c-team', `${CONTEST_TYPES[model.contestType].participant}${copyButton('Copy all rows, with the column titles', 'Copy all')}`);
  for (const p of model.problems) h('c-prob', esc(p.alias));
  headProbEls = [...head.querySelectorAll('.c-prob')];
  h('c-valtotal', 'Val total');
  h('c-total', 'Score');
  h('c-time', 'Time');

  const rows = $('rows');
  rows.innerHTML = '';
  rowEls.clear();
  // One block per medal, drawn over the first column down the rows that earn it.
  medalEls.clear();
  for (const m of MEDALS) {
    const el = document.createElement('div');
    el.className = 'medal-block';
    el.style.setProperty('--award', m.color);
    el.innerHTML = `<span>${esc(m.title)}</span>`;
    rows.appendChild(el);
    medalEls.set(m.key, el);
  }
  for (const team of model.teams) {
    const el = document.createElement('div');
    el.className = 'row team-row';
    el.innerHTML = `<div class="c-medal"></div><div class="c-place"></div><div class="c-team"><span class="team-name">${esc(team.name)}</span><span class="badges"></span>${copyButton(`Copy the results of ${team.name}`)}</div>${
      model.problems.map(() => '<div class="c-prob"><span class="m"></span><span class="r mr"></span><span class="s"></span><span class="r sr"></span><span class="r t"></span></div>').join('')}<div class="c-valtotal"></div><div class="c-total"></div><div class="c-time"></div>`;
    el.dataset.team = team.id;
    rows.appendChild(el);
    rowEls.set(team.id, { el, place: el.querySelector('.c-place'), badges: el.querySelector('.badges'), badgeKey: '', total: el.querySelector('.c-total'), valTotal: el.querySelector('.c-valtotal'), time: el.querySelector('.c-time'), probs: [...el.querySelectorAll('.c-prob')] });
  }
}

const COPY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h.5"/></svg>';

/** Debug mode's copy button (hidden otherwise): on a row for its results, in the header for all rows. */
function copyButton(title, label = '') {
  return `<button type="button" class="copy" tabindex="-1" title="${esc(title)}">${COPY_ICON}${label ? `<span>${esc(label)}</span>` : ''}</button>`;
}

/**
 * Copies the results debug mode shows, tab-separated for pasting into a spreadsheet: the row of
 * the button's participant as it stands on the board, or from the header every row in the order
 * of the board, under a line of column titles.
 */
async function onCopy(btn) {
  btn.blur(); // so that Space and Enter keep advancing the steps
  const rows = resolver.view().rows;
  const rowEl = btn.closest('.team-row');
  const row = rowEl && rows.find((r) => String(r.team.id) === rowEl.dataset.team);
  if (rowEl && !row) return;
  const lines = row ? [debugRow(model, row)] : [debugHeader(model), ...rows.map((r) => debugRow(model, r))];
  // Tabs and line breaks would split a cell in two.
  const text = lines.map((cells) => cells.map((c) => String(c).replace(/\s+/g, ' ')).join('\t')).join('\n');
  try {
    await writeClipboard(text);
    toast(row ? `Copied ${row.team.name}` : `Copied ${rows.length} rows`);
    btn.classList.add('copied');
    setTimeout(() => btn.classList.remove('copied'), 1200);
  } catch {
    toast('Could not copy to the clipboard');
  }
}

async function writeClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* fall back below */ }
  }
  // Pages not served over HTTPS (or from localhost) have no Clipboard API.
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('copy failed');
}

let toastTimer = 0;
/** Short message at the bottom of the screen. */
function toast(message) {
  let el = $('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

/**
 * Sets a number as an element's text with every digit in a box of the same width, so that
 * numbers line up down a column and do not shift as they change (Geom has no tabular figures).
 */
function setNum(el, text) {
  if (el.textContent === text) return;
  el.innerHTML = esc(text).replace(/\d/g, '<span class="d">$&</span>');
}

/**
 * Puts the viewport's top edge, where the rows are clipped right under the header's line, on a
 * whole device pixel. On a fraction of one, Chrome draws that edge now a pixel higher, now lower,
 * now blended, as the rows scroll or anything else on the page animates, and the line flickers.
 * The header's height changes with its text, so this follows the viewport's size too.
 */
function snapViewport() {
  const head = $('head');
  head.style.marginBottom = '';
  const dpr = window.devicePixelRatio || 1;
  const edge = $('viewport').getBoundingClientRect().top * dpr;
  head.style.marginBottom = `${Math.max(0, Math.ceil(edge - 0.001) - edge) / dpr}px`;
}

function layout() {
  const vp = $('viewport');
  snapViewport();
  rowH = Math.max(18, Math.floor(vp.clientHeight / ROWS_ON_SCREEN));
  const root = document.documentElement.style;
  root.setProperty('--rowh', `${rowH}px`);

  // Columns: place | team | tasks | total. Sized from the row height, or from the width
  // on narrow screens, and task cells shrink so the team name keeps room.
  const probs = Math.max(1, model.problems.length);
  const main = $('main');
  const mainStyle = getComputedStyle(main);
  const rowPad = 20; // the rows' own padding, left and right
  const w = main.clientWidth - parseFloat(mainStyle.paddingLeft) - parseFloat(mainStyle.paddingRight) - rowPad;
  const u = Math.min(rowH, w / 18);
  root.setProperty('--u', `${u}px`);

  // The rows' text (names, places and scores) is one size: the one asked for (+ and -), or the
  // largest at which the scores still fit their cells with their margins, if that is smaller, so
  // that a bigger text size never leaves the scores smaller than the names.
  const asked = u * 0.46 * rowFont;
  let L = columns(asked, u, w, probs);
  if (!L.fits) {
    let lo = Math.min(asked, u * 0.46 * FONT_MIN), hi = asked;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (columns(mid, u, w, probs).fits) lo = mid; else hi = mid;
    }
    // Never smaller than the smallest text size, where the cells shrink their scores instead.
    L = columns(lo, u, w, probs);
  }
  fittedRowFont = L.fs / (u * 0.46);
  root.setProperty('--rowfont', fittedRowFont);
  root.setProperty('--fs-score', `${L.fsScore}px`);
  root.setProperty('--score-em', L.scoreEm);
  root.setProperty('--score-pad', SCORE_PAD);
  root.setProperty('--ink-right', L.inkRight);
  // The first stage's raw metrics, smaller where the longest would not fit as 100.0000 does.
  root.setProperty('--raw-scale', Math.min(1, L.scoreEm / rawWidthEm()));
  root.setProperty('--boardw', `${Math.min(w, L.medalW + L.place + L.team + L.cellW * probs + L.valTotal + L.total + L.timeTotal) + rowPad}px`);
  root.setProperty('--cellw', `${L.cellW}px`);
  root.setProperty('--cellem', L.em || 1);
  root.setProperty('--rawch', L.rawCh);
  root.setProperty('--timech', L.timeCh);
  root.setProperty('--medalw', `${L.medalW}px`);
  root.setProperty('--cols', `${L.medalW}px ${L.place}px minmax(0, 1fr) repeat(${probs}, ${L.cellW}px)${L.valTotal ? ` ${L.valTotal}px` : ''} ${L.total}px${L.timeTotal ? ` ${L.timeTotal}px` : ''}`);
}

/** The rows' text size as drawn, as a factor of the default: rowFont, or less where it does not fit. */
let fittedRowFont = 1;

/**
 * The columns' widths for the rows' text at `fs` px (u: the row unit, w: the width of the board).
 * Scores (cells and totals) are in that type, with SCORE_PAD of it each side of 100.0000 (scoreEm
 * wide, ink to ink); where a cell cannot hold that, its scores shrink (fsScore) so that the
 * margins stay. The places and the totals take what their text needs, so that the rest goes to
 * the names and the cells.
 */
function columns(fs, u, w, probs) {
  const debug = Boolean(settings.debug);
  const ink = numberInk('100.0000');
  const scoreEm = ink.width;
  const scoreBox = scoreEm + 2 * SCORE_PAD; // in units of the score type
  const place = Math.max(u * 1.1, fs * (numberWidthEm('8'.repeat(String(model.teams.length).length)) + 1.2));
  const total = Math.max(58, fs * scoreBox);
  const cellFits = (scoreBox * fs) / 0.94; // the cell's box is .94 of its column
  const medalW = u * 0.8; // the medal blocks' column, empty until the medals are shown
  const teamMin = Math.max(u * 4, w * 0.2);
  // Debug mode's two columns: the validation total before the score, the total submission time
  // after it, as wide as its title or its text (in .62 of the rows' type), whichever is wider.
  const valTotal = debug ? total : 0;
  const timeTotal = debug ? debugTimeWidth(fs) : 0;
  // Debug cells are wider, for the validation score under the cell's own, the raw value beside
  // each of the two and the submission time after the cell's own: `em` is the width they take, in
  // units of the cell's font size (.31u at the default text size).
  const rawCh = debug ? rawChars() : 0;
  const timeCh = debug ? timeChars() : 0;
  const em = debug ? 8.6 + (rawCh + timeCh) * 0.5 : 0;
  const debugCell = (u * 0.31 * em * fs) / (u * 0.46);
  // Outside debug mode, cells take the width that fits 100.0000 with its margins unless the
  // longest name needs it, and never less than 2.45u while the names can shrink to their minimum.
  const fixed = medalW + place + total + valTotal + timeTotal;
  const names = teamWidth(u, fs);
  const cellWant = debug ? debugCell : Math.min(cellFits, Math.max(u * 2.45, (w - fixed - names) / probs));
  const cellMin = Math.max(u * 1.05, Math.min(cellWant, (w - fixed - teamMin) / probs));
  // The name column is as wide as its longest name and the badges after it, so that no gap opens
  // before the tasks; the task cells widen into what that frees, and the board is centred in
  // whatever is still left over.
  const team = Math.max(teamMin, Math.min(names, w - fixed - cellMin * probs));
  const cellW = Math.max(cellMin, Math.min(debug ? debugCell : u * 3.1, (w - fixed - team) / probs));
  const fsScore = Math.min(fs, (cellW * 0.94) / scoreBox);
  // Whether the cells hold their scores at the rows' size: 100.0000 with its margins, or in debug
  // mode the whole of what a debug cell shows.
  const fits = debug ? cellW >= debugCell - 0.5 : fsScore >= fs - 0.01;
  return { fs, fits, fsScore, scoreEm, inkRight: ink.right, place, total, medalW, valTotal, timeTotal, rawCh, timeCh, em, team, cellW };
}

/** Width of debug mode's total time column, for the rows' text at `fs` px. */
function debugTimeWidth(fs) {
  const head = $('head').querySelector('.c-time');
  measureCtx ||= document.createElement('canvas').getContext('2d');
  const family = getComputedStyle(document.body).fontFamily;
  const headFs = head ? parseFloat(getComputedStyle(head).fontSize) : fs * 0.62;
  measureCtx.font = `600 ${headFs}px ${family}`;
  const title = measureCtx.measureText(head?.textContent || '').width + headFs;
  measureCtx.font = `600 ${fs * 0.62}px ${family}`;
  const text = measureCtx.measureText('00:00:00').width + fs * 0.62;
  return Math.max(title, text);
}

/**
 * Width the name column needs: the longest name with its best-score badges, in the rows' type,
 * and the cell's padding (in debug mode also the copy button).
 */
function teamWidth(u, fs) {
  const first = $('rows').querySelector('.team-name');
  if (!first) return 0;
  const cs = getComputedStyle(first);
  measureCtx ||= document.createElement('canvas').getContext('2d');
  measureCtx.font = `${cs.fontWeight} ${fs}px ${cs.fontFamily}`;
  // Each name with the best-score badges its participant gets in the run (none for most), so that
  // no room is kept behind a long name for badges it never has.
  const badges = new Map();
  for (const s of model.steps) if (s.type === 'best') for (const id of s.teamIds) badges.set(id, (badges.get(id) || 0) + 1);
  const badge = rowH * 0.8 * (110 / 116) + fs * 0.4;
  let widest = u * 3;
  for (const t of model.teams) widest = Math.max(widest, measureCtx.measureText(t.name).width + badge * (badges.get(t.id) || 0));
  return widest + fs * 1.6 + (settings.debug ? fs * 1.6 : 0);
}

/** The margin kept each side of a score in its box, in units of the score type. */
const SCORE_PAD = 0.35;

/**
 * Width of a number as the board draws it (setNum: each digit in a .62em box, which Geom's widest
 * figures overflow a little), in em: the ink of the wider of the score weights (600 in cells,
 * 700 in totals), measured in the page.
 */
function numberWidthEm(text) {
  return numberInk(text).width;
}

/**
 * A number as the board draws it, in em: `width` from the left of its ink to the right, and
 * `right`, how far the ink reaches past the right edge of its last digit's box (where a
 * right-aligned number ends).
 */
const inkCache = new Map();
function numberInk(text) {
  if (inkCache.has(text)) return inkCache.get(text);
  let width = 0, right = 0;
  for (const weight of [600, 700]) {
    const el = document.createElement('span');
    el.style.cssText = `position: absolute; visibility: hidden; white-space: nowrap; font-size: 100px; font-weight: ${weight}`;
    setNum(el, text);
    document.body.appendChild(el);
    const range = document.createRange();
    range.selectNodeContents(el);
    const ink = range.getBoundingClientRect(), box = el.getBoundingClientRect();
    width = Math.max(width, Math.max(ink.right, box.right) - Math.min(ink.left, box.left));
    right = Math.max(right, ink.right - box.right);
    el.remove();
  }
  const ink = { width: width / 100, right: Math.max(0, right / 100) };
  // Kept once the fonts are in: before, it is the fallback font's.
  if (document.fonts?.status === 'loaded') inkCache.set(text, ink);
  return ink;
}

/** Width of the longest raw metric the first stage can show, in em. */
function rawWidthEm() {
  let longest = '';
  for (const team of model.teams) {
    for (const p of model.problems) {
      const raw = team.icaic.val[p.alias]?.raw;
      if (raw != null) { const t = formatScore(raw, true); if (t.length > longest.length) longest = t; }
    }
  }
  return longest ? numberWidthEm(longest) : 1;
}

/** Length of the longest raw score that debug mode can show. */
function rawChars() {
  let n = 1;
  const count = (raw) => { if (raw != null) n = Math.max(n, formatScore(raw, true).length); };
  for (const team of model.teams) {
    for (const p of model.problems) {
      count(team.icaic.val[p.alias]?.raw);
      count(team.icaic.valAll[p.alias]?.raw);
      for (const f of team.icaic.flagged[p.alias]) count(f.raw);
    }
  }
  return n;
}

/** Length of the longest submission time (from the contest start) that debug mode can show in a task cell. */
function timeChars() {
  let n = 1;
  for (const team of model.teams) {
    for (const p of model.problems) {
      for (const f of team.icaic.flagged[p.alias]) n = Math.max(n, formatTimeMs(f.timeMs).length);
    }
  }
  return n;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Renders the board.
 * opts.content – view whose scores are shown (defaults to the current one)
 * opts.order   – view defining vertical positions (defaults to opts.content)
 * opts.places  – view whose place numbers are shown (defaults to opts.content), so new places
 *                appear only once the rows have slid into position
 * opts.newPlaceIds – teams whose place numbers come from opts.content all the same
 * opts.cursorId – team to highlight; opts.selected / opts.flash – cell key to animate;
 * opts.flashAlias – task column to animate for every team; opts.moving – team id
 * opts.lifted   – team ids raised out of the board while the rows sort
 * opts.popIds   – limits opts.flashAlias to these teams (and pops their total when there is no alias)
 * opts.scrollTop – first visible row, overriding the automatic scroll; opts.scrollMs /
 *                  opts.scrollEase – duration and easing of that scroll
 * opts.dirs     – Map of team id → 'up' | 'down' for the rows changing place (tinted and outlined green / red)
 * opts.colAlias – task column to highlight (best score about to be announced); opts.scanId – team
 *                 whose cell in that column is lit while scanning down to the best scorer
 * opts.medalKeys – the medals shown so far while they are awarded one by one (all of them otherwise)
 */
function draw(opts = {}) {
  const sel = selectedReveal();
  if (sel && !Object.keys(opts).length) opts = { cursorId: sel.teamId, selected: keyOf(sel.teamId, sel.alias) };
  const selBest = selectedBest();
  if (selBest && !Object.keys(opts).length) opts = { cursorId: null, colAlias: selBest.alias, scrollTop: 0, scrollMs: 900, scrollEase: 'ease-in-out' };
  lastDrawOpts = opts;
  const cur = resolver.view();
  const content = opts.content || cur;
  const order = opts.order || content;
  const places = opts.places || content;
  const pos = new Map(order.rows.map((r, i) => [r.team.id, i]));
  const placeOf = new Map(places.rows.map((r) => [r.team.id, formatPlace(r)]));
  if (opts.newPlaceIds) for (const r of content.rows) if (opts.newPlaceIds.has(r.team.id)) placeOf.set(r.team.id, formatPlace(r));
  const bestStep = !('cursorId' in opts) && cur.step?.type === 'best' ? cur.step : null;
  const cursorId = 'cursorId' in opts ? opts.cursorId
    : cur.step?.type === 'reveal' ? cur.step.teamId
    : bestStep ? bestStep.teamIds[0] : null;

  // Each medal's block spans the rows that earn it, which stand together in the final order.
  const medalShown = (key) => Boolean(content.medals) && (!opts.medalKeys || opts.medalKeys.has(key));
  const medalBottom = new Map(); // medal → its lowest row, from which its rows light up in turn
  for (const m of MEDALS) {
    const at = medalShown(m.key) ? content.rows.filter((r) => r.medal?.key === m.key).map((r) => pos.get(r.team.id)) : [];
    if (at.length) medalBottom.set(m.key, Math.max(...at));
    const el = medalEls.get(m.key);
    el.classList.toggle('on', at.length > 0);
    if (at.length) {
      const first = Math.min(...at);
      el.style.top = `${first * rowH}px`;
      el.style.height = `${(Math.max(...at) - first + 1) * rowH}px`;
    }
  }

  for (const r of content.rows) {
    const team = r.team;
    const ui = rowEls.get(team.id);
    const i = pos.get(team.id);
    ui.el.style.transform = `translateY(${i * rowH}px)`;
    ui.el.classList.toggle('alt', i % 2 === 1);
    const spotlight = Boolean(bestStep?.teamIds.includes(team.id));
    ui.el.classList.toggle('cursor', team.id === cursorId && !opts.moving && !spotlight);
    ui.el.classList.toggle('spotlight', spotlight);
    drawBadges(ui, r.best || [], spotlight ? bestStep.alias : null);
    ui.el.classList.toggle('moving', team.id === opts.moving);
    ui.el.classList.toggle('lifted', Boolean(opts.lifted?.has(team.id)));
    const dir = opts.dirs?.get(team.id);
    ui.el.classList.toggle('go-up', dir === 'up');
    ui.el.classList.toggle('go-down', dir === 'down');
    ui.el.classList.toggle('unranked', content.phase === 'test' && !r.promoted);
    const medal = r.medal && medalShown(r.medal.key) ? r.medal : null;
    ui.el.classList.toggle('awarded', Boolean(medal));
    for (const m of MEDALS) ui.el.classList.toggle(`medal-${m.key}`, medal?.key === m.key);
    if (medal) {
      ui.el.style.setProperty('--award', medal.color);
      ui.el.style.setProperty('--award-i', medalBottom.get(medal.key) - i);
    } else ui.el.style.removeProperty('--award');

    const placeText = climbPlace?.id === team.id && climbPlace.gen === animGen ? climbPlace.text : placeOf.get(team.id) ?? '';
    if (ui.place.textContent !== placeText) ui.place.textContent = placeText;
    // The total only exists once a team is ranked on its flagged (test) results.
    setNum(ui.total, r.totals ? formatScore(r.totals.score) : '');
    const totalPop = Boolean(opts.popIds?.has(team.id) && !opts.flashAlias && r.totals);
    const totalCls = `c-total${totalPop ? ` flash${popTone(ui.total, opts.popDelta?.get(team.id))}` : ''}`;
    if (ui.total.className !== totalCls) ui.total.className = totalCls;
    const valTotalText = settings.debug ? formatScore(team.icaic.valTotal) : '';
    if (ui.valTotal.textContent !== valTotalText) ui.valTotal.textContent = valTotalText;
    // Debug: the submission time behind the place, the sum of the times shown in the task cells
    // that count.
    const timeText = !settings.debug || !r.totals || !(r.totals.score > 0) ? '' : formatTimeMs(r.totals.timeMs);
    if (ui.time.textContent !== timeText) ui.time.textContent = timeText;
    const timeTip = !timeText ? '' : `Total submission time: the time from the contest start of the tasks that beat the baseline, summed${r.totals.done
      ? '' : ' over the results shown so far'} (${r.totals.timeMs} ms)`;
    if (ui.time.title !== timeTip) ui.time.title = timeTip;

    model.problems.forEach((p, j) => {
      const k = keyOf(team.id, p.alias);
      const c = r.cells[p.alias];
      const cell = ui.probs[j];
      const m = cell.children[0];
      let cls = 'c-prob';
      let main = '';
      if (c.kind === 'pending') { cls += ' pending blank'; main = '?'; }
      else if (c.kind === 'none') { cls += ' blank'; main = '–'; }
      else if (c.kind !== 'hidden') {
        if (c.score == null) { cls += ' blank'; main = '–'; }
        else if (c.kind === 'val-raw') { cls += ' raw'; main = formatScore(c.raw, true); }
        else {
          main = formatScore(c.score);
          // A result that a submission still to be revealed replaces keeps the moving stripes.
          if (c.kind === 'test' && !c.final) cls += ' provisional';
          else if (c.score >= 100) cls += ' solved';
          else if (c.score > 0) { cls += ' partial'; cell.style.setProperty('--pct', Math.round(c.score)); }
          else cls += ' zero';
        }
      }
      if (spotlight && p.alias === bestStep.alias) cls += ' best-cell';
      if (opts.colAlias === p.alias) cls += opts.scanId === team.id ? ' col-hl scan' : ' col-hl';
      if (opts.selected === k) cls += ' selected';
      const popped = !opts.popIds || opts.popIds.has(team.id);
      if (opts.flash === k || (popped && opts.flashAlias === p.alias && c.kind !== 'hidden')) {
        cls += ' flash' + popTone(cell, opts.popDelta?.get(team.id));
      }
      if (cell.className !== cls) cell.className = cls;
      setNum(m, main);
      // Debug: the raw score beside the cell's normalized one, then for a test result the submission
      // time (from the contest start) of the submission it comes from, dimmed when the score is 0 and the
      // time is not counted; and under them the task's validation score among its flagged
      // submissions, those after the freeze included, whatever the stage shows: normalized, then raw.
      const [, mr, s, sr, t] = cell.children;
      const used = settings.debug && c.kind === 'test' && c.timeMs != null ? formatTimeMs(c.timeMs) : '';
      const counted = used && c.score > 0;
      if (t.textContent !== used) t.textContent = used;
      t.classList.toggle('uncounted', Boolean(used) && !counted);
      const v = settings.debug ? team.icaic.valAll[p.alias] : null;
      const shownRaw = settings.debug && (c.kind === 'val' || c.kind === 'test') && c.raw != null ? formatScore(c.raw, true) : '';
      const sub = !settings.debug ? '' : v ? `val ${formatScore(v.norm)}` : 'val –';
      const subRaw = v ? formatScore(v.raw, true) : '';
      if (mr.textContent !== shownRaw) mr.textContent = shownRaw;
      if (s.textContent !== sub) s.textContent = sub;
      if (sr.textContent !== subRaw) sr.textContent = subRaw;
      const tips = [];
      if (shownRaw) tips.push(`${c.kind === 'test' ? 'Test' : 'Validation at the freeze'}: normalized ${main}, raw ${shownRaw}`);
      if (used) tips.push(`Submitted at ${used}${counted ? '' : ' (not counted: the task does not beat the baseline)'}`);
      if (v) tips.push(`Validation, best flagged submission: normalized ${formatScore(v.norm)}, raw ${subRaw}`);
      const tip = tips.join('\n');
      if (cell.title !== tip) cell.title = tip;
    });
  }

  // keep the highlighted row on screen (~70% down), unless the scroll is given
  const { visible, maxScroll } = scrollRange();
  let top = 0;
  const focusId = opts.moving ?? cursorId;
  if ('scrollTop' in opts) top = Math.min(maxScroll, Math.max(0, opts.scrollTop));
  else if (manualTop != null) top = manualTop = Math.min(maxScroll, Math.max(0, manualTop));
  else if (focusId != null && pos.has(focusId)) top = Math.min(maxScroll, Math.max(0, pos.get(focusId) - Math.floor(visible * 0.7)));
  const rowsEl = $('rows');
  rowsEl.style.transitionDuration = opts.scrollMs != null ? `${opts.scrollMs}ms` : '';
  rowsEl.style.transitionTimingFunction = opts.scrollEase || '';
  if (manualTop != null) { rowsEl.style.transitionDuration = '220ms'; rowsEl.style.transitionTimingFunction = 'ease-out'; }
  rowsEl.style.transform = `translateY(${-top * rowH}px)`;

  model.problems.forEach((p, j) => headProbEls[j]?.classList.toggle('col-hl', opts.colAlias === p.alias));
  // While a cell still pulses before its score shows, the header stays on the step before.
  const hold = !!opts.content && opts.content.pos < cur.pos;
  drawClock(cur, hold);
  drawStatus(cur, hold);
  // The music follows the board: how far the resolver has come, whether a reveal or a best score
  // is selected and waiting, and the medals.
  music.scene({
    intensity: music.suspense(resolver.steps, cur.pos),
    finale: Boolean(cur.medals),
    hold: Boolean(opts.selected || selectedReveal() || selectedBest()),
  });
}

/** Row moves between two orders: 'up' or 'down' per team whose position changes. */
function moveDirs(prev, cur) {
  const before = new Map(prev.rows.map((r, i) => [r.team.id, i]));
  const dirs = new Map();
  cur.rows.forEach((r, i) => {
    const a = before.get(r.team.id);
    if (a != null && a !== i) dirs.set(r.team.id, i < a ? 'up' : 'down');
  });
  return dirs;
}

/**
 * The phase shown in the middle of the header, with the data set under it, and the note and
 * the progress of the reveals for the bottom of the screen:
 *  Alphabetical Order → Pre-Scoreboard Freeze: Task A (Unnormalised Validation Set) → … A + B …
 *  (Normalised Validation Set) → the promotion (Normalised Test Set) → After Scoreboard Freeze
 *  (Normalised Test Set) → Final Standings once the last submission is shown → Best Score: Task X while a task's best score is announced; the note
 *  in the bar at the bottom gives the reveals still to come, then that all are revealed, then the
 *  final standings (`final`).
 */
function phaseInfo(cur, hold = false) {
  const { pos } = cur;
  const steps = resolver.steps;
  const tasks = (n) => `${n === 1 ? 'Task' : 'Tasks'} ${model.problems.slice(0, n).map((p) => p.alias).join(' + ')}`;
  if (pos === 0) return { phase: 'Alphabetical Order', set: '', note: '', progress: null };
  const step = steps[pos - 1];
  if (step.type === 'val') {
    return {
      phase: `Pre-Scoreboard Freeze: ${tasks(step.shown)}`,
      set: `${step.raw ? 'Unnormalised' : 'Normalised'} Validation Set`,
      note: '',
      progress: null,
    };
  }
  const set = 'Normalised Test Set';
  const revealsLeft = steps.slice(pos).filter((s) => s.type === 'reveal').length;
  const revealsTotal = steps.filter((s) => s.type === 'reveal').length;
  const progress = revealsTotal ? { done: revealsTotal - revealsLeft, total: revealsTotal } : null;
  const leftNote = revealsLeft ? `<b>${revealsLeft}</b> ${revealsLeft === 1 ? 'reveal' : 'reveals'} left` : '';
  if (step.type === 'promote') {
    return { phase: `Pre-Scoreboard Freeze: ${tasks(model.problems.length)}`, set, note: leftNote, progress };
  }
  // The task whose best score is being announced takes the phase's place in the header.
  const best = selectedBest() || (step.type === 'best' ? step : null);
  const phase = best ? `Best Score: Task ${best.alias}` : revealsLeft || hold ? 'After Scoreboard Freeze' : 'Final Standings';
  let note = leftNote;
  if (step.type === 'medals') note = 'Final Standings';
  else if (!revealsLeft) note = 'All submissions revealed';
  return { phase, set, note, progress, final: step.type === 'medals' };
}

function drawStatus(cur, hold = false) {
  const { phase, set, note, progress, final } = phaseInfo(cur, hold);
  const el = $('phase');
  if (el.textContent !== phase) el.textContent = phase;
  // The phase stays on one line, in a smaller size when it is too long for the header, so the
  // header keeps its height and the board under it its rows.
  el.style.fontSize = '';
  const room = el.parentElement.clientWidth;
  if (el.scrollWidth > room) el.style.fontSize = `${Math.max(0.5, room / el.scrollWidth * 0.97)}em`;
  const setEl = $('dataset');
  if (setEl.textContent !== set) setEl.textContent = set;
  const noteEl = $('phaseNote');
  if (noteEl.innerHTML !== note) noteEl.innerHTML = note;
  // The bar at the bottom fills as the flagged submissions are revealed; it only shows once they
  // are (or, with none flagged, full once there is a note to show in it).
  const bar = $('progress');
  bar.parentElement.classList.toggle('final', Boolean(final));
  bar.classList.toggle('off', !progress && !note);
  if (progress) {
    bar.setAttribute('aria-valuemax', progress.total);
    bar.setAttribute('aria-valuenow', progress.done);
  }
  bar.style.setProperty('--p', progress ? progress.done / progress.total : Number(Boolean(note)));
}

/**
 * Colour and size of a score pop: green when the row's score went up, red when it went down,
 * stronger and bigger the bigger the change (a full task, 100 points, is full strength). Returns the extra class names.
 */
function popTone(el, delta) {
  if (delta == null || !Number.isFinite(delta) || Math.abs(delta) < 1e-9) return '';
  const rel = Math.min(1, Math.sqrt(Math.abs(delta) / 100));
  el.style.setProperty('--pop-a', (0.22 + 0.78 * rel).toFixed(3));
  // Size of the pop: a small change swells a little, a full task's worth balloons.
  el.style.setProperty('--pop-s', (1.25 + 0.75 * rel).toFixed(3));
  return delta > 0 ? ' up' : ' down';
}

/**
 * A row's comparable score: its flagged (test) total once it has one, otherwise the sum of the
 * normalized validation scores shown; null when it has neither (nothing to compare against).
 */
function rowScore(r) {
  if (!r) return null;
  if (r.totals) return r.totals.score;
  let sum = null;
  for (const c of Object.values(r.cells)) if (c.kind === 'val') sum = (sum ?? 0) + (c.score ?? 0);
  return sum;
}

/** Score change per team between two views (null where either side has no comparable score). */
function scoreDeltas(prev, cur) {
  const before = new Map(prev.rows.map((r) => [r.team.id, rowScore(r)]));
  return new Map(cur.rows.map((r) => {
    const a = before.get(r.team.id);
    const b = rowScore(r);
    return [r.team.id, a == null || b == null ? null : b - a];
  }));
}

/** Teams whose place is worse (a higher number) in `cur` than in `prev`. */
function droppedIds(prev, cur) {
  const before = new Map(prev.rows.map((r) => [r.team.id, r.place]));
  return new Set(cur.rows.filter((r) => {
    const a = before.get(r.team.id);
    return a != null && r.place != null && r.place > a;
  }).map((r) => r.team.id));
}

/** Rows that fit on screen and the furthest the board can scroll, in rows. */
function scrollRange() {
  const visible = Math.max(1, Math.floor($('viewport').clientHeight / rowH));
  return { visible, maxScroll: Math.max(0, model.teams.length - visible) };
}

/**
 * Batched stage (a validation task, or the promotion to the flagged standings), in four moves
 * with a short pause between them:
 *  1. scroll from the top to the bottom over the standings as they are;
 *  2. fly back up, each row's new score popping out as the scroll passes it;
 *  3. sort the rows into their new order while scrolling down;
 *  4. scroll back up over the new rankings.
 * A stage that leaves every row in its place ends after the second move. The timings are
 * batchPace()'s.
 */
async function animateBatch(prev, cur, alias, gen) {
  const alive = () => gen === animGen;
  const { visible, maxScroll } = scrollRange();
  const prevPos = new Map(prev.rows.map((r, i) => [r.team.id, i]));
  const lifted = new Set(cur.rows.filter((r, i) => prevPos.get(r.team.id) !== i).map((r) => r.team.id));
  const pace = batchPace(prev.rows.length, maxScroll, lifted.size > 0);
  const PAUSE = pace.pauseMs;
  const base = { cursorId: null };

  // 1. Fly down over the current standings, fast.
  draw({ ...base, content: prev, scrollTop: 0 });
  await sleep(PAUSE);
  if (!alive()) return;
  if (maxScroll > 0) {
    const ms = pace.flyMs;
    music.sweep(ms);
    draw({ ...base, content: prev, scrollTop: maxScroll, scrollMs: ms, scrollEase: 'ease-in-out' });
    await sleep(ms + PAUSE);
    if (!alive()) return;
  }

  // 2. Fly up from the bottom, briskly; rows show their new scores as the scroll
  //    passes them, at irregular intervals so the pops do not tick like a metronome.
  const prevById = new Map(prev.rows.map((r) => [r.team.id, r]));
  const popIds = new Set();
  const n = prev.rows.length;
  const gaps = popGaps(n, pace.popMs);
  const popDelta = scoreDeltas(prev, cur);
  const popAt = [];
  for (let k = 0, t = 0; k < n; t += gaps[k], k++) popAt.push(t);
  // The scroll runs while the popping row can sit just above mid-screen (POP_AT of the way
  // down): from the first row above that line on the bottom screenful to the last one below it
  // on the top screenful.
  const lead = Math.floor(visible * POP_AT);
  const kStart = Math.min(n - 1, Math.max(0, n - 1 - lead - maxScroll));
  const kEnd = Math.min(n - 1, Math.max(kStart, n - 1 - lead));
  const scrollMs = Math.max(1, popAt[kEnd] - popAt[kStart]);
  // The pops keep to the clock, as the scroll does: time spent drawing the board is taken off
  // the wait, and pops that are already due show together, so they never fall behind the scroll.
  const t0 = performance.now();
  for (let k = 0; k < n; k++) {
    const popId = prev.rows[n - 1 - k].team.id;
    popIds.add(popId);
    // A note per row, rising with the board.
    music.pop(n > 1 ? k / (n - 1) : 1, popDelta.get(popId));
    const dueMs = popAt[k] + gaps[k]; // when the next row pops (or, after the last, the move ends)
    // The scroll's first frame is always drawn, so that it starts on time.
    if (k < n - 1 && k !== kStart && performance.now() - t0 >= dueMs) continue;
    const mixed = { ...cur, rows: cur.rows.map((r) => (popIds.has(r.team.id) ? r : prevById.get(r.team.id))) };
    const scrolling = maxScroll > 0 && k >= kStart;
    draw({
      ...base, content: mixed, order: prev, places: prev, popIds, popDelta, flashAlias: alias,
      scrollTop: scrolling ? 0 : maxScroll, scrollMs: scrolling ? scrollMs : null, scrollEase: 'linear',
    });
    await sleep(Math.max(0, dueMs - (performance.now() - t0)));
    if (!alive()) return;
  }
  await sleep(PAUSE);
  if (!alive()) return;

  // 3. Sort while scrolling down, both taking the same time: the rows that change place lift
  //    out, glide to their new positions, and settle back in. Rows going down show their new
  //    place numbers as they lift; the others once they have settled.
  const newPlaceIds = droppedIds(prev, cur);
  const dirs = moveDirs(prev, cur);
  if (lifted.size) {
    // Faster than the glance up in step 4: the eye follows the moving rows, not reads them.
    const ms = pace.sortMs;
    const root = document.documentElement.style;
    // The music sorts with the board: a voice per moving row, gliding from the pitch of its old
    // position to that of its new one.
    const moves = cur.rows.map((r, i) => [prevPos.get(r.team.id), i]).filter(([a, b]) => a != null && a !== b);
    music.sort({ moves, n: cur.rows.length, leadMs: LIFT_MS, ms, ease: SORT_EASE });
    draw({ ...base, content: cur, order: prev, places: prev, newPlaceIds, lifted, dirs, scrollTop: 0 });
    await sleep(LIFT_MS);
    if (!alive()) return;
    const ease = `cubic-bezier(${SORT_EASE.join(', ')})`;
    root.setProperty('--move-ms', `${ms}ms`);
    root.setProperty('--move-ease', ease);
    draw({ ...base, content: cur, places: prev, newPlaceIds, lifted, dirs, scrollTop: maxScroll, scrollMs: ms, scrollEase: ease });
    await sleep(ms);
    root.removeProperty('--move-ms');
    root.removeProperty('--move-ease');
    if (!alive()) return;
    draw({ ...base, content: cur, scrollTop: maxScroll });
    await sleep(PAUSE);
    if (!alive()) return;
  }

  // 4. Back up to the top over the new rankings.
  if (pace.glanceMs) {
    const ms = pace.glanceMs;
    draw({ ...base, content: cur, scrollTop: 0, scrollMs: ms, scrollEase: 'ease-in-out' });
    await sleep(ms);
    if (!alive()) return;
  }
  draw();
}

/** How far down the screen (0 top, 1 bottom) the popping row of a whole-board stage sits. */
const POP_AT = 0.35;

/** Easing of a row overtaking others: none, the row climbs at one steady speed from start to landing. */
const SLOT_EASE = [0, 0, 1, 1];
/** Easing of the rows of a whole-board stage sorting. */
const SORT_EASE = [0.45, 0, 0.25, 1];

/**
 * Fraction of the time a CSS cubic-bezier([x1, y1, x2, y2]) takes to reach `progress` (0–1), so
 * sounds can be timed with the moves.
 */
function bezierTimeAt([x1, y1, x2, y2], progress) {
  const at = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (at(y1, y2, mid) < progress) lo = mid; else hi = mid;
  }
  return at(x1, x2, (lo + hi) / 2);
}

/**
 * Best score on a task, after the press that highlighted its column: a light scans down the column
 * from the top row, slowing as it goes, with the board scrolling along, and stops on the best
 * scorer (the highest on the board when several share it), who is then spotlit.
 */
async function animateBest(act, prev, cur, gen) {
  const alive = () => gen === animGen;
  const { visible, maxScroll } = scrollRange();
  const pos = new Map(cur.rows.map((r, i) => [r.team.id, i]));
  const target = Math.min(...act.teamIds.map((id) => pos.get(id)));
  const topFor = (i) => Math.min(maxScroll, Math.max(0, i - Math.floor(visible / 2)));
  const totalMs = bestScanMs(target);
  // Ease-out: the steps lengthen as the light nears the best scorer.
  const at = (i) => (target ? totalMs * (1 - (1 - i / target) ** 2.2) : 0);
  const base = { content: prev, cursorId: null, colAlias: act.alias };
  // A note for every row the light passes, climbing to the one it stops on.
  music.best({ timesMs: Array.from({ length: target }, (_, i) => at(i)), ms: target ? totalMs : 0 });
  for (let i = 0; i <= target; i++) {
    const gap = i < target ? at(i + 1) - at(i) : 0;
    draw({ ...base, scanId: cur.rows[i].team.id, scrollTop: topFor(i), scrollMs: Math.max(120, gap), scrollEase: 'linear' });
    if (i < target) {
      await sleep(gap);
      if (!alive()) return;
    }
  }
  manualTop = topFor(target);
  draw();
  celebrateBest(act);
}

const centre = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };

/** Whether an element stands inside the board's viewport, where effects on it can be seen. */
function onScreen(el) {
  const v = $('viewport').getBoundingClientRect();
  const { y } = centre(el);
  return y >= v.top && y <= v.bottom;
}

/**
 * The best score lands: gold sparks burst from the best scorers' cells, and the task's badge
 * flies from its column's title down to their names, where it lands with sparks of its own.
 */
function celebrateBest(act) {
  const j = model.problems.findIndex((p) => p.alias === act.alias);
  const head = headProbEls[j];
  for (const id of act.teamIds) {
    const ui = rowEls.get(id);
    const cell = ui.probs[j];
    if (!cell || !onScreen(cell)) continue;
    const c = centre(cell);
    fx.sparks(c.x, c.y);
    const badge = ui.badges.querySelector('.badge.pop');
    if (badge && head) flyBadge(head, badge);
  }
}

/** How long a best score's badge takes to fly from its column's title to the best scorer's name. */
const BADGE_FLY_MS = 800;

function flyBadge(from, badge) {
  const a = centre(from);
  const b = badge.getBoundingClientRect();
  const dx = a.x - (b.left + b.width / 2);
  const dy = a.y - (b.top + b.height / 2);
  // The badge in the row waits, hidden, until its copy lands on it.
  badge.classList.add('incoming');
  const fly = document.createElement('div');
  fly.className = 'badge badge-fly';
  fly.innerHTML = badge.innerHTML;
  Object.assign(fly.style, { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` });
  document.body.appendChild(fly);
  // Up out of the title, spinning, then an arc down onto the name.
  const anim = fly.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(.4) rotate(-30deg)`, opacity: 0 },
    { transform: `translate(${dx * 0.8}px, ${dy * 0.8 - 40}px) scale(2.6) rotate(120deg)`, opacity: 1, offset: 0.3 },
    { transform: 'translate(0, 0) scale(1) rotate(360deg)', opacity: 1 },
  ], { duration: BADGE_FLY_MS, easing: 'cubic-bezier(.4, 0, .25, 1)', fill: 'forwards' });
  anim.onfinish = () => {
    fly.remove();
    badge.classList.remove('incoming');
    badge.classList.add('landed');
    if (badge.isConnected) { const c = centre(badge); fx.sparks(c.x, c.y, { count: 30, speed: 320 }); }
  };
}

/** How long each medal takes to be awarded before the next, from bronze up to gold. */
const MEDAL_STEP_MS = 1100;
const CONFETTI = ['#fde68a', '#fbbf24', '#c9d1dc', '#ffffff', '#d08a4a', '#f7931e', '#859fff'];

/**
 * The medals: the board goes up to the medal places, then bronze, silver and gold are awarded in
 * turn, each group's rows lighting up one after another from its lowest, with sparks running up
 * its block; the golds set off the confetti.
 */
async function animateMedals(cur, gen) {
  const alive = () => gen === animGen;
  music.fanfare();
  const shown = new Set();
  const base = { content: cur, cursorId: null, scrollTop: 0 };
  draw({ ...base, medalKeys: new Set(shown), scrollMs: 900, scrollEase: 'ease-in-out' });
  await sleep(900);
  if (!alive()) return;
  const rowsTop = () => $('rows').getBoundingClientRect().top;
  for (const m of [...MEDALS].reverse()) {
    shown.add(m.key);
    draw({ ...base, medalKeys: new Set(shown) });
    const block = medalEls.get(m.key);
    if (block.classList.contains('on')) {
      // Sparks along the block, in its colour and white.
      const x = centre(block).x;
      const n = Math.max(1, Math.round(block.offsetHeight / rowH));
      for (let k = 0; k < n; k++) {
        fx.sparks(x, rowsTop() + block.offsetTop + (k + 0.5) * rowH, { count: 18, speed: 380, colors: [m.color, '#ffffff'] });
      }
      if (m.key === MEDALS[0].key) {
        // Gold: confetti from both bottom corners, then a rain of it over the board.
        fx.cannon(0, innerHeight, -Math.PI / 3, { colors: CONFETTI });
        fx.cannon(innerWidth, innerHeight, -Math.PI * 2 / 3, { colors: CONFETTI });
        fx.rain(7000, CONFETTI);
      }
    }
    await sleep(MEDAL_STEP_MS);
    if (!alive()) return;
  }
  draw();
}

/**
 * n irregular intervals averaging `avg` ms. Weights are normalized within groups of four, so the
 * rhythm varies (quick bursts, short holds) while the overall pace stays even and the popping
 * row never drifts far from the steady scroll.
 */
function popGaps(n, avg) {
  const gaps = [];
  for (let i = 0; i < n; i += 4) {
    const size = Math.min(4, n - i);
    const w = Array.from({ length: size }, () => 0.3 + Math.random() * 1.4);
    const sum = w.reduce((a, b) => a + b, 0);
    for (const x of w) gaps.push(avg * size * (x / sum));
  }
  return gaps;
}

/** A gold hexagon with the task letter, an inner outline and a star on its top right corner. */
function badgeSvg(alias) {
  return `<svg viewBox="0 0 110 116" aria-hidden="true">`
    + `<polygon class="hex" points="52,12 95.3,37 95.3,87 52,112 8.7,87 8.7,37"/>`
    + `<polygon class="hex-in" points="52,24 84.9,43 84.9,81 52,100 19.1,81 19.1,43"/>`
    + `<text x="52" y="63">${esc(alias)}</text>`
    + `<polygon class="star" points="90.0,1.0 94.4,12.9 107.1,13.4 97.1,21.3 100.6,33.6 90.0,26.5 79.4,33.6 82.9,21.3 72.9,13.4 85.6,12.9"/>`
    + `</svg>`;
}

/**
 * Best-score badges (a gold hexagon with the task letter) next to the team name, one per task, stacking. The badge for the task being
 * announced pops in; badges are only rebuilt when they change so the animation plays once.
 */
function drawBadges(ui, aliases, popAlias) {
  const k = `${aliases.join(',')}|${popAlias ?? ''}`;
  if (ui.badgeKey === k) return;
  ui.badgeKey = k;
  ui.badges.innerHTML = aliases.map((alias) => {
    const p = model.problems.find((x) => x.alias === alias);
    return `<span class="badge${alias === popAlias ? ' pop' : ''}" title="Best score: ${esc(p?.name || alias)}">${badgeSvg(alias)}</span>`;
  }).join('');
}

/**
 * Contest time the board has reached: the freeze until submissions are revealed, then the time of
 * the latest revealed submission, and the end of the contest once the last one is revealed.
 * `over` is set once nothing is left to reveal, when Contest Over takes the clock's place.
 */
function boardTime(cur) {
  const steps = resolver.steps;
  // The reveal the clock has already counted down to counts as reached, before its score shows.
  const reached = clockPos === cur.pos && steps[cur.pos]?.type === 'reveal' ? cur.pos + 1 : cur.pos;
  // Nothing left to reveal: the contest is over, for the best scores and the medals too.
  const over = cur.medals || (!steps.slice(cur.pos).some((s) => s.type === 'reveal')
    && steps.slice(0, cur.pos).some((s) => s.type === 'promote'));
  for (let i = reached - 1; i >= 0; i--) {
    if (steps[i].type !== 'reveal') continue;
    const ms = Math.max(model.freezeMs, steps[i].timeMs);
    return over ? { ms: model.durationMs, over } : { ms };
  }
  return over ? { ms: model.durationMs, over } : { ms: model.freezeMs };
}

// The clock counts from the time it shows to the time the board has reached rather than jumping.
// Before a submission is revealed the board goes to its participant (FOCUS_SCROLL_MS), and then
// the clock counts down to that submission's time (both from pacing.js).
let clockLeft = null; // time left that the clock shows, in ms
let clockTarget = null; // time left it is counting to
let clockDone = Promise.resolve(); // settles when the count to clockTarget is over
let clockAnim = 0;
let clockPos = null; // position of the reveal the clock has counted down to, before it is revealed

/**
 * Countdown clock: full with an hour or more left. Once the last submission is shown it gives
 * way to the words Contest Over. Returns a promise that settles when its count is over (or
 * is replaced by another). With `hold`, while a cell still pulses before its score shows, the
 * clock stays as it is.
 */
function drawClock(cur, hold = false) {
  const box = $('clock');
  if (!Number.isFinite(model.durationMs)) { box.classList.add('hidden'); return Promise.resolve(); }
  box.classList.remove('hidden');
  if (hold) return clockDone;
  const { ms, over } = boardTime(cur);
  box.classList.toggle('final', !!over);
  const target = Math.max(0, model.durationMs - ms);
  const instant = over || clockLeft == null || document.body.classList.contains('no-anim');
  if (!instant && target === clockTarget) return clockDone;
  clockTarget = target;
  const gen = ++clockAnim;
  if (instant || target === clockLeft) { box.classList.remove('ticking'); renderClock(target); return clockDone = Promise.resolve(); }
  return clockDone = (async () => {
    const from = clockLeft;
    const t0 = performance.now();
    box.classList.add('ticking');
    for (;;) {
      const now = await new Promise(requestAnimationFrame);
      if (gen !== clockAnim) return;
      const t = Math.min(1, (now - t0) / CLOCK_STEP_MS);
      renderClock(from + (target - from) * (1 - (1 - t) ** 3));
      if (t >= 1) break;
    }
    box.classList.remove('ticking');
  })();
}

function renderClock(left) {
  const box = $('clock');
  clockLeft = left;
  const frac = Math.min(1, left / 3600000);
  $('clockFace').style.setProperty('--fill', `${(frac * 360).toFixed(2)}deg`);
  const sec = Math.floor(left / 1000);
  setNum($('clockText'), `${Math.floor(sec / 60)} min ${String(sec % 60).padStart(2, '0')} secs`);
  box.style.setProperty('--clock', clockColor(left / 60000));
  box.classList.toggle('urgent', left > 0 && left < 15 * 60000);
}

/** Green with an hour or more left, orange at 30 minutes, red from 15 minutes. */
function clockColor(min) {
  const GREEN = [34, 197, 94], ORANGE = [255, 140, 0], RED = [239, 68, 68];
  const mix = (a, b, t) => a.map((x, i) => Math.round(x + (b[i] - x) * Math.min(1, Math.max(0, t))));
  const c = min >= 30 ? mix(ORANGE, GREEN, (min - 30) / 30) : mix(RED, ORANGE, (min - 15) / 15);
  return `rgb(${c.join(', ')})`;
}

/** Draw without CSS transitions (initial render, resize). */
function drawInstant(opts = {}) {
  document.body.classList.add('no-anim');
  draw(opts);
  void document.body.offsetHeight;
  requestAnimationFrame(() => document.body.classList.remove('no-anim'));
}

/** The reveal step whose participant is selected, waiting for the next press to show its score. */
function selectedReveal() {
  const step = resolver.steps[resolver.state.pos];
  return selectedPos === resolver.state.pos && step?.type === 'reveal' ? step : null;
}

/** The best-score step whose column is highlighted, waiting for the next press to find the best scorer. */
function selectedBest() {
  const step = resolver.steps[resolver.state.pos];
  return selectedPos === resolver.state.pos && step?.type === 'best' ? step : null;
}

/**
 * One step: a whole-board stage (everyone reorders together) or a single flagged submission.
 * A submission takes two presses: the first moves to its participant and then counts the clock
 * down to its time, the second reveals it (see revealPace for its timings).
 * So does a best score: the first highlights the task's column, the second finds the best scorer.
 */
async function next() {
  if (busy || resolver.state.done) return;
  manualTop = null;
  const { pos } = resolver.state;
  const upcoming = resolver.steps[pos];
  const prev = resolver.view();
  let info = null, pace = null, gen;
  if (upcoming?.type === 'reveal') {
    const after = resolver.view(pos + 1);
    info = revealInfo(upcoming, prev, after);
    pace = lastPace = revealPace(info, droppedIds(prev, after).size > 0, msSetting(settings.autoplayMs, 1200));
  }
  if (upcoming?.type === 'reveal' && !selectedReveal()) {
    // The board first goes to the participant and its pulsing cell, then the clock counts down
    // to the submission's time, all on the one press.
    busy = true;
    gen = ++animGen;
    selectedPos = pos;
    const rowsEl = $('rows');
    const before = rowsEl.style.transform;
    draw({ cursorId: upcoming.teamId, selected: keyOf(upcoming.teamId, upcoming.alias), scrollMs: FOCUS_SCROLL_MS, scrollEase: 'ease-in-out' });
    if (rowsEl.style.transform !== before && !document.body.classList.contains('no-anim')) {
      await sleep(FOCUS_SCROLL_MS);
      if (gen !== animGen) return;
    }
    clockPos = pos;
    await drawClock(prev);
    if (gen !== animGen) return;
    busy = false;
    return;
  }
  if (upcoming?.type === 'best' && !selectedBest()) {
    selectedPos = pos;
    draw();
    return;
  }
  selectedPos = null;
  busy = true;
  gen = ++animGen;
  try {
    const act = resolver.next();
    persist();
    const cur = resolver.view();
    if (act.type === 'val' || act.type === 'promote') {
      await animateBatch(prev, cur, act.alias, gen);
    } else if (act.type === 'best') {
      await animateBest(act, prev, cur, gen);
    } else if (act.type === 'reveal') {
      await animateReveal(act, prev, cur, gen, info, pace);
    } else if (act.type === 'medals') {
      await animateMedals(cur, gen);
    } else {
      draw();
    }
  } finally {
    if (gen === animGen) busy = false;
  }
}

/**
 * A flagged submission's score, and its participant's climb when it overtakes anyone. `info` is
 * what the step does to the board (revealInfo) and `pace` how long each part takes (revealPace):
 * the same for every reveal but for the climb, which takes longer the further it goes.
 */
async function animateReveal(act, prev, cur, gen, info, pace) {
  const k = keyOf(act.teamId, act.alias);
  const { rows, delta } = info;
  const popDelta = new Map([[act.teamId, delta]]);
  // Rows going down (those overtaken) take their new place numbers first, then slide down.
  const newPlaceIds = droppedIds(prev, cur);
  // The row climbs at the same steady speed whatever the jump, so the further it goes, the
  // longer it takes.
  const ms = pace.moveMs;
  // The cell goes on pulsing a moment before the score pops out, the same for every reveal.
  if (pace.suspenseMs) {
    draw({ content: prev, cursorId: act.teamId, selected: k });
    await sleep(pace.suspenseMs);
    if (gen !== animGen) return;
  }
  // The music is told the whole step at once, so that its run-up ends as the row lands: a
  // note for every row overtaken, and everything bigger the further the jump.
  music.reveal({
    delta, rows, up: info.up, n: info.n, top: info.to === 0,
    leadMs: pace.scoreMs + pace.placesMs, moveMs: ms,
    timesMs: Array.from({ length: rows }, (_, i) => ms * bezierTimeAt(SLOT_EASE, (i + 0.5) / rows)),
  });
  const shown = { cursorId: act.teamId, flash: k, popDelta };
  draw({ ...shown, content: cur, order: prev, places: prev });
  if (rows) {
    await sleep(pace.scoreMs); // the new score on its own, before anything moves
    if (gen !== animGen) return;
    if (pace.placesMs) {
      draw({ ...shown, content: cur, order: prev, places: prev, newPlaceIds });
      await sleep(pace.placesMs);
      if (gen !== animGen) return;
    }
    const root = document.documentElement.style;
    const ease = 'linear';
    root.setProperty('--move-ms', `${ms}ms`);
    root.setProperty('--move-ease', ease);
    draw({ ...shown, content: cur, places: prev, newPlaceIds, moving: act.teamId, scrollMs: ms, scrollEase: ease });
    countPlace(act.teamId, prev, cur, rows, ms, gen);
    await sleep(ms + pace.settleMs);
    root.removeProperty('--move-ms');
    root.removeProperty('--move-ease');
    climbPlace = null;
    dropPlaceGhost(gen === animGen);
    if (gen !== animGen) return;
    // Stay on the moved row until the next step, rather than scrolling on to the next one.
    manualTop = currentTop();
  } else {
    await sleep(pace.settleMs);
    if (gen !== animGen) return;
  }
  // The score's pop plays to its end, however quick the step was.
  draw(shown);
}

/**
 * The place number of a row on the move counts down (or up) with it: it changes each time the row
 * passes another, as the music's notes do, and reads its new place as it lands. `climbPlace` is
 * the number shown meanwhile, which draw() keeps to while that animation is the current one.
 */
let climbPlace = null;
function countPlace(teamId, prev, cur, rows, ms, gen) {
  const before = prev.rows.find((r) => r.team.id === teamId);
  const after = cur.rows.find((r) => r.team.id === teamId);
  if (before?.place == null || after?.place == null) return;
  const el = rowEls.get(teamId).place;
  climbPlace = { id: teamId, gen, text: formatPlace(before) };
  showPlaceGhost(teamId, formatPlace(before));
  for (let i = 0; i < rows; i++) {
    const text = i === rows - 1 ? formatPlace(after)
      : String(Math.round(before.place + (after.place - before.place) * (i + 1) / rows));
    setTimeout(() => {
      if (gen !== animGen || climbPlace?.id !== teamId) return;
      climbPlace.text = text;
      if (el.textContent !== text) el.textContent = text;
    }, ms * bezierTimeAt(SLOT_EASE, (i + 0.5) / rows));
  }
}

/**
 * The place a row climbs from stays beside it: a copy of the number slides out to the left of the
 * one counting down, into the medals' column, and fades away once the row has landed.
 */
let placeGhost = null;
function showPlaceGhost(teamId, text) {
  dropPlaceGhost(false);
  const { el: row, place } = rowEls.get(teamId);
  const medal = row.querySelector('.c-medal');
  const g = document.createElement('div');
  g.className = 'place-ghost';
  g.textContent = text;
  g.style.left = `${place.offsetLeft}px`;
  g.style.width = `${place.offsetWidth}px`;
  row.appendChild(g);
  placeGhost = g;
  // Over to the middle of the medals' column, from the place's own.
  const dx = medal.offsetLeft + medal.offsetWidth / 2 - (place.offsetLeft + place.offsetWidth / 2);
  g.getBoundingClientRect(); // the copy starts on the number itself
  g.style.transform = `translateX(${dx}px)`;
  g.classList.add('out');
}
function dropPlaceGhost(fade) {
  const g = placeGhost;
  if (!g) return;
  placeGhost = null;
  if (!fade) { g.remove(); return; }
  g.classList.add('gone');
  setTimeout(() => g.remove(), 500);
}

function fastForward() {
  if (busy || resolver.state.done) return;
  if (!resolver.fastForward()) return;
  fx.clear();
  manualTop = null;
  persist();
  draw();
}

function undo() {
  if (busy) return;
  if (selectedReveal() || selectedBest() || clockPos === resolver.state.pos) {
    selectedPos = clockPos = null; manualTop = null; draw(); return;
  }
  if (resolver.undo()) { fx.clear(); clockPos = null; manualTop = null; persist(); draw(); }
}

/** How long the board stays still at the end, once the medals' confetti has left the screen. */
const END_HOLD_MS = 1000;

/**
 * V: records the run as a video, from where the resolver stands to the medals on autoplay, with
 * the music when the sound is on; V again stops it early. Nothing is drawn on the board to show
 * that it records, since that would be recorded too: the tab's title says so instead.
 */
async function toggleRecording() {
  if (isRecording()) { stopRecording(); return; }
  try {
    await startRecording({
      audio: music.audioStream(),
      name: [model.title, model.subtitle].filter(Boolean).join(' ').replace(/[^\p{L}\p{N}]+/gu, '-'),
      onStop: (file, err) => { document.title = model.title; toast(file ? `Saved ${file}` : `Cannot record: ${err.message}`); },
    });
  } catch (err) {
    if (err.name !== 'NotAllowedError') toast(`Cannot record: ${err.message}`);
    return;
  }
  document.title = `● REC ${model.title}`;
  await sleep(1000); // a moment of the board as it stands before it moves
  if (!autoplay && !resolver.state.done) setAutoplay(true);
}

let autoplayGen = 0;
async function setAutoplay(on) {
  autoplay = on;
  const gen = ++autoplayGen;
  draw(busy ? lastDrawOpts : {});
  while (autoplay && gen === autoplayGen && !resolver.state.done) {
    // Autoplay goes on through the best scores (a pause on each highlighted column, then its
    // scan) and into the medals.
    if (!busy) await next();
    if (!autoplay || gen !== autoplayGen) break;
    await sleep(autoplayPause());
  }
  if (resolver.state.done && autoplay) { autoplay = false; draw(); }
  if (!resolver.state.done) return;
  // The run ends once the medals' confetti has left the screen completely, and the board has
  // stood still a moment: a recording stops there, and the event tells the headless render
  // (scripts/record-video.js) the same moment.
  while (fx.active() && gen === autoplayGen) await sleep(100);
  await sleep(END_HOLD_MS);
  if (gen !== autoplayGen || !resolver.state.done) return;
  dispatchEvent(new CustomEvent('resolver:run-done'));
  if (isRecording()) stopRecording();
}

/**
 * Autoplay's pause before the next step: the full one on a participant whose score is about to be
 * revealed and after a whole-board stage, a shorter one after a reveal that changed little.
 */
function autoplayPause() {
  const full = msSetting(settings.autoplayMs, 1200);
  if (selectedReveal()) return full;
  if (resolver.steps[resolver.state.pos - 1]?.type !== 'reveal' || !lastPace) return full;
  return lastPace.gapMs;
}

/** By hand, the best scores and the medals that follow them only advance on Space (autoplay runs through them). */
function spaceOnly() {
  const { pos } = resolver.state;
  const nextType = resolver.steps[pos]?.type;
  return nextType === 'best' || (nextType === 'medals' && resolver.steps[pos - 1]?.type === 'best');
}

/**
 * Scroll wheel: moves the board up or down by whole rows, so the audience can look over the
 * standings between steps. Ignored while a step is animating; the next step returns to following
 * the cursor.
 */
function onWheel(e) {
  if (e.ctrlKey) return; // leave pinch / browser zoom alone
  e.preventDefault();
  if (busy) return;
  const { maxScroll } = scrollRange();
  if (maxScroll <= 0) return;
  const px = e.deltaMode === 1 ? e.deltaY * rowH : e.deltaMode === 2 ? e.deltaY * $('viewport').clientHeight : e.deltaY;
  if (Math.sign(px) !== Math.sign(wheelAcc)) wheelAcc = 0;
  wheelAcc += px;
  const rows = Math.trunc(wheelAcc / rowH);
  if (!rows) return;
  wheelAcc -= rows * rowH;
  if (manualTop == null) manualTop = currentTop();
  const top = Math.min(maxScroll, Math.max(0, manualTop + rows));
  if (top === manualTop) { wheelAcc = 0; return; }
  manualTop = top;
  draw();
}

/** First visible row as currently drawn. */
function currentTop() {
  const m = /translateY\((-?[\d.]+)px\)/.exec($('rows').style.transform);
  return m ? Math.round(-Number(m[1]) / rowH) : 0;
}

/** Restores the rows' text size saved by the + and - keys. */
function loadRowFont() {
  const n = Number(localStorage.getItem(FONT_KEY));
  rowFont = Number.isFinite(n) && n > 0 ? Math.min(FONT_MAX, Math.max(FONT_MIN, n)) : 1;
  document.documentElement.style.setProperty('--rowfont', rowFont);
}

/** Makes the rows' text bigger (+1) or smaller (-1) by a tenth, or back to the default (0). */
function stepRowFont(dir) {
  const next = dir === 0 ? 1 : Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round((rowFont + dir * 0.1) * 10) / 10));
  if (next !== rowFont) {
    rowFont = next;
    document.documentElement.style.setProperty('--rowfont', rowFont);
    layout(); // the name column follows the size of its text
    try { localStorage.setItem(FONT_KEY, String(rowFont)); } catch { /* ignore */ }
  }
  // Past what fits, the rows' text stops growing (layout): say so.
  const fits = Math.round(fittedRowFont * 100);
  toast(`Text size ${Math.round(rowFont * 100)}%${fits < Math.round(rowFont * 100) ? ` (${fits}% fits)` : ''}`);
}

const SOUND_LABELS = { all: 'Music and sound effects', fx: 'Sound effects only', off: 'Sound off' };

function onKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  music.unlock();
  if (k === 'm' || k === 'M') { toast(music.isEnabled() ? SOUND_LABELS[music.cycleSoundMode()] : 'Sound is off: turn it on in the admin page'); return; }
  if (k === '+' || k === '=') { e.preventDefault(); stepRowFont(1); return; }
  if (k === '-' || k === '_') { e.preventDefault(); stepRowFont(-1); return; }
  if (k === '0') { e.preventDefault(); stepRowFont(0); return; }
  if (k === ' ') { e.preventDefault(); next(); }
  else if (k === 'Enter' || k === 'ArrowRight' || k === 'PageDown' || k === 'ArrowDown') { e.preventDefault(); if (!spaceOnly()) next(); }
  else if (k === 'ArrowLeft' || k === 'Backspace' || k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); undo(); }
  else if (k === 'a' || k === 'A') setAutoplay(!autoplay);
  else if (k === 'f' || k === 'F') fastForward();
  else if (k === 'v' || k === 'V') toggleRecording();
  else if (k === 'Escape') { if (autoplay) setAutoplay(false); }
  else if (k === 'r' || k === 'R') {
    if (Date.now() - resetArmed < 2000) {
      resetArmed = 0;
      animGen++;
      dropPlaceGhost(false);
      busy = false;
      autoplay = false;
      autoplayGen++;
      music.cancel();
      fx.clear();
      resolver.reset();
      manualTop = null;
      selectedPos = clockPos = null;
      persist();
      draw();
    } else resetArmed = Date.now();
  }
}

init().catch((e) => {
  document.body.innerHTML = `<div class="empty"><h1>Failed to load</h1><p>${esc(e.message)}</p></div>`;
});
