import { buildModel, rank, cellView, countPendingCells, awardForPlace, formatScore, formatMinutes, checkParity, DEFAULT_SETTINGS } from './model.js';

const $ = (id) => document.getElementById(id);
const FIELDS = Object.keys(DEFAULT_SETTINGS);
const OPTIONAL_NUM_FIELDS = new Set(['freezeMinutes', 'durationMinutes']);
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
    else if (el.type === 'number' && !OPTIONAL_NUM_FIELDS.has(f)) out[f] = el.value === '' ? DEFAULT_SETTINGS[f] : Number(el.value);
    else out[f] = el.value;
  }
  return out;
}

function getExpectedStandings(d) {
  return d?.expectedStandings || d?.yandexStandings || null;
}

function renderCache() {
  const d = state.data;
  const warnings = $('warnings');
  warnings.innerHTML = '';
  const expected = getExpectedStandings(d);
  $('uploadLeaderboard').disabled = !d;
  $('clearLeaderboard').classList.toggle('hidden', !expected || !expected.length);

  if (!d) {
    $('cacheInfo').textContent = 'No cached data yet. Upload a submissions CSV above or load a demo.';
    $('export').classList.add('hidden');
    $('parityBanner').classList.add('hidden');
    $('preview').innerHTML = '';
    $('previewInfo').textContent = '';
    return;
  }
  $('export').classList.remove('hidden');
  const c = d.contest;
  const fmtT = (sec) => (sec == null ? '—' : formatMinutes(sec / 60));
  const parityText = expected?.length ? ` · parity leaderboard: ${expected.length} rows` : '';
  $('cacheInfo').innerHTML = `<b>${esc(c.name)}</b> · source: ${esc(d.source)} · loaded ${new Date(d.fetchedAt).toLocaleString()}${
    d.importedAt ? ` (imported ${new Date(d.importedAt).toLocaleString()})` : ''}<br>
    duration ${fmtT(c.duration)} · freeze at ${fmtT(c.freezeTime)} · standings type <code>${esc(c.standingsPlugin || '?')}</code><br>
    ${d.problems.length} problems · ${d.participants.length} participants · ${d.submissions.length} submissions${parityText}`;

  const w = [...(d.warnings || [])];
  const settings = { ...state.settings, ...collectSettings() };
  const hasFreezeOverride = settings.freezeMinutes !== '' && settings.freezeMinutes != null && Number.isFinite(Number(settings.freezeMinutes));
  if (!hasFreezeOverride && (!c.freezeTime || (c.duration != null && c.freezeTime >= c.duration))) {
    w.push('No freeze time is set. Set "Freeze time, minutes from start" below, or there is nothing to resolve.');
  }
  for (const x of w) warnings.insertAdjacentHTML('beforeend', `<li>${esc(x)}</li>`);
  renderPreview();
}

function renderParityBanner(parity) {
  const banner = $('parityBanner');
  if (!parity) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  banner.classList.remove('hidden');
  banner.classList.toggle('ok', parity.ok);
  banner.classList.toggle('fail', !parity.ok);

  if (parity.ok) {
    banner.innerHTML = `<b>Parity check passed:</b> all ${parity.matched}/${parity.totalExpected} teams match the uploaded final leaderboard.`;
    return;
  }

  const parts = [];
  if (parity.mismatched) parts.push(`${parity.mismatched} mismatch${parity.mismatched === 1 ? '' : 'es'}`);
  if (parity.missing) parts.push(`${parity.missing} missing from computed standings`);
  if (parity.extra) parts.push(`${parity.extra} extra in computed standings`);
  let html = `<b>Parity check failed:</b> ${parity.matched}/${parity.totalExpected} matched (${parts.join(', ')}). Check scoring rules, penalty, CE handling, duration, or excluded accounts below.`;
  if (parity.missingRows.length) {
    const items = parity.missingRows.slice(0, 10).map((r) => `<li>#${esc(r.place)} ${esc(r.name || r.login)} (<code>${esc(r.login)}</code>)</li>`).join('');
    const more = parity.missingRows.length > 10 ? `<li>…and ${parity.missingRows.length - 10} more</li>` : '';
    html += `<ul>${items}${more}</ul>`;
  }
  banner.innerHTML = html;
}

