import { buildModel, checkParity } from './model.js';

const $ = (id) => document.getElementById(id);
let state = null;

async function api(path, opts = {}) {
  const res = await fetch(path, { cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...opts });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function setStatus(el, text, kind = '') {
  el.textContent = text;
  el.className = kind ? `status ${kind}` : 'status';
}

function renderDataStatus() {
  const el = $('dataStatus');
  const d = state?.data;
  if (!d) {
    setStatus(el, 'No contest data loaded.');
    return;
  }
  const parts = [
    d.contest?.name || 'Contest',
    `${d.problems?.length || 0} problems`,
    `${d.participants?.length || 0} teams`,
    `${d.submissions?.length || 0} submissions`,
  ];
  const expected = d.expectedStandings || d.yandexStandings || null;
  let kind = '';
  if (expected?.length) {
    const model = buildModel(d, state.settings);
    const parity = checkParity(model, expected);
    if (parity) {
      if (parity.ok) {
        parts.push('parity OK');
        kind = 'ok';
      } else {
        parts.push(`parity ${parity.matched}/${parity.totalExpected}`);
        kind = 'error';
      }
    }
  }
  setStatus(el, `Loaded: ${parts.join(' · ')}`, kind);
}

function syncModeFields() {
  const mode = $('mode').value;
  $('icaicTasksWrap').hidden = mode !== 'icaic' && !$('icaicTasks').value.trim();
}

async function load() {
  state = await api('/api/state');
  $('title').value = state.settings?.title ?? '';
  $('subtitle').value = state.settings?.subtitle ?? '';
  $('mode').value = state.settings?.mode ?? 'auto';
  $('icaicTasks').value = state.settings?.icaicTasks ?? '';
  syncModeFields();
  renderDataStatus();
}

$('mode').addEventListener('change', syncModeFields);

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('saveSettings');
  btn.disabled = true;
  setStatus($('saved'), '');
  try {
    await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        title: $('title').value,
        subtitle: $('subtitle').value,
        mode: $('mode').value,
        icaicTasks: $('icaicTasks').value,
      }),
    });
    await load();
    setStatus($('saved'), 'Saved', 'ok');
  } catch (err) {
    setStatus($('saved'), err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('dataForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('loadData');
  const subFile = $('submissionsFile').files[0];
  if (!subFile) {
    setStatus($('dataStatus'), 'Select a submissions CSV file first.', 'error');
    return;
  }
  const lbFile = $('leaderboardFile').files[0];

  btn.disabled = true;
  setStatus($('dataStatus'), 'Loading…');
  try {
    if (subFile.name.toLowerCase().endsWith('.json')) {
      await api('/api/cache', { method: 'POST', body: await subFile.text() });
    } else {
      const submissionsCsv = await subFile.text();
      const leaderboardCsv = lbFile ? await lbFile.text() : '';
      const contestName = $('title').value.trim() || subFile.name.replace(/\.[^.]+$/, '');
      await api('/api/upload', {
        method: 'POST',
        body: JSON.stringify({ submissionsCsv, leaderboardCsv, contestName }),
      });
    }
    $('submissionsFile').value = '';
    $('leaderboardFile').value = '';
    await load();
  } catch (err) {
    setStatus($('dataStatus'), err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

load().catch((err) => setStatus($('dataStatus'), err.message, 'error'));
