import { buildModel, StagedResolver, formatScore } from './model.js';
import { loadState } from './storage.js';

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
const rowEls = new Map();

function setupModel() {
  model = buildModel(rawData, settings);
  resolver = new StagedResolver(model);
  storageKey = `resolver:${rawData.contestId}:${rawData.fetchedAt}:${rawData.importedAt || ''}:${hash(JSON.stringify(settings))}`;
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
  layout();
  drawInstant();
  document.fonts?.ready.then(() => { layout(); drawInstant(); });

  window.addEventListener('resize', () => { layout(); drawInstant(busy ? lastDrawOpts : {}); });
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', (e) => { if (!e.target.closest('a, button') && !spaceOnly()) next(); });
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
      if (resolver.state.pos > 0) toast('Restored resolver progress (press R twice to restart)');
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
  h('c-place', '#');
  h('c-team', 'Team');
  for (const p of model.problems) {
    const name = p.name && p.name !== p.alias ? `<small>${esc(p.name)}</small>` : '';
    h('c-prob', `${esc(p.alias)}${name}`);
  }
  h('c-total', 'Score');

  const rows = $('rows');
  rows.innerHTML = '';
  rowEls.clear();
  for (const team of model.teams) {
    const el = document.createElement('div');
    el.className = 'row team-row';
    el.innerHTML = `<div class="c-place"></div><div class="c-team"><span class="team-name">${esc(team.name)}</span><span class="badges"></span></div>${
      model.problems.map(() => '<div class="c-prob"><span class="m"></span><span class="s"></span><i class="fill"></i></div>').join('')}<div class="c-total"></div>`;
    rows.appendChild(el);
    rowEls.set(team.id, { el, place: el.children[0], badges: el.querySelector('.badges'), badgeKey: '', total: el.querySelector('.c-total'), probs: [...el.querySelectorAll('.c-prob')] });
  }
}

function layout() {
  const vp = $('viewport');
  const n = Math.max(4, Number(settings.rowsOnScreen) || 16);
  rowH = Math.max(18, Math.floor(vp.clientHeight / n));
  const root = document.documentElement.style;
  root.setProperty('--rowh', `${rowH}px`);

  // Columns: place | team | tasks | total. Sized from the row height, or from the width
  // on narrow screens, and task cells shrink so the team name keeps room.
  const probs = Math.max(1, model.problems.length);
  const w = vp.clientWidth;
  const u = Math.min(rowH, w / 18);
  const place = u * 1.4;
  const total = Math.max(58, u * 2.6);
  const teamMin = Math.max(u * 4, w * 0.24);
  const cellW = Math.max(u * 1.05, Math.min(u * 1.45, (w - place - total - teamMin) / probs));
  root.setProperty('--u', `${u}px`);
  root.setProperty('--cellw', `${cellW}px`);
  root.setProperty('--cols', `${place}px minmax(0, 1fr) repeat(${probs}, ${cellW}px) ${total}px`);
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
 * opts.cursorId – team to highlight; opts.selected / opts.flash – cell key to animate;
 * opts.flashAlias – task column to animate for every team; opts.moving – team id
 */
function draw(opts = {}) {
  lastDrawOpts = opts;
  const cur = resolver.view();
  const content = opts.content || cur;
  const order = opts.order || content;
  const places = opts.places || content;
  const pos = new Map(order.rows.map((r, i) => [r.team.id, i]));
  const placeOf = new Map(places.rows.map((r) => [r.team.id, r.place]));
  const bestStep = !('cursorId' in opts) && cur.step?.type === 'best' ? cur.step : null;
  const cursorId = 'cursorId' in opts ? opts.cursorId
    : cur.step?.type === 'reveal' ? cur.step.teamId
    : bestStep ? bestStep.teamIds[0] : null;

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
    ui.el.classList.toggle('unranked', content.phase === 'test' && !r.promoted);
    const medal = content.medals ? r.medal : null;
    ui.el.classList.toggle('awarded', Boolean(medal));
    if (medal) ui.el.style.setProperty('--award', medal.color); else ui.el.style.removeProperty('--award');

    const shownPlace = placeOf.get(team.id);
    const placeText = shownPlace == null ? '' : String(shownPlace);
    if (ui.place.textContent !== placeText) ui.place.textContent = placeText;
    // The total only exists once a team is ranked on its flagged (test) results.
    ui.total.textContent = r.totals ? formatScore(r.totals.score) : '';

    model.problems.forEach((p, j) => {
      const k = keyOf(team.id, p.alias);
      const c = r.cells[p.alias];
      const cell = ui.probs[j];
      const m = cell.children[0];
      let cls = 'c-prob';
      let main = '';
      if (c.kind === 'pending') { cls += ' pending'; main = '?'; }
      else if (c.kind === 'none') main = '–';
      else if (c.kind !== 'hidden') {
        if (c.score == null) main = '–';
        else if (c.kind === 'val-raw') { cls += ' raw'; main = formatScore(c.raw, true); }
        else {
          main = formatScore(c.score);
          if (c.score >= 100) cls += ' solved';
          else if (c.score > 0) { cls += ' partial'; cell.style.setProperty('--pct', Math.round(c.score)); }
          else cls += ' zero';
        }
      }
      if (spotlight && p.alias === bestStep.alias) cls += ' best-cell';
      if (opts.selected === k) cls += ' selected';
      if (opts.flash === k || (opts.flashAlias === p.alias && c.kind !== 'hidden')) cls += ' flash';
      if (cell.className !== cls) cell.className = cls;
      if (m.textContent !== main) m.textContent = main;
    });
  }

  // keep the highlighted row on screen (~70% down)
  const visible = Math.max(1, Math.floor($('viewport').clientHeight / rowH));
  const maxScroll = Math.max(0, model.teams.length - visible);
  let top = 0;
  const focusId = opts.moving ?? cursorId;
  if (focusId != null && pos.has(focusId)) top = Math.min(maxScroll, Math.max(0, pos.get(focusId) - Math.floor(visible * 0.7)));
  $('rows').style.transform = `translateY(${-top * rowH}px)`;

  const steps = resolver.steps;
  $('bar').style.width = `${steps.length ? (cur.pos / steps.length) * 100 : 100}%`;

  drawClock(cur);
}