function renderPreview() {
  const d = state.data;
  const settings = { ...state.settings, ...collectSettings() };
  const model = buildModel(d, settings);
  const all = {};
  for (const t of model.teams) for (const p of model.problems) all[`${t.id}|${p.alias}`] = true;
  const frozen = new Map(rank(model, {}).map((r) => [r.team.id, r.place]));
  const rows = rank(model, all);

  const expected = getExpectedStandings(d);
  const parity = checkParity(model, expected);
  const hasParity = Boolean(parity);
  renderParityBanner(parity);

  $('previewInfo').textContent = `Mode: ${model.mode === 'icpc' ? 'ICPC' : 'Scoring'} · ${model.hasFreeze ? `freeze at ${formatMinutes(model.freezeMs / 60000)}` : 'no freeze'} · ${model.teams.length} teams · ${countPendingCells(model)} cells to reveal. Final standings (spoiler!) below.`;

  const probHead = model.problems.map((p) => `<th title="${esc(p.name)}">${esc(p.alias)}</th>`).join('');
  const expHead = hasParity
    ? (model.mode === 'icpc'
      ? '<th>Expected #</th><th>Expected solved</th><th>Expected pen</th><th>Parity</th>'
      : '<th>Expected #</th><th>Expected score</th><th>Parity</th>')
    : '';
  let html = `<tr><th>#</th><th>frozen #</th><th class="l">Team</th><th class="l">Login</th><th>${model.mode === 'icpc' ? 'Solved' : 'Score'}</th>${model.mode === 'icpc' ? '<th>Penalty</th>' : ''}${probHead}${expHead}</tr>`;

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

    let parityCols = '';
    let rowClass = award ? 'award' : '';
    let rowTitle = award ? award.title : '';
    if (hasParity) {
      const pInfo = parity.byTeamId.get(r.team.id);
      const exp = pInfo?.expected;
      const status = pInfo?.status || 'extra';
      if (status === 'mismatch') rowClass += ' parity-diff';
      if (status === 'extra') rowClass += ' parity-extra';
      if (pInfo?.diffs?.length) rowTitle = [rowTitle, pInfo.diffs.join('; ')].filter(Boolean).join(' — ');

      const badge = status === 'match'
        ? '<span class="badge ok">OK</span>'
        : status === 'mismatch'
          ? `<span class="badge diff" title="${esc(pInfo.diffs.join('; '))}">DIFF</span>`
          : '<span class="badge extra" title="Not in expected leaderboard">EXTRA</span>';

      if (model.mode === 'icpc') {
        const expSolved = exp?.solved ?? (typeof exp?.score === 'number' ? exp.score : null);
        parityCols = `<td>${exp?.place ?? '—'}</td><td>${expSolved ?? '—'}</td><td>${exp?.penalty ?? '—'}</td><td>${badge}</td>`;
      } else {
        parityCols = `<td>${exp?.place ?? '—'}</td><td>${exp?.score != null ? esc(formatScore(exp.score)) : '—'}</td><td>${badge}</td>`;
      }
    }

    const idSuffix = String(r.team.id) !== String(r.team.login) ? ` <small>${esc(r.team.id)}</small>` : '';
    html += `<tr class="${rowClass.trim()}" style="${award?.color ? `--c:${award.color}` : ''}" title="${esc(rowTitle)}">
      <td>${r.place}</td><td>${frozen.get(r.team.id)}</td><td class="l">${esc(r.team.name)}</td><td class="l muted">${esc(r.team.login)}${idSuffix}</td>
      <td><b>${model.mode === 'icpc' ? r.totals.solved : formatScore(r.totals.score)}</b></td>${model.mode === 'icpc' ? `<td>${r.totals.penalty}</td>` : ''}
      ${cells}${parityCols}</tr>`;
  }

  if (hasParity && parity.missingRows.length) {
    const emptyProbs = model.problems.map(() => '<td>—</td>').join('');
    for (const m of parity.missingRows) {
      const expCols = model.mode === 'icpc'
        ? `<td>${m.place ?? '—'}</td><td>${m.solved ?? m.score ?? '—'}</td><td>${m.penalty ?? '—'}</td><td><span class="badge missing">MISSING</span></td>`
        : `<td>${m.place ?? '—'}</td><td>${m.score != null ? esc(formatScore(m.score)) : '—'}</td><td><span class="badge missing">MISSING</span></td>`;
      html += `<tr class="parity-missing" title="Present in expected leaderboard, missing from computed standings">
        <td>—</td><td>—</td><td class="l">${esc(m.name || m.login)}</td><td class="l muted">${esc(m.login)}</td>
        <td>—</td>${model.mode === 'icpc' ? '<td>—</td>' : ''}${emptyProbs}${expCols}</tr>`;
    }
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

$('uploadContest').onclick = () => withBusy($('uploadContest'), async () => {
  const subFile = $('submissionsFile').files[0];
  if (!subFile) throw new Error('Please choose a submissions CSV file first.');
  const lbFile = $('leaderboardFile').files[0];
  const submissionsCsv = await subFile.text();
  const leaderboardCsv = lbFile ? await lbFile.text() : '';
  const contestName = $('uploadContestName').value.trim() || subFile.name.replace(/\.[^.]+$/, '');
  const durationVal = $('uploadDuration').value.trim();

  showLog('Uploading and parsing contest data…');
  const res = await api('/api/upload', {
    method: 'POST',
    body: JSON.stringify({
      submissionsCsv,
      leaderboardCsv,
      contestName,
      durationMinutes: durationVal ? Number(durationVal) : null,
    }),
  });
  $('submissionsFile').value = '';
  $('leaderboardFile').value = '';
  const lines = [
    `Uploaded "${res.summary.contest}": ${res.summary.problems} problems, ${res.summary.participants} participants, ${res.summary.submissions} submissions.`,
  ];
  if (res.summary.expectedStandings) lines.push(`Loaded ${res.summary.expectedStandings} parity leaderboard rows.`);
  for (const w of res.summary.warnings) lines.push(`warning: ${w}`);
  showLog(lines.join('\n'));
  await load();
});

$('uploadLeaderboard').onclick = () => withBusy($('uploadLeaderboard'), async () => {
  const lbFile = $('leaderboardFile').files[0];
  if (!lbFile) throw new Error('Please choose a final leaderboard CSV file first.');
  const leaderboardCsv = await lbFile.text();
  const res = await api('/api/leaderboard', {
    method: 'POST',
    body: JSON.stringify({ leaderboardCsv }),
  });
  $('leaderboardFile').value = '';
  const lines = [`Loaded ${res.summary.expectedStandings} parity leaderboard rows from ${lbFile.name}.`];
  for (const w of res.leaderboardWarnings || []) lines.push(`warning: ${w}`);
  showLog(lines.join('\n'));
  await load();
});

$('clearLeaderboard').onclick = () => withBusy($('clearLeaderboard'), async () => {
  await api('/api/leaderboard', { method: 'POST', body: JSON.stringify({ clear: true }) });
  showLog('Parity leaderboard cleared.');
  await load();
});

for (const [id, mode] of [['demoIcpc', 'icpc'], ['demoScore', 'score']]) {
  $(id).onclick = () => withBusy($(id), async () => {
    if (state.data?.source === 'upload' && !confirm('Replace the uploaded contest data with demo data? (A backup is kept as data/cache.previous.json.)')) return;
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
