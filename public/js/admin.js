import { buildModel, rank, cellView, countPendingCells, awardForPlace, formatScore, formatMinutes, DEFAULT_SETTINGS } from './model.js';

const $ = (id) => document.getElementById(id);
const FIELDS = Object.keys(DEFAULT_SETTINGS);
let state = null;

async function api(path, opts = {}) {
  const res = await fetch(path, { cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...opts });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function load() {
  state = await api('/api/state');
  const s = state.settings;
  $('contestId').value = s.contestId || '';
  $('tokenState').textContent = s.tokenSet ? (s.tokenFromEnv ? 'set via YANDEX_TOKEN' : 'saved') : 'not set';
  $('tokenState').className = `pill${s.tokenSet ? ' ok' : ''}`;
  for (const f of FIELDS) {
    const el = $(f);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = Boolean(s[f]);
    else el.value = s[f] ?? '';
  }
  renderCache();
}

function collectSettings() {
  const out = {};
  for (const f of FIELDS) {
    const el = $(f);
    if (!el) continue;
    if (el.type === 'checkbox') out[f] = el.checked;
    else if (el.type === 'number' && f !== 'freezeMinutes') out[f] = el.value === '' ? DEFAULT_SETTINGS[f] : Number(el.value);
    else out[f] = el.value;
  }
  return out;
}

function renderCache() {
  const d = state.data;
  const warnings = $('warnings');
  warnings.innerHTML = '';
  if (!d) {
    $('cacheInfo').textContent = 'No cached data yet. Fetch from Yandex or load a demo.';
    $('export').classList.add('hidden');
    $('preview').innerHTML = '';
    $('previewInfo').textContent = '';
    return;
  }
  $('export').classList.remove('hidden');
  const c = d.contest;
  const fmtT = (sec) => (sec == null ? '—' : formatMinutes(sec / 60));
  $('cacheInfo').innerHTML = `<b>${esc(c.name)}</b> · source: ${esc(d.source)} ${esc(d.contestId)} · fetched ${new Date(d.fetchedAt).toLocaleString()}${
    d.importedAt ? ` (imported ${new Date(d.importedAt).toLocaleString()})` : ''}<br>
    start ${esc(c.startTime || '—')} · duration ${fmtT(c.duration)} · freeze at ${fmtT(c.freezeTime)} · standings type <code>${esc(c.standingsPlugin || '?')}</code><br>
    ${d.problems.length} problems · ${d.participants.length} participants · ${d.submissions.length} submissions`;
  const w = [...(d.warnings || [])];
  if (!c.freezeTime || (c.duration != null && c.freezeTime >= c.duration)) w.push('The contest has no freeze configured. Set "Freeze time" below, or there is nothing to resolve.');
  for (const x of w) warnings.insertAdjacentHTML('beforeend', `<li>${esc(x)}</li>`);
  renderPreview();
}

function renderPreview() {
  const d = state.data;
  const settings = { ...state.settings, ...collectSettings() };
  const model = buildModel(d, settings);
  const all = {};
  for (const t of model.teams) for (const p of model.problems) all[`${t.id}|${p.alias}`] = true;
  const frozen = new Map(rank(model, {}).map((r) => [r.team.id, r.place]));
  const rows = rank(model, all);
  const ys = new Map((d.yandexStandings || []).map((r) => [r.participantId, r]));
  const hasYs = ys.size > 0;

  $('previewInfo').textContent = `Mode: ${model.mode === 'icpc' ? 'ICPC' : 'Scoring'} · ${model.hasFreeze ? `freeze at ${formatMinutes(model.freezeMs / 60000)}` : 'no freeze'} · ${model.teams.length} teams · ${countPendingCells(model)} cells to reveal. Final standings (spoiler!) below.${hasYs ? ' The "Yandex" columns come from the official standings so you can compare.' : ''}`;

  const probHead = model.problems.map((p) => `<th title="${esc(p.name)}">${esc(p.alias)}</th>`).join('');
  let html = `<tr><th>#</th><th>frozen #</th><th class="l">Team</th><th class="l">Login</th><th>${model.mode === 'icpc' ? 'Solved' : 'Score'}</th>${model.mode === 'icpc' ? '<th>Penalty</th>' : ''}${probHead}${hasYs ? '<th>Yandex #</th><th>Yandex score</th>' : ''}</tr>`;
  for (const r of rows) {
    const award = awardForPlace(model.awards, r.place);
    const cells = model.problems.map((p) => {
      const v = cellView(r.team, p.alias, all);
      const wasPending = r.team.cells[p.alias].pending > 0;
      if (model.mode === 'icpc') {
        if (v.solved) return `<td class="${wasPending ? 'pend' : 'ok'}">+${v.attempts > 1 ? v.attempts - 1 : ''} ${v.minute}</td>`;
        return v.attempts ? `<td class="bad">−${v.attempts}</td>` : '<td></td>';
      }
      return v.attempts ? `<td class="${wasPending ? 'pend' : v.full ? 'ok' : ''}">${formatScore(v.score)}</td>` : '<td></td>';
    }).join('');
    const y = ys.get(r.team.id);
    html += `<tr class="${award ? 'award' : ''}" style="${award?.color ? `--c:${award.color}` : ''}" title="${award ? esc(award.title) : ''}">
      <td>${r.place}</td><td>${frozen.get(r.team.id)}</td><td class="l">${esc(r.team.name)}</td><td class="l muted">${esc(r.team.login)} <small>${esc(r.team.id)}</small></td>
      <td><b>${model.mode === 'icpc' ? r.totals.solved : formatScore(r.totals.score)}</b></td>${model.mode === 'icpc' ? `<td>${r.totals.penalty}</td>` : ''}
      ${cells}${hasYs ? `<td>${y?.place ?? '—'}</td><td>${esc(y?.score ?? '—')}</td>` : ''}</tr>`;
  }
  $('preview').innerHTML = html;
}

function showLog(text, error = false) {
  const el = $('log');
  el.textContent = text;
  el.classList.remove('hidden');
  el.classList.toggle('error', error);
}

async function withBusy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { showLog(e.message, true); } finally { btn.disabled = false; }
}

