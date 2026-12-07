import { buildModel, rank, sortRanking, normalizeScoreSort, parseStartingScore, cellView, Resolver, awardForPlace, countPendingCells, formatScore, formatMinutes, formatTimeMs } from './model.js';
import { loadState, saveSettings } from './storage.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (teamId, alias) => `${teamId}|${alias}`;
const msSetting = (val, fallback) => {
  const n = Number(val);
  return val !== '' && val != null && Number.isFinite(n) && n >= 0 ? n : fallback;
};

let rawData, model, resolver, settings, storageKey;
let sortOrder = 'desc';
let rowH = 48;
let busy = false;
let animGen = 0;
let lastDrawOpts = {};
let autoplay = false;
let overlayAct = null;
let totalPending = 0;
let podiumPlaces = [];
let resetArmed = 0;
const rowEls = new Map();

function setupModel() {
  model = buildModel(rawData, settings);
  resolver = new Resolver(model);
  sortOrder = normalizeScoreSort(settings.scoreSort);
  totalPending = countPendingCells(model);
  const progressSettings = model.mode === 'score'
    ? settings
    : (({ scoreSort: _ignoredSort, startingScore: _ignoredStart, ...rest }) => rest)(settings);
  storageKey = `resolver:${rawData.contestId}:${rawData.fetchedAt}:${rawData.importedAt || ''}:${hash(JSON.stringify(progressSettings))}`;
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
  document.addEventListener('click', (e) => { if (!e.target.closest('a, button')) next(); });
}

function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && saved.revealed) {
      resolver.state = saved;
      if (saved.cursor != null || saved.done) toast('Restored resolver progress (press R twice to restart)');
    }
  } catch { /* ignore */ }
}
function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify(resolver.state)); } catch { /* ignore */ }
}

function showTotalsPen() {
  return model.mode === 'icpc' || model.mode === 'icaic' || model.settings.scoreTiebreak === 'lastImprovement';
}

function buildBoard() {
  $('app').classList.toggle('mode-icaic', model.mode === 'icaic');
  // Ordered award places for the podium sidebar (capped so the list stays readable); none without awards.
  const placeSet = new Set();
  for (const a of model.awards) {
    for (let p = a.from; p <= a.to && p <= model.teams.length && placeSet.size < 10; p++) placeSet.add(p);
  }
  podiumPlaces = [...placeSet].sort((a, b) => a - b);
  $('podiumBox').classList.toggle('hidden', podiumPlaces.length === 0);
  $('podiumMeta').textContent = podiumPlaces.length ? `Top ${podiumPlaces.length}` : '';
  $('podium').style.setProperty('--slot-h', `${Math.min(5.2, 34 / Math.max(podiumPlaces.length, 1))}vh`);

  const head = $('head');
  head.innerHTML = '';
  const h = (cls, html) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; head.appendChild(d); };
  const totalLabel = model.mode === 'icpc' ? 'Solved' : 'Score';
  h('c-place', '#');
  h('c-team', 'Team');
  h('c-total', `<button type="button" id="sortScoreBtn" class="sort-btn" title="Toggle sort order (S)"><span>${totalLabel}</span><span class="sort-arrow" aria-hidden="true"></span></button>`);
  $('sortScoreBtn').addEventListener('click', toggleSortOrder);
  updateSortButton();
  h('c-pen', showTotalsPen() ? (model.mode === 'score' ? 'Last' : 'Time') : '');
  for (const p of model.problems) {
    const name = p.name && p.name !== p.alias ? `<small>${esc(p.name)}</small>` : '';
    h('c-prob', `${esc(p.alias)}${name}`);
  }

  const rows = $('rows');
  rows.innerHTML = '';
  rowEls.clear();
  for (const team of model.teams) {
    const el = document.createElement('div');
    el.className = 'row team-row';
    el.innerHTML = `<div class="c-place"></div><div class="c-team">${flagHtml(team)}<span class="team-name">${esc(team.name)}</span></div><div class="c-total"></div><div class="c-pen"></div>${
      model.problems.map(() => '<div class="c-prob"><span class="m"></span><span class="s"></span><i class="fill"></i></div>').join('')}`;
    rows.appendChild(el);
    rowEls.set(team.id, { el, place: el.children[0], total: el.children[2], pen: el.children[3], probs: [...el.querySelectorAll('.c-prob')] });
  }
}