/**
 * Best-score badges (★ and the task letter) next to the team name, one per task, stacking. The badge for the task being
 * announced pops in; badges are only rebuilt when they change so the animation plays once.
 */
function drawBadges(ui, aliases, popAlias) {
  const k = `${aliases.join(',')}|${popAlias ?? ''}`;
  if (ui.badgeKey === k) return;
  ui.badgeKey = k;
  ui.badges.innerHTML = aliases.map((alias) => {
    const p = model.problems.find((x) => x.alias === alias);
    return `<span class="badge${alias === popAlias ? ' pop' : ''}" title="Best score: ${esc(p?.name || alias)}"><b>★</b>${esc(alias)}</span>`;
  }).join('');
}

/**
 * Contest time the board has reached: the freeze until submissions are revealed, then the time of
 * the latest revealed submission, and the end of the contest once the final standings are shown.
 */
function boardTimeMs(cur) {
  if (cur.medals) return model.durationMs;
  for (let i = cur.pos - 1; i >= 0; i--) {
    const s = resolver.steps[i];
    if (s.type === 'reveal') return Math.max(model.freezeMs, s.timeMs);
  }
  return model.freezeMs;
}

/** Countdown clock: full with an hour or more left, empty at the end of the contest. */
function drawClock(cur) {
  const box = $('clock');
  if (!Number.isFinite(model.durationMs)) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const left = Math.max(0, model.durationMs - boardTimeMs(cur));
  const frac = Math.min(1, left / 3600000);
  $('clockFace').style.setProperty('--fill', `${(frac * 360).toFixed(2)}deg`);
  const sec = Math.floor(left / 1000);
  $('clockText').textContent = `${Math.floor(sec / 60)} min ${String(sec % 60).padStart(2, '0')} secs`;
}

/** Draw without CSS transitions (initial render, resize). */
function drawInstant(opts = {}) {
  document.body.classList.add('no-anim');
  draw(opts);
  void document.body.offsetHeight;
  requestAnimationFrame(() => document.body.classList.remove('no-anim'));
}

