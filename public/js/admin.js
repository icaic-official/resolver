import { parseSubmissionsCsv } from './import.js';
import { buildModel, countReveals, formatTimeMs, parseFreezeMs, CONTEST_TYPES, normContestType, contestHeadings } from './model.js';
import { loadState, saveSettings, saveCache, validateCache } from './storage.js';

const $ = (id) => document.getElementById(id);
let state = null;

const contestTypeInputs = [...document.querySelectorAll('input[name="contestType"]')];
const selectedContestType = () => normContestType(contestTypeInputs.find((i) => i.checked)?.value);

// The title and subtitle fields are optional overrides; their placeholders show the defaults
// ("ICAIC <year>", "<Type> Contest"), which follow the year and the contest type as they change.
function renderHeadingDefaults() {
  const h = contestHeadings({ year: $('year').value, contestType: selectedContestType() });
  $('year').placeholder = String(new Date().getFullYear());
  $('titleOverride').placeholder = h.defaultTitle;
  $('subtitleOverride').placeholder = h.defaultSubtitle;
}
for (const input of contestTypeInputs) input.addEventListener('change', renderHeadingDefaults);
$('year').addEventListener('input', renderHeadingDefaults);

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
    `${d.participants?.length || 0} ${CONTEST_TYPES[normContestType(state.settings?.contestType)].participants}`,
    `${d.submissions?.length || 0} submissions`,
  ];
  try {
    const model = buildModel(d, state.settings);
    const flagged = d.submissions.filter((s) => s.flagged).length;
    if (!flagged) parts.push('No flagged submissions: the final ranking will be empty (add a "chosen" column)');
    if (!d.submissions.some((s) => s.valScore != null)) parts.push('No publicScore values: the validation stages will be empty');
    if (!(model.freezeMs > 0)) parts.push('No freeze time: the validation stages show nothing, set one above');
    const from = model.freezeMs > 0 ? `Frozen at ${formatTimeMs(model.freezeMs)}` : 'Starts from contest start';
    const reveals = countReveals(model);
    parts.push(`${from} · ${flagged} flagged ${flagged === 1 ? 'submission' : 'submissions'} · ${reveals} to reveal after the freeze`);
  } catch { /* ignore */ }
  setStatus(el, `Loaded (cached in browser): ${parts.join(' · ')}`);
}

async function load() {
  state = await loadState();
  $('year').value = state.settings?.year ?? '';
  $('titleOverride').value = state.settings?.titleOverride ?? '';
  $('subtitleOverride').value = state.settings?.subtitleOverride ?? '';
  $('durationMinutes').value = state.settings?.durationMinutes ?? '';
  $('freezeMinutes').value = state.settings?.freezeMinutes ?? '';
  const type = normContestType(state.settings?.contestType);
  for (const input of contestTypeInputs) input.checked = input.value === type;
  renderHeadingDefaults();
  renderDataStatus();
}

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('saveSettings');
  btn.disabled = true;
  setStatus($('saved'), '');
  try {
    const yearRaw = $('year').value.trim();
    if (yearRaw && !/^\d{4}$/.test(yearRaw)) throw new Error('Invalid year. Use four digits (e.g. 2026), or leave blank for the current year.');
    const durationRaw = $('durationMinutes').value.trim();
    if (durationRaw && !(parseFreezeMs(durationRaw) > 0)) {
      throw new Error('Invalid contest duration. Use HH:MM:SS, HH:MM, or minutes (e.g. 05:00:00 or 300).');
    }
    const freezeRaw = $('freezeMinutes').value.trim();
    const parsedFreeze = parseFreezeMs(freezeRaw);
    if (freezeRaw && !Number.isFinite(parsedFreeze)) {
      throw new Error('Invalid freeze time. Use HH:MM:SS, HH:MM, or minutes from start (e.g. 04:00:00 or 240).');
    }
    saveSettings({
      year: yearRaw,
      titleOverride: $('titleOverride').value.trim(),
      subtitleOverride: $('subtitleOverride').value.trim(),
      durationMinutes: durationRaw,
      freezeMinutes: freezeRaw,
      contestType: selectedContestType(),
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
      const contestName = $('titleOverride').value.trim() || $('titleOverride').placeholder || subFile.name.replace(/\.[^.]+$/, '');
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
