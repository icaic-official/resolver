import { buildModel, rank, cellView, Resolver, awardForPlace, countPendingCells, formatScore, formatMinutes } from './model.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (teamId, alias) => `${teamId}|${alias}`;

let model, resolver, settings, storageKey;
let rowH = 48;
let busy = false;
let autoplay = false;
let overlayAct = null;
let totalPending = 0;
let podiumSlots = 0;
let resetArmed = 0;
const rowEls = new Map();

async function init() {
  const res = await fetch('/api/state', { cache: 'no-store' });
  const state = await res.json();
  settings = state.settings;
  if (!state.data) {
    $('app').classList.add('hidden');
    $('empty').classList.remove('hidden');
    return;
  }
  model = buildModel(state.data, settings);
  resolver = new Resolver(model);
  totalPending = countPendingCells(model);
  storageKey = `resolver:${state.data.contestId}:${state.data.fetchedAt}:${hash(JSON.stringify(settings))}`;
  restore();

  document.title = model.title;
  $('title').textContent = model.title;
  $('subtitle').textContent = model.subtitle || '';
  buildBoard();
  layout();
  drawInstant();
  document.fonts?.ready.then(() => { layout(); drawInstant(); });
  setTimeout(() => $('help').classList.add('off'), 8000);

  window.addEventListener('resize', () => { layout(); drawInstant(); });
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', (e) => { if (!e.target.closest('a')) next(); });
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
  return model.mode === 'icpc' || model.settings.scoreTiebreak === 'lastImprovement';
}

function buildBoard() {
  // One podium slot per award place (capped so the list stays readable); none without awards.
  podiumSlots = Math.min(10, model.teams.length, Math.max(0, ...model.awards.map((a) => a.to)));
  $('podiumBox').classList.toggle('hidden', podiumSlots === 0);
  $('podiumMeta').textContent = podiumSlots ? `Top ${podiumSlots}` : '';
  $('podium').style.setProperty('--slot-h', `${Math.min(5.2, 34 / Math.max(podiumSlots, 1))}vh`);

  const head = $('head');
  head.innerHTML = '';
  const h = (cls, html) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; head.appendChild(d); };
  h('c-place', '#');
  h('c-team', 'Team');
  h('c-total', model.mode === 'icpc' ? 'Solved' : 'Score');
  h('c-pen', showTotalsPen() ? (model.mode === 'icpc' ? 'Time' : 'Last') : '');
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
    el.innerHTML = `<div class="c-place"></div><div class="c-team"></div><div class="c-total"></div><div class="c-pen"></div>${
      model.problems.map(() => '<div class="c-prob"><span class="m"></span><span class="s"></span><i class="fill"></i></div>').join('')}`;
    el.querySelector('.c-team').textContent = team.name;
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
  const total = u * (model.mode === 'icpc' ? 1.4 : 2);
  const pen = showTotalsPen() ? u * 1.8 : 0;
  const teamMin = Math.max(u * 4, w * 0.24);
  const cellW = Math.max(u * 0.6, Math.min(u * 1.15, (w - place - total - pen - teamMin) / probs));
  root.setProperty('--u', `${u}px`);
  root.setProperty('--cellw', `${cellW}px`);
  root.setProperty('--cols', `${place}px minmax(0, 1fr) ${total}px ${pen}px repeat(${probs}, ${cellW}px)`);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Renders the board.
 * opts.revealed – revealed set to show (defaults to current state)
 * opts.order    – ranking rows defining vertical positions (defaults to ranking of opts.revealed)
 * opts.cursorId – team to highlight; opts.selected / opts.flash – cell key to animate; opts.moving – team id
 */
function draw(opts = {}) {
  const revealed = opts.revealed || resolver.state.revealed;
  const ranking = rank(model, revealed);
  const order = opts.order || ranking;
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
        else { main = v.attempts ? formatScore(v.score) : '?'; sub = `+${v.pending} ?`; }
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
        const max = model.maxScore[p.alias] || 0;
        if (v.full) cls += ' solved';
        else if (v.score > 0) { cls += ' partial'; cell.style.setProperty('--pct', max ? Math.round((v.score / max) * 100) : 50); }
        else cls += ' zero';
        main = formatScore(v.score);
        sub = v.attempts > 1 ? `${v.attempts} tries` : '';
      }
      if (opts.selected === k) cls += ' selected';
      if (opts.flash === k) cls += ' flash';
      if (cell.className !== cls) cell.className = cls;
      if (m.textContent !== main) m.textContent = main;
      if (s.textContent !== sub) s.textContent = sub;
    });
  }

  // keep the cursor row on screen, ~70% down the viewport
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
    stText.textContent = model.hasFreeze ? `Frozen at ${formatMinutes(model.freezeMs / 60000)} · ${pendingLeft} to reveal` : 'Standings';
  } else { st.className = 'status resolving'; stText.textContent = `Resolving · ${pendingLeft} left${autoplay ? ' · auto' : ''}`; }
  $('bar').style.width = `${totalPending ? ((totalPending - pendingLeft) / totalPending) * 100 : resolver.state.done ? 100 : 0}%`;
  drawSide(ranking, cursorId, revealed, pendingLeft, opts.selected);
}