/** One step: a whole-board stage (everyone reorders together) or a single flagged submission. */
async function next() {
  if (busy || resolver.state.done) return;
  busy = true;
  const gen = ++animGen;
  try {
    const prev = resolver.view();
    const act = resolver.next();
    persist();
    const cur = resolver.view();
    const delay = msSetting(settings.revealDelayMs, 900);
    if (act.type === 'val' || act.type === 'promote') {
      // New scores appear first, then every row slides to its new position at once.
      draw({ content: cur, order: prev, places: prev, cursorId: null, flashAlias: act.alias });
      const moved = cur.rows.some((r, i) => prev.rows[i].team.id !== r.team.id);
      if (moved) {
        await sleep(delay);
        if (gen !== animGen) return;
        draw({ content: cur, places: prev, cursorId: null });
        await sleep(1100);
      } else {
        await sleep(350);
      }
      if (gen !== animGen) return;
      draw();
    } else if (act.type === 'reveal') {
      const k = keyOf(act.teamId, act.alias);
      draw({ content: prev, cursorId: act.teamId, selected: k });
      await sleep(delay);
      if (gen !== animGen) return;
      draw({ content: cur, order: prev, places: prev, cursorId: act.teamId, flash: k });
      const from = prev.rows.findIndex((r) => r.team.id === act.teamId);
      const to = cur.rows.findIndex((r) => r.team.id === act.teamId);
      if (from !== to) {
        await sleep(550);
        if (gen !== animGen) return;
        draw({ content: cur, places: prev, cursorId: act.teamId, moving: act.teamId });
        await sleep(1100);
      } else {
        await sleep(350);
      }
      if (gen !== animGen) return;
      draw();
    } else {
      draw();
    }
  } finally {
    if (gen === animGen) busy = false;
  }
}

function fastForward() {
  if (busy || resolver.state.done) return;
  const act = resolver.fastForward();
  if (!act) { toast('Nothing left to skip: use Space'); return; }
  persist();
  draw();
  toast(act.type === 'promote' ? 'Skipped to the flagged standings' : 'Skipped the remaining reveals');
}

function undo() {
  if (busy) return;
  if (resolver.undo()) { persist(); draw(); }
  else toast('Nothing to undo');
}

let autoplayGen = 0;
async function setAutoplay(on) {
  autoplay = on;
  const gen = ++autoplayGen;
  draw(busy ? lastDrawOpts : {});
  while (autoplay && gen === autoplayGen && !resolver.state.done) {
    if (!busy && spaceOnly()) {
      autoplay = false;
      draw();
      toast(resolver.steps[resolver.state.pos].type === 'best' ? 'Press Space to reveal the best scores' : 'Press Space to reveal the medals');
      break;
    }
    if (!busy) await next();
    if (!autoplay || gen !== autoplayGen) break;
    await sleep(msSetting(settings.autoplayMs, 1200));
  }
  if (resolver.state.done && autoplay) { autoplay = false; draw(); }
}

/** The best scores and the medals that follow them only advance on Space. */
function spaceOnly() {
  const { pos } = resolver.state;
  const nextType = resolver.steps[pos]?.type;
  return nextType === 'best' || (nextType === 'medals' && resolver.steps[pos - 1]?.type === 'best');
}

function onKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (k === ' ') { e.preventDefault(); next(); }
  else if (k === 'Enter' || k === 'ArrowRight' || k === 'PageDown' || k === 'ArrowDown') { e.preventDefault(); if (!spaceOnly()) next(); }
  else if (k === 'ArrowLeft' || k === 'Backspace' || k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); undo(); }
  else if (k === 'a' || k === 'A') setAutoplay(!autoplay);
  else if (k === 'f' || k === 'F') fastForward();
  else if (k === 'Escape') { if (autoplay) setAutoplay(false); }
  else if (k === 'r' || k === 'R') {
    if (Date.now() - resetArmed < 2000) {
      resetArmed = 0;
      animGen++;
      busy = false;
      autoplay = false;
      autoplayGen++;
      resolver.reset();
      persist();
      draw();
      toast('Restarted');
    } else { resetArmed = Date.now(); toast('Press R again to restart'); }
  }
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2200);
}

init().catch((e) => {
  document.body.innerHTML = `<div class="empty"><h1>Failed to load</h1><p>${esc(e.message)}</p></div>`;
});
