import { buildModel, rank, cellView, Resolver, StagedResolver, awardForPlace, countPendingCells, formatScore, formatMinutes, formatTimeMs } from './model.js';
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
let overlayAct = null;
let totalPending = 0;
let podiumPlaces = [];
let staged = false; // ICAIC: the board walks a fixed list of stages instead of resolving bottom-up
let resetArmed = 0;
const rowEls = new Map();

function setupModel() {
  model = buildModel(rawData, settings);
  staged = model.mode === 'icaic';
  resolver = staged ? new StagedResolver(model) : new Resolver(model);
  totalPending = countPendingCells(model);
  const progressSettings = model.mode === 'score'
    ? settings
    : (({ scoreDirection: _ignoredDirection, startingScore: _ignoredStart, ...rest }) => rest)(settings);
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
  if (model.needsStartingScore) {
    $('app').classList.add('hidden');
    $('empty').classList.remove('hidden');
    $('empty').querySelector('h1').textContent = 'Starting score not set';
    $('empty').querySelector('p').innerHTML = 'Descending (lower is better) scoring needs a non-zero starting score. Set it on the <a href="./admin.html">admin page</a>.';
    return;
  }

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
    if (staged) {
      if (saved && typeof saved.pos === 'number') {
        resolver.setPos(saved.pos);
        if (resolver.state.pos > 0) toast('Restored resolver progress (press R twice to restart)');
      }
    } else if (saved && saved.revealed) {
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
  h('c-total', totalLabel);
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

/**
 * Renders the board.
 * opts.revealed – revealed set to show (defaults to current state)
 * opts.order    – ranking rows defining vertical positions (defaults to the ranking of opts.revealed, #1 on top)
 * opts.places   – ranking rows whose place numbers are shown (defaults to the ranking of opts.revealed),
 *                  so a team's new place can appear only once it has slid there
 * opts.cursorId – team to highlight; opts.selected / opts.flash – cell key to animate; opts.moving – team id
 */
function draw(opts = {}) {
  if (staged) { drawStaged(opts); return; }
  lastDrawOpts = opts;
  const revealed = opts.revealed || resolver.state.revealed;
  const ranking = rank(model, revealed);
  const order = opts.order || ranking;
  const pos = new Map(order.map((r, i) => [r.team.id, i]));
  const byTeam = new Map(ranking.map((r) => [r.team.id, r]));
  const placeOf = new Map((opts.places || ranking).map((r) => [r.team.id, r.place]));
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

    const shownPlace = String(placeOf.get(team.id) ?? r.place);
    if (ui.place.textContent !== shownPlace) ui.place.textContent = shownPlace;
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
        else { main = v.attempts || model.lowerIsBetter ? formatScore(v.score, model.mode) : '?'; sub = `+${v.pending} ?`; }
      } else if (model.mode === 'icpc') {
        if (v.solved) {
          cls += first[p.alias]?.id === team.id ? ' first' : ' solved';
          main = v.attempts > 1 ? `+${v.attempts - 1}` : '+';
          sub = String(v.minute);
        } else if (v.attempts) {
          cls += ' failed';
          main = `−${v.attempts}`;
        }
      } else if (model.lowerIsBetter && !v.attempts) {
        // Nothing submitted: the team still holds the default score, which counts towards its total.
        cls += ' zero';
        main = formatScore(model.startingScore, model.mode);
      } else if (v.attempts) {
        if (model.lowerIsBetter) {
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

  // keep the cursor row on screen (~70% down)
  const visible = Math.max(1, Math.floor($('viewport').clientHeight / rowH));
  const maxScroll = Math.max(0, model.teams.length - visible);
  let top = 0;
  const focusId = opts.moving ?? cursorId;
  if (focusId != null && pos.has(focusId)) top = Math.min(maxScroll, Math.max(0, pos.get(focusId) - Math.floor(visible * 0.7)));
  $('rows').style.transform = `translateY(${-top * rowH}px)`;

  const st = $('status');
  const stText = $('statusText');
  const pendingLeft = countPendingLeft(revealed);
  if (resolver.state.done) { st.className = 'status final'; stText.textContent = 'Final standings'; }
  else if (resolver.state.cursor == null) {
    st.className = 'status frozen';
    stText.textContent = `${model.freezeMs > 0 ? `Frozen at ${formatTimeMs(model.freezeMs)}` : 'Contest start'} · ${pendingLeft} to reveal`;
  } else { st.className = 'status resolving'; stText.textContent = `Resolving · ${pendingLeft} left${autoplay ? ' · auto' : ''}`; }
  $('bar').style.width = `${totalPending ? ((totalPending - pendingLeft) / totalPending) * 100 : resolver.state.done ? 100 : 0}%`;
  drawSide(ranking, cursorId, revealed, pendingLeft, opts.selected, placeOf);
}

/** What the board is showing after the last step, for the status line and the side panel. */
function stagedLabel(view) {
  const step = view.step;
  const frozenAt = model.freezeMs > 0 ? `frozen at ${formatTimeMs(model.freezeMs)}` : 'contest start';
  if (!step) return { k: 'Contest Start', big: '❄', title: 'Alphabetical order', detail: 'No scores shown yet' };
  if (step.type === 'val') {
    const names = model.problems.slice(0, step.shown).map((p) => p.alias);
    if (step.raw) return { k: 'Validation Scores', big: step.alias, title: `Task ${step.alias}: raw score`, detail: `Standings ${frozenAt}` };
    return {
      k: 'Validation Scores',
      big: step.alias,
      title: names.length > 1 ? `Tasks ${names.join(' + ')}: normalised` : `Task ${step.alias}: normalised`,
      detail: `Standings ${frozenAt}`,
    };
  }
  if (step.type === 'promote') return { k: 'Flagged Submissions', big: '★', title: 'Test scores of flagged submissions', detail: `Standings ${frozenAt}` };
  return null; // reveal / award: the side panel shows the team
}

/**
 * Renders the ICAIC staged board.
 * opts.content – view whose scores are shown (defaults to the current one)
 * opts.order   – view defining vertical positions (defaults to opts.content)
 * opts.places  – view whose place numbers are shown (defaults to opts.content), so new places
 *                appear only once the rows have slid into position
 * opts.cursorId – team to highlight; opts.selected / opts.flash – cell key to animate;
 * opts.flashAlias – task column to animate for every team; opts.moving – team id
 */
function drawStaged(opts = {}) {
  lastDrawOpts = opts;
  const cur = resolver.view();
  const content = opts.content || cur;
  const order = opts.order || content;
  const places = opts.places || content;
  const pos = new Map(order.rows.map((r, i) => [r.team.id, i]));
  const placeOf = new Map(places.rows.map((r) => [r.team.id, r.place]));
  const stepTeam = cur.step && (cur.step.type === 'reveal' || cur.step.type === 'award') ? cur.step.teamId : null;
  const cursorId = 'cursorId' in opts ? opts.cursorId : stepTeam;

  for (const r of content.rows) {
    const team = r.team;
    const ui = rowEls.get(team.id);
    const i = pos.get(team.id);
    ui.el.style.transform = `translateY(${i * rowH}px)`;
    ui.el.classList.toggle('alt', i % 2 === 1);
    ui.el.classList.toggle('cursor', team.id === cursorId && !opts.moving);
    ui.el.classList.toggle('moving', team.id === opts.moving);
    ui.el.classList.toggle('unranked', content.phase === 'test' && !r.promoted);
    const awarded = cur.awarded.has(team.id) && awardForPlace(model.awards, r.place);
    ui.el.classList.toggle('awarded', Boolean(awarded));
    if (awarded?.color) ui.el.style.setProperty('--award', awarded.color); else ui.el.style.removeProperty('--award');

    const shownPlace = placeOf.get(team.id);
    const placeText = shownPlace == null ? '' : String(shownPlace);
    if (ui.place.textContent !== placeText) ui.place.textContent = placeText;
    // The total only exists once a team is ranked on its flagged (test) results.
    ui.total.textContent = r.totals ? formatScore(r.totals.score, 'icaic') : '';
    ui.pen.textContent = r.totals?.totalTimeMs ? formatMinutes(r.totals.totalTimeMs / 60000) : '';

    model.problems.forEach((p, j) => {
      const k = keyOf(team.id, p.alias);
      const c = r.cells[p.alias];
      const cell = ui.probs[j];
      const [m, s] = cell.children;
      let cls = 'c-prob';
      let main = '';
      if (c.kind === 'pending') { cls += ' pending'; main = '?'; }
      else if (c.kind === 'none') main = '–';
      else if (c.kind !== 'hidden') {
        if (c.score == null) main = '–';
        else {
          main = c.kind === 'val-raw' ? formatScore(c.raw, 'raw') : formatScore(c.score, 'icaic');
          if (c.kind === 'val-raw') cls += ' raw';
          else if (c.score >= 100) cls += ' solved';
          else if (c.score > 0) { cls += ' partial'; cell.style.setProperty('--pct', Math.round(c.score)); }
          else cls += ' zero';
        }
      }
      if (opts.selected === k) cls += ' selected';
      if (opts.flash === k || (opts.flashAlias === p.alias && c.kind !== 'hidden')) cls += ' flash';
      if (cell.className !== cls) cell.className = cls;
      if (m.textContent !== main) m.textContent = main;
      if (s.textContent !== '') s.textContent = '';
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
  const revealsLeft = steps.slice(cur.pos).filter((x) => x.type === 'reveal').length;
  const label = stagedLabel(cur);
  const st = $('status');
  const stText = $('statusText');
  if (resolver.state.done || cur.step?.type === 'award') { st.className = 'status final'; stText.textContent = 'Final standings'; }
  else if (label) { st.className = 'status frozen'; stText.textContent = `${label.title} · ${label.detail.toLowerCase()}`; }
  else {
    st.className = 'status resolving';
    stText.textContent = `${revealsLeft ? `Resolving · ${revealsLeft} left` : 'All submissions revealed'}${autoplay ? ' · auto' : ''}`;
  }
  $('bar').style.width = `${steps.length ? (cur.pos / steps.length) * 100 : 100}%`;

  // side panel
  const row = cursorId != null ? content.rows.find((r) => r.team.id === cursorId) : null;
  const final = resolver.state.done || (cur.step?.type === 'award' && !row);
  $('spotCount').textContent = totalPending && cur.phase === 'test' ? `${totalPending - revealsLeft} / ${totalPending}` : '';
  if (row) {
    const place = placeOf.get(row.team.id) ?? row.place;
    $('spotK').textContent = cur.step?.type === 'award' ? 'Final Standings' : 'Resolving Now';
    $('spotRank').innerHTML = `#${place}<small>of ${model.teams.length}</small>`;
    $('spotName').innerHTML = `${flagHtml(row.team)}${esc(row.team.name)}`;
    const bits = [];
    if (cur.step?.type === 'reveal') bits.push(`Task ${cur.step.alias} at ${formatTimeMs(cur.step.timeMs)}`);
    if (row.totals) bits.push(`${formatScore(row.totals.score, 'icaic')} pts`);
    $('spotStats').textContent = bits.join(' · ');
  } else {
    $('spotK').textContent = final ? 'Resolved' : label?.k || 'Resolving';
    $('spotRank').innerHTML = final ? 'FIN' : esc(label?.big || '…');
    $('spotName').textContent = final ? 'Final standings' : label?.title || '';
    $('spotStats').textContent = final ? '' : label?.detail || '';
  }
  $('spotChips').innerHTML = '';

  const items = [];
  for (const place of podiumPlaces) {
    const winners = cur.rows.filter((r) => r.place === place && cur.awarded.has(r.team.id));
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

/** One ICAIC step: a whole-board stage (everyone reorders together) or a single flagged submission. */
async function nextStaged(gen) {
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
    const diff = act.after.score - act.before.score;
    if (diff > 0) showDelta(`+${formatScore(diff, 'icaic')} pts`);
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
  } else if (act.type === 'award') {
    draw();
    showOverlay(act);
  } else {
    draw();
  }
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
function drawSide(ranking, cursorId, revealed, pendingLeft, selectedKey = null, placeOf = null) {
  const cur = cursorId != null ? ranking.find((r) => r.team.id === cursorId) : null;
  const done = resolver.state.done;
  const doneReveals = Math.max(0, totalPending - pendingLeft);
  $('spotK').textContent = done ? 'Resolved' : cur ? 'Resolving Now' : model.freezeMs > 0 ? 'Standings Frozen' : 'Contest Start';
  $('spotCount').textContent = totalPending ? `${doneReveals} / ${totalPending}` : '';
  $('spotRank').innerHTML = cur ? `#${placeOf?.get(cur.team.id) ?? cur.place}<small>of ${model.teams.length}</small>` : done ? 'FIN' : '❄';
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
    if (staged) { await nextStaged(gen); return; }
    const prevRevealed = { ...resolver.state.revealed };
    const prevOrder = rank(model, prevRevealed);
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
        } else if (model.lowerIsBetter) {
          const diff = prevRow.totals.score - nextRow.totals.score;
          if (diff > 0) showDelta(`−${formatScore(diff, model.mode)} pts`);
        } else {
          const diff = nextRow.totals.score - prevRow.totals.score;
          if (diff > 0) showDelta(`+${formatScore(diff, model.mode)} pts`);
        }
      }
      // Scores update now, but places keep their old numbers until the row has slid into its new spot.
      draw({ order: prevOrder, places: prevOrder, cursorId: act.teamId, flash: k });
      if (act.toIndex !== act.fromIndex) {
        await sleep(550);
        if (gen !== animGen) return;
        draw({ cursorId: act.teamId, moving: act.teamId, places: prevOrder });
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
  if (!act) { toast(staged ? 'Nothing left to skip: use Space' : 'Next reveal can reach the award zone: use Space'); return; }
  persist();
  draw();
  if (staged) toast(act.type === 'promote' ? 'Skipped to the flagged standings' : 'Skipped the remaining reveals');
  else if (act.type === 'award') showOverlay(act);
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