function layout() {
  const vp = $('viewport');
  const n = Math.max(4, Number(settings.rowsOnScreen) || 16);
  rowH = Math.max(18, Math.floor(vp.clientHeight / n));
  const root = document.documentElement.style;
  root.setProperty('--rowh', `${rowH}px`);

  // Columns: place | team | total | time | problems. Sized from the row height, or from the width
  // on narrow screens, and problem cells shrink so the team name keeps room.
  const probs = Math.max(1, model.problems.length);
  const w = vp.clientWidth;
  const u = Math.min(rowH, w / 18);
  const place = u * 1.4;
  const total = Math.max(58, u * (model.mode === 'icpc' ? 1.85 : model.mode === 'icaic' ? 2.6 : 2.2));
  const pen = showTotalsPen() ? u * 1.8 : 0;
  const teamMin = Math.max(u * 4, w * 0.24);
  const minCell = u * (model.mode === 'icaic' ? 1.05 : 0.6);
  const maxCell = u * (model.mode === 'icaic' ? 1.45 : 1.15);
  const cellW = Math.max(minCell, Math.min(maxCell, (w - place - total - pen - teamMin) / probs));
  root.setProperty('--u', `${u}px`);
  root.setProperty('--cellw', `${cellW}px`);
  root.setProperty('--cols', `${place}px minmax(0, 1fr) ${total}px ${pen}px repeat(${probs}, ${cellW}px)`);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function flagHtml(team) {
  if (!team?.flag) return '';
  const title = team.country && team.country !== team.flag ? ` title="${esc(team.country)}"` : '';
  return `<span class="team-flag"${title}>${esc(team.flag)}</span>`;
}

function orderedRows(ranking) {
  return model.mode === 'score' ? ranking : sortRanking(ranking, sortOrder);
}

function updateSortButton() {
  const btn = $('sortScoreBtn');
  if (!btn) return;
  const label = model.mode === 'icpc' ? 'solved' : 'score';
  const asc = sortOrder === 'asc';
  btn.querySelector('.sort-arrow').textContent = asc ? '↑' : '↓';
  const descText = model.mode === 'score'
    ? (asc ? 'ascending (lower is better)' : 'descending (higher is better)')
    : (asc ? 'ascending (lowest first)' : 'descending (highest first)');
  btn.setAttribute('aria-label', `Sort by ${label}: ${descText}`);
  btn.parentElement?.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
}

function toggleSortOrder() {
  if (busy) return;
  const nextSort = sortOrder === 'asc' ? 'desc' : 'asc';
  const patch = { scoreSort: nextSort };
  if (model.mode === 'score' && nextSort === 'asc' && parseStartingScore(settings.startingScore) == null) {
    const input = window.prompt('Enter starting score per problem for ascending sort (e.g. 100):', '');
    if (input === null) return;
    if (parseStartingScore(input.trim()) == null) {
      toast('Enter a valid numeric starting score');
      return;
    }
    patch.startingScore = input.trim();
  }
  sortOrder = nextSort;
  try { settings = saveSettings(patch); } catch { settings = { ...settings, ...patch }; }
  if (model.mode === 'score') {
    if (overlayAct) hideOverlay();
    if (autoplay) setAutoplay(false);
    setupModel();
    buildBoard();
    layout();
    drawInstant();
    toast(sortOrder === 'asc'
      ? `Score order: ascending (lower is better · start ${formatScore(model.startingScore)})`
      : 'Score order: descending (higher is better)');
    return;
  }
  updateSortButton();
  draw();
  const label = model.mode === 'icpc' ? 'Solved' : 'Score';
  toast(`${label} order: ${sortOrder === 'asc' ? 'ascending (lowest first)' : 'descending (highest first)'}`);
}

/**
 * Renders the board.
 * opts.revealed – revealed set to show (defaults to current state)
 * opts.order    – ranking rows defining vertical positions (defaults to ordered ranking of opts.revealed)
 * opts.cursorId – team to highlight; opts.selected / opts.flash – cell key to animate; opts.moving – team id
 */
function draw(opts = {}) {
  lastDrawOpts = opts;
  const revealed = opts.revealed || resolver.state.revealed;
  const ranking = rank(model, revealed);
  const order = opts.order || orderedRows(ranking);
  const pos = new Map(order.map((r, i) => [r.team.id, i]));
  const byTeam = new Map(ranking.map((r) => [r.team.id, r]));
  const cursorId = 'cursorId' in opts ? opts.cursorId : resolver.cursorTeamId();

  // first solver per problem among visible results
  const first = {};
  if (model.mode === 'icpc') {
    for (const t of model.teams) for (const p of model.problems) {
      const v = cellView(t, p.alias, revealed);
      if (v.solved && (first[p.alias] == null || v.solveMs < first[p.alias].ms)) first[p.alias] = { ms: v.solveMs, id: t.id };
    }
  }

  for (const team of model.teams) {
    const r = byTeam.get(team.id);
    const ui = rowEls.get(team.id);
    const i = pos.get(team.id);
    ui.el.style.transform = `translateY(${i * rowH}px)`;
    ui.el.classList.toggle('alt', i % 2 === 1);
    ui.el.classList.toggle('cursor', team.id === cursorId && !opts.moving);
    ui.el.classList.toggle('moving', team.id === opts.moving);
    const awarded = resolver.state.awarded[team.id] && awardForPlace(model.awards, r.place);
    ui.el.classList.toggle('awarded', Boolean(awarded));
    if (awarded?.color) ui.el.style.setProperty('--award', awarded.color); else ui.el.style.removeProperty('--award');

    ui.place.textContent = r.place;
    if (model.mode === 'icpc') {
      ui.total.textContent = r.totals.solved;
      ui.pen.textContent = r.totals.penalty;
    } else if (model.mode === 'icaic') {
      ui.total.textContent = formatScore(r.totals.score, 'icaic');
      ui.pen.textContent = r.totals.totalTimeMs ? formatMinutes(r.totals.totalTimeMs / 60000) : '';
    } else {
      ui.total.textContent = formatScore(r.totals.score);
      ui.pen.textContent = showTotalsPen() && r.totals.lastMs ? formatMinutes(r.totals.lastMs / 60000) : '';
    }

    model.problems.forEach((p, j) => {
      const k = keyOf(team.id, p.alias);
      let v = cellView(team, p.alias, revealed);
      if (opts.selected === k) v = cellView(team, p.alias, {});
      const cell = ui.probs[j];
      const [m, s] = cell.children;
      let cls = 'c-prob';
      let main = '', sub = '';
      if (v.pending) {
        cls += ' pending';
        if (model.mode === 'icpc') { main = '?'; sub = `${v.triesBefore} + ${v.pending}`; }
        else { main = v.attempts ? formatScore(v.score, model.mode) : '?'; sub = `+${v.pending} ?`; }
      } else if (model.mode === 'icpc') {
        if (v.solved) {
          cls += first[p.alias]?.id === team.id ? ' first' : ' solved';
          main = v.attempts > 1 ? `+${v.attempts - 1}` : '+';
          sub = String(v.minute);
        } else if (v.attempts) {
          cls += ' failed';
          main = `−${v.attempts}`;
        }
      } else if (v.attempts) {
        if (model.mode === 'score' && model.scoreSort === 'asc') {
          const start = model.startingScore;
          const best = model.minScore?.[p.alias] ?? start;
          if (v.full) cls += ' solved';
          else if (v.score < start) {
            cls += ' partial';
            const span = start - best;
            const pct = span > 0 ? Math.max(0, Math.min(100, Math.round(((start - v.score) / span) * 100))) : 50;
            cell.style.setProperty('--pct', pct);
          } else cls += ' zero';
        } else {
          const max = model.maxScore[p.alias] || 0;
          if (v.full) cls += ' solved';
          else if (v.score > 0) { cls += ' partial'; cell.style.setProperty('--pct', max ? Math.round((v.score / max) * 100) : 50); }
          else cls += ' zero';
        }
        main = formatScore(v.score, model.mode);
        sub = v.attempts > 1 ? `${v.attempts} tries` : '';
      }
      if (opts.selected === k) cls += ' selected';
      if (opts.flash === k) cls += ' flash';
      if (cell.className !== cls) cell.className = cls;
      if (m.textContent !== main) m.textContent = main;
      if (s.textContent !== sub) s.textContent = sub;
    });
  }

  // keep the cursor row on screen (~70% down normally, ~30% down if display-reversed)
  const visible = Math.max(1, Math.floor($('viewport').clientHeight / rowH));
  const maxScroll = Math.max(0, model.teams.length - visible);
  let top = 0;
  const focusId = opts.moving ?? cursorId;
  const anchor = model.mode !== 'score' && sortOrder === 'asc' ? 0.3 : 0.7;
  if (focusId != null && pos.has(focusId)) top = Math.min(maxScroll, Math.max(0, pos.get(focusId) - Math.floor(visible * anchor)));
  $('rows').style.transform = `translateY(${-top * rowH}px)`;

  const st = $('status');
  const stText = $('statusText');
  const pendingLeft = countPendingLeft(revealed);
  if (resolver.state.done) { st.className = 'status final'; stText.textContent = 'Final standings'; }
  else if (resolver.state.cursor == null) {
    st.className = 'status frozen';
    stText.textContent = model.hasFreeze ? `Frozen at ${formatTimeMs(model.freezeMs)} · ${pendingLeft} to reveal` : 'Standings';
  } else { st.className = 'status resolving'; stText.textContent = `Resolving · ${pendingLeft} left${autoplay ? ' · auto' : ''}`; }
  $('bar').style.width = `${totalPending ? ((totalPending - pendingLeft) / totalPending) * 100 : resolver.state.done ? 100 : 0}%`;
  drawSide(ranking, cursorId, revealed, pendingLeft, opts.selected);
}

function statsText(totals) {
  if (model.mode === 'icpc') return `${totals.solved} solved · ${totals.penalty} min`;
  if (model.mode === 'icaic') return `${formatScore(totals.score, 'icaic')} pts · ${formatMinutes((totals.totalTimeMs || 0) / 60000)}`;
  return `${formatScore(totals.score)} points`;
}

function shortTotal(totals) {
  return model.mode === 'icpc' ? `${totals.solved} / ${totals.penalty}` : formatScore(totals.score, model.mode);
}

let deltaTimer;
function showDelta(text) {
  const el = $('spotDelta');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(deltaTimer);
  deltaTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

/** Side panel: the team being resolved, and the award places decided so far. */
function drawSide(ranking, cursorId, revealed, pendingLeft, selectedKey = null) {
  const cur = cursorId != null ? ranking.find((r) => r.team.id === cursorId) : null;
  const done = resolver.state.done;
  const doneReveals = Math.max(0, totalPending - pendingLeft);
  $('spotK').textContent = done ? 'Resolved' : cur ? 'Resolving Now' : model.hasFreeze ? 'Standings Frozen' : 'Standings';
  $('spotCount').textContent = totalPending ? `${doneReveals} / ${totalPending}` : '';
  $('spotRank').innerHTML = cur ? `#${cur.place}<small>of ${model.teams.length}</small>` : done ? 'FIN' : '❄';
  $('spotName').innerHTML = cur
    ? `${flagHtml(cur.team)}${esc(cur.team.name)}`
    : esc(done ? 'Final standings' : `${pendingLeft} hidden ${pendingLeft === 1 ? 'result' : 'results'}`);
  $('spotStats').textContent = cur ? statsText(cur.totals) : '';
  $('spotChips').innerHTML = cur
    ? model.problems
        .filter((p) => cellView(cur.team, p.alias, revealed).pending)
        .map((p) => `<b${selectedKey === keyOf(cur.team.id, p.alias) ? ' class="active"' : ''}>${esc(p.alias)}</b>`)
        .join('')
    : '';

  const items = [];
  for (const place of podiumPlaces) {
    const winners = ranking.filter((r) => r.place === place && resolver.state.awarded[r.team.id]);
    const color = awardForPlace(model.awards, place)?.color;
    if (winners.length) {
      for (const r of winners) {
        items.push(`<li class="set"${color ? ` style="--c:${esc(color)}"` : ''}><b>${place}</b><span class="p-name">${flagHtml(r.team)}${esc(r.team.name)}</span><span class="p-pts">${esc(shortTotal(r.totals))}</span></li>`);
      }
    } else {
      items.push(`<li class=""${color ? ` style="--c:${esc(color)}"` : ''}><b>${place}</b><span class="p-name">— Pending —</span><span class="p-pts"></span></li>`);
    }
  }
  const html = items.join('');
  const pod = $('podium');
  pod.style.setProperty('--slot-h', `${Math.min(5.2, 34 / Math.max(items.length, 1))}vh`);
  if (pod.dataset.html !== html) { pod.dataset.html = html; pod.innerHTML = html; }
}

/** Draw without CSS transitions (initial render, resize). */
function drawInstant(opts = {}) {
  document.body.classList.add('no-anim');
  draw(opts);
  void document.body.offsetHeight;
  requestAnimationFrame(() => document.body.classList.remove('no-anim'));
}

function countPendingLeft(revealed) {
  let n = 0;
  for (const t of model.teams) for (const p of model.problems) if (cellView(t, p.alias, revealed).pending) n++;
  return n;
}

async function next() {
  if (busy) return;
  if (overlayAct) { hideOverlay(); return; }
  if (resolver.state.done) return;
  busy = true;
  const gen = ++animGen;
  try {
    const prevRevealed = { ...resolver.state.revealed };
    const prevOrder = orderedRows(rank(model, prevRevealed));
    const act = resolver.next();
    persist();
    if (act.type === 'reveal') {
      const k = keyOf(act.teamId, act.alias);
      const prevRow = prevOrder.find((r) => r.team.id === act.teamId);
      draw({ revealed: prevRevealed, order: prevOrder, cursorId: act.teamId, selected: k });
      await sleep(msSetting(settings.revealDelayMs, 900));
      if (gen !== animGen) return;
      const nextRow = rank(model, resolver.state.revealed).find((r) => r.team.id === act.teamId);
      if (prevRow && nextRow) {
        if (model.mode === 'icpc') {
          const diff = nextRow.totals.solved - prevRow.totals.solved;
          if (diff > 0) showDelta(`+${diff} solved`);
        } else if (model.mode === 'score' && model.scoreSort === 'asc') {
          const diff = prevRow.totals.score - nextRow.totals.score;
          if (diff > 0) showDelta(`−${formatScore(diff, model.mode)} pts`);
        } else {
          const diff = nextRow.totals.score - prevRow.totals.score;
          if (diff > 0) showDelta(`+${formatScore(diff, model.mode)} pts`);
        }
      }
      draw({ order: prevOrder, cursorId: act.teamId, flash: k });
      if (act.toIndex !== act.fromIndex) {
        await sleep(550);
        if (gen !== animGen) return;
        draw({ cursorId: act.teamId, moving: act.teamId });
        await sleep(1100);
        if (gen !== animGen) return;
        draw();
      } else {
        await sleep(350);
        if (gen !== animGen) return;
        draw();
      }
    } else if (act.type === 'award') {
      draw({ cursorId: act.teamId });
      showOverlay(act);
    } else {
      draw();
    }
  } finally {
    if (gen === animGen) busy = false;
  }
}

function showOverlay(act) {
  overlayAct = act;
  const ov = $('overlay');
  const color = act.award.color || '#ffd54a';
  ov.style.setProperty('--award', color);
  $('awardTitle').textContent = act.award.title;
  $('awardKicker').textContent = model.title;
  $('awardPlace').textContent = `#${act.place}`;
  $('awardTeam').innerHTML = `${flagHtml(act.team)}${esc(act.team.name)}`;
  $('awardTeam').classList.toggle('long', act.team.name.length > 28);
  $('awardStats').textContent = model.mode === 'icpc'
    ? `${act.totals.solved} solved · ${act.totals.penalty} penalty minutes`
    : model.mode === 'icaic'
      ? `${formatScore(act.totals.score, 'icaic')} points · ${formatMinutes((act.totals.totalTimeMs || 0) / 60000)} total time`
      : `${formatScore(act.totals.score)} points`;
  ov.classList.remove('hidden');
  confetti($('confetti'), color, act.place <= 3 ? 260 : 120);
  if (autoplay) setAutoplay(false);
}

function hideOverlay() {
  overlayAct = null;
  $('overlay').classList.add('hidden');
  confettiGen++;
}

async function fastForward() {
  if (busy) return;
  if (overlayAct) hideOverlay();
  if (resolver.state.done) return;
  const act = resolver.fastForward();
  if (!act) { toast('Next reveal can reach the award zone: use Space'); return; }
  persist();
  draw();
  if (act.type === 'award') showOverlay(act);
  else toast('Skipped to the award zone');
}

function undo() {
  if (busy) return;
  if (overlayAct) hideOverlay();
  if (resolver.undo()) { persist(); draw(); }
  else toast('Nothing to undo');
}

let autoplayGen = 0;
async function setAutoplay(on) {
  autoplay = on;
  const gen = ++autoplayGen;
  draw(busy ? lastDrawOpts : {});
  while (autoplay && gen === autoplayGen && !resolver.state.done) {
    if (!busy) await next();
    if (!autoplay || gen !== autoplayGen) break;
    await sleep(msSetting(settings.autoplayMs, 1200));
  }
  if (resolver.state.done) autoplay = false;
}

function onKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (k === ' ' || k === 'Enter' || k === 'ArrowRight' || k === 'PageDown' || k === 'ArrowDown') { e.preventDefault(); next(); }
  else if (k === 'ArrowLeft' || k === 'Backspace' || k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); undo(); }
  else if (k === 'a' || k === 'A') setAutoplay(!autoplay);
  else if (k === 'f' || k === 'F') fastForward();
  else if (k === 's' || k === 'S') toggleSortOrder();
  else if (k === 'Escape') {
    if (overlayAct) hideOverlay();
    if (autoplay) setAutoplay(false);
  }
  else if (k === 'r' || k === 'R') {
    if (Date.now() - resetArmed < 2000) {
      resetArmed = 0;
      animGen++;
      busy = false;
      autoplay = false;
      autoplayGen++;
      hideOverlay();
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

let confettiGen = 0;
function confetti(canvas, color, count) {
  const gen = ++confettiGen;
  const ctx = canvas.getContext('2d');
  const W = (canvas.width = innerWidth * devicePixelRatio);
  const H = (canvas.height = innerHeight * devicePixelRatio);
  const colors = [color, '#4f9cff', '#ff7a00', '#ffffff'];
  const parts = Array.from({ length: count }, () => ({
    x: W / 2 + (Math.random() - 0.5) * W * 0.3, y: H * 0.55,
    vx: (Math.random() - 0.5) * W * 0.018, vy: -Math.random() * H * 0.03 - H * 0.008,
    s: (6 + Math.random() * 10) * devicePixelRatio, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3,
    c: colors[Math.floor(Math.random() * colors.length)],
  }));
  const t0 = performance.now();
  (function frame(t) {
    if (gen !== confettiGen || t - t0 > 6000) { ctx.clearRect(0, 0, W, H); return; }
    ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vy += H * 0.0006; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
      ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore();
    }
    requestAnimationFrame(frame);
  })(t0);
}

init().catch((e) => {
  document.body.innerHTML = `<div class="empty"><h1>Failed to load</h1><p>${esc(e.message)}</p></div>`;
});