$('saveSource').onclick = () => withBusy($('saveSource'), async () => {
  await api('/api/settings', { method: 'POST', body: JSON.stringify({ contestId: $('contestId').value.trim(), token: $('token').value }) });
  $('token').value = '';
  await load();
  showLog('Saved.');
});

$('clearToken').onclick = () => withBusy($('clearToken'), async () => {
  await api('/api/settings', { method: 'POST', body: JSON.stringify({ clearToken: true }) });
  await load();
  showLog(state.settings.tokenFromEnv ? 'Saved token removed (a YANDEX_TOKEN env var is still in use).' : 'Token removed.');
});

$('refresh').onclick = () => withBusy($('refresh'), async () => {
  await api('/api/settings', { method: 'POST', body: JSON.stringify({ contestId: $('contestId').value.trim(), token: $('token').value }) });
  $('token').value = '';
  showLog('Fetching from Yandex Contest… (large contests can take a while)');
  const res = await api('/api/refresh', { method: 'POST' });
  showLog([...res.log, '', `Done: ${res.summary.submissions} submissions cached.`, ...res.summary.warnings.map((w) => `warning: ${w}`)].join('\n'));
  await load();
});

for (const [id, mode] of [['demoIcpc', 'icpc'], ['demoScore', 'score']]) {
  $(id).onclick = () => withBusy($(id), async () => {
    if (state.data?.source === 'yandex' && !confirm('Replace the cached Yandex results with demo data? (A backup is kept as data/cache.previous.json, and you can re-fetch.)')) return;
    await api('/api/demo', { method: 'POST', body: JSON.stringify({ mode }) });
    await load();
  });
}

$('import').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    await api('/api/cache', { method: 'POST', body: await file.text() });
    await load();
    showLog(`Imported ${file.name}.`);
  } catch (err) { showLog(err.message, true); }
  e.target.value = '';
};

$('saveSettings').onclick = () => withBusy($('saveSettings'), async () => {
  await api('/api/settings', { method: 'POST', body: JSON.stringify(collectSettings()) });
  await load();
  $('saved').textContent = `Saved at ${new Date().toLocaleTimeString()}. Reload the resolver tab to apply.`;
});

// live preview while editing settings
for (const f of FIELDS) {
  const el = $(f);
  if (el) el.addEventListener(el.tagName === 'TEXTAREA' || el.type === 'number' ? 'input' : 'change', () => state?.data && renderPreview());
}

load().catch((e) => showLog(e.message, true));