function statsText(totals) {
  return model.mode === 'icpc' ? `${totals.solved} solved · ${totals.penalty} min` : `${formatScore(totals.score)} points`;
}

function shortTotal(totals) {
  return model.mode === 'icpc' ? `${totals.solved} / ${totals.penalty}` : formatScore(totals.score);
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
  $('spotName').textContent = cur ? cur.team.name : done ? 'Final standings' : `${pendingLeft} hidden ${pendingLeft === 1 ? 'result' : 'results'}`;
  $('spotStats').textContent = cur ? statsText(cur.totals) : done ? '' : 'Press Space or click to begin';
  $('spotChips').innerHTML = cur
    ? model.problems
        .filter((p) => cellView(cur.team, p.alias, revealed).pending)
        .map((p) => `<b${selectedKey === keyOf(cur.team.id, p.alias) ? ' class="active"' : ''}>${esc(p.alias)}</b>`)
        .join('')
    : '';

  let html = '';
  for (let i = 0; i < podiumSlots; i++) {
    const r = ranking[i];
    const set = r && resolver.state.awarded[r.team.id];
    const place = set ? r.place : i + 1;
    const color = awardForPlace(model.awards, place)?.color;
    html += `<li class="${set ? 'set' : ''}"${color ? ` style="--c:${esc(color)}"` : ''}><b>${place}</b><span class="p-name">${set ? esc(r.team.name) : '— Pending —'}</span><span class="p-pts">${set ? esc(shortTotal(r.totals)) : ''}</span></li>`;
  }
  const pod = $('podium');
  if (pod.dataset.html !== html) { pod.dataset.html = html; pod.innerHTML = html; }
}

/** Draw without CSS transitions (initial render, resize). */
function drawInstant() {
  document.body.classList.add('no-anim');
  draw();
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
  try {
    const prevRevealed = { ...resolver.state.revealed };
    const prevOrder = rank(model, prevRevealed);
    const act = resolver.next();
    persist();
    if (act.type === 'reveal') {
      const k = keyOf(act.teamId, act.alias);
      const prevRow = prevOrder.find((r) => r.team.id === act.teamId);
      draw({ revealed: prevRevealed, order: prevOrder, cursorId: act.teamId, selected: k });
      await sleep(Number(settings.revealDelayMs) || 900);
      const nextRow = rank(model, resolver.state.revealed).find((r) => r.team.id === act.teamId);
      if (prevRow && nextRow) {
        if (model.mode === 'icpc') {
          const diff = nextRow.totals.solved - prevRow.totals.solved;
          if (diff > 0) showDelta(`+${diff} solved`);
        } else {
          const diff = nextRow.totals.score - prevRow.totals.score;
          if (diff > 0) showDelta(`+${formatScore(diff)} pts`);
        }
      }
      draw({ order: prevOrder, cursorId: act.teamId, flash: k });
      if (act.toIndex !== act.fromIndex) {
        await sleep(550);
        draw({ cursorId: act.teamId, moving: act.teamId });
        await sleep(1100);
        draw();
      } else {
        await sleep(350);
        draw();
      }
    } else if (act.type === 'award') {
      draw({ cursorId: act.teamId });
      showOverlay(act);
    } else {
      draw();
    }
  } finally {
    busy = false;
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
  $('awardTeam').textContent = act.team.name;
  $('awardTeam').classList.toggle('long', act.team.name.length > 28);
  $('awardStats').textContent = model.mode === 'icpc'
    ? `${act.totals.solved} solved · ${act.totals.penalty} penalty minutes`
    : `${formatScore(act.totals.score)} points`;
  ov.classList.remove('hidden');
  confetti($('confetti'), color, act.place <= 3 ? 260 : 120);
  if (autoplay) setAutoplay(false);
}

function hideOverlay() {
  overlayAct = null;
  $('overlay').classList.add('hidden');
  confettiStop = true;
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
  draw();
  while (autoplay && gen === autoplayGen && !resolver.state.done) {
    await next();
    if (!autoplay || gen !== autoplayGen) break;
    await sleep(Number(settings.autoplayMs) || 1200);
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
  else if (k === 'Escape') { if (overlayAct) hideOverlay(); autoplay = false; }
  else if (k === 'h' || k === 'H') $('help').classList.toggle('off');
  else if (k === 'r' || k === 'R') {
    if (Date.now() - resetArmed < 2000) {
      resetArmed = 0;
      autoplay = false;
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

let confettiStop = false;
function confetti(canvas, color, count) {
  confettiStop = false;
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
    if (confettiStop || t - t0 > 6000) { ctx.clearRect(0, 0, W, H); return; }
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
