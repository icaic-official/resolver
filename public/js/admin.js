import { parseSubmissionsCsv } from './import.js';
import { buildModel, countPendingCells, formatTimeMs, parseFreezeMs, parseStartingScore, resolveMode } from './model.js';
import { loadState, saveSettings, saveCache, validateCache } from './storage.js';

const $ = (id) => document.getElementById(id);
let state = null;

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
  try {
    const model = buildModel(d, state.settings);
    if (model.needsStartingScore) parts.push('Starting score missing: set it before opening the resolver');
    if (model.hasFreeze) {
      const pending = countPendingCells(model);
      const isManual = parseFreezeMs(state.settings?.freezeMinutes) != null;
      const suffix = isManual ? '' : ' (auto)';
      parts.push(`Frozen at ${formatTimeMs(model.freezeMs)}${suffix} · ${pending} pending ${pending === 1 ? 'cell' : 'cells'}`);
    }
  } catch { /* ignore */ }
  setStatus(el, `Loaded (cached in browser): ${parts.join(' · ')}`);
}

/** Lower-is-better scoring is chosen and applies to the selected (or auto-detected) scoring mode. */
function lowerIsBetterSelected() {
  if ($('scoreDirection').value !== 'lower') return false;
  const mode = $('mode').value;
  if (mode === 'auto' && state?.data) return resolveMode({ mode }, state.data.contest) === 'score';
  return mode === 'auto' || mode === 'score';
}

function syncModeFields() {
  const mode = $('mode').value;
  const lower = lowerIsBetterSelected();
  $('icaicTasksWrap').hidden = mode !== 'icaic' && !$('icaicTasks').value.trim();
  $('startingScoreWrap').hidden = !lower;
  $('startingScore').required = lower;
}

async function load() {
  state = await loadState();
  $('title').value = state.settings?.title ?? '';
  $('subtitle').value = state.settings?.subtitle ?? '';
  $('mode').value = state.settings?.mode ?? 'auto';
  $('freezeMinutes').value = state.settings?.freezeMinutes ?? '';
  $('scoreDirection').value = state.settings?.scoreDirection === 'lower' ? 'lower' : 'higher';
  $('startingScore').value = state.settings?.startingScore ?? '';
  $('icaicTasks').value = state.settings?.icaicTasks ?? '';
  syncModeFields();
  renderDataStatus();
}

$('mode').addEventListener('change', syncModeFields);
$('scoreDirection').addEventListener('change', syncModeFields);

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('saveSettings');
  const scoreDirection = $('scoreDirection').value === 'lower' ? 'lower' : 'higher';
  const startingScoreRaw = $('startingScore').value.trim();
  if (lowerIsBetterSelected() && parseStartingScore(startingScoreRaw) == null) {
    setStatus($('saved'), 'Enter a non-zero starting score for descending (lower is better) scoring.', 'error');
    $('startingScore').focus();
    return;
  }
  btn.disabled = true;
  setStatus($('saved'), '');
  try {
    const freezeRaw = $('freezeMinutes').value.trim();
    const parsedFreeze = parseFreezeMs(freezeRaw);
    if (freezeRaw && !Number.isFinite(parsedFreeze)) {
      throw new Error('Invalid freeze time. Use HH:MM:SS, HH:MM, or minutes from start (e.g. 04:00:00 or 240).');
    }
    saveSettings({
      title: $('title').value,
      subtitle: $('subtitle').value,
      mode: $('mode').value,
      freezeMinutes: freezeRaw,
      scoreDirection,
      startingScore: startingScoreRaw,
      icaicTasks: $('icaicTasks').value,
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

  btn.disabled = true;
  setStatus($('dataStatus'), 'Loading…');
  try {
    const text = await subFile.text();
    let data;
    if (subFile.name.toLowerCase().endsWith('.json')) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('Invalid JSON file.');
      }
      const err = validateCache(data);
      if (err) throw new Error(`Invalid cache file: ${err}`);
      data.importedAt = new Date().toISOString();
    } else {
      if (!text.trim()) throw new Error('Please select a non-empty submissions CSV file.');
      const contestName = $('title').value.trim() || subFile.name.replace(/\.[^.]+$/, '');
      data = parseSubmissionsCsv(text, { contestName });
    }
    await saveCache(data);
    $('submissionsFile').value = '';
    await load();
  } catch (err) {
    setStatus($('dataStatus'), err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

load().catch((err) => setStatus($('dataStatus'), err.message, 'error'));
