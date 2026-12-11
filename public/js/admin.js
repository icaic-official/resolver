import { parseSubmissionsJson, parseReferenceScoresCsv } from './import.js';
import { buildModel, countReveals, formatTimeMs, parseFreezeMs, CONTEST_TYPES, normContestType, contestHeadings, referencesForContest } from './model.js';
import { estimateRun } from './pacing.js';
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
for (const input of contestTypeInputs) {
  input.addEventListener('change', () => {
    renderHeadingDefaults();
    renderReferences();
  });
}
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
    const unnormalized = model.problems.filter((p) => !model.icaic[p.alias].val.hasNorm || !model.icaic[p.alias].test.hasNorm);
    if (unnormalized.length) parts.push(`No Scicomm reference scores for ${taskList(unnormalized.map((p) => p.alias))}: raw scores are used as points`);
    if (!(model.freezeMs > 0)) parts.push('No freeze time: the validation stages show nothing, set one above');
    const from = model.freezeMs > 0 ? `Frozen at ${formatTimeMs(model.freezeMs)}` : 'Starts from contest start';
    const reveals = countReveals(model);
    parts.push(`${from} · ${flagged} flagged ${flagged === 1 ? 'submission' : 'submissions'} · ${reveals} to reveal after the freeze`);
    // How long the show runs, so that the ceremony can be planned around it.
    const run = estimateRun(model, { autoplayMs: Number(state.settings?.autoplayMs) || 1200 });
    const sec = Math.round(run.totalMs / 1000);
    parts.push(`About ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} on autoplay from the first stage to the last reveal (${run.quick} quick ${run.quick === 1 ? 'reveal' : 'reveals'} in one press, ${run.held} held for a second press)`);
  } catch { /* ignore */ }
  setStatus(el, `Loaded (cached in browser): ${parts.join(' · ')}`);
}

const taskList = (aliases) => `${aliases.length === 1 ? 'task' : 'tasks'} ${aliases.join(', ')}`;

// The loaded Scicomm Reference Scores of the contest type selected above, checked against the
// tasks of the loaded submissions.
function renderReferences(notes = []) {
  const all = Array.isArray(state?.settings?.referenceScores) ? state.settings.referenceScores : [];
  const type = selectedContestType();
  const label = CONTEST_TYPES[type].label.toLowerCase();
  const refs = referencesForContest(all, type);
  const table = $('referenceTable');
  const body = table.tBodies[0];
  body.replaceChildren();
  table.hidden = !refs.length;
  $('clearReference').hidden = !all.length;
  if (!refs.length) {
    setStatus($('referenceStatus'), all.length
      ? `No reference scores for the ${label} contest in the loaded file: raw scores are used as points, without normalisation.`
      : 'No reference scores loaded: raw scores are used as points, without normalisation.', all.length ? 'error' : '');
    return;
  }
  const problems = state.data?.problems || [];
  const known = new Set(problems.map((p) => String(p.alias).toLowerCase()));
  const covered = new Set(refs.map((r) => String(r.alias).toLowerCase()));
  for (const r of refs) {
    const tr = body.insertRow();
    const unused = problems.length > 0 && !known.has(String(r.alias).toLowerCase());
    if (unused) tr.className = 'unused';
    const task = tr.insertCell();
    task.textContent = r.alias;
    if (r.name) task.appendChild(Object.assign(document.createElement('small'), { textContent: r.name }));
    tr.insertCell().textContent = r.direction === 'lower' ? 'Lower' : 'Higher';
    for (const k of ['valMin', 'valSc', 'testMin', 'testSc']) tr.insertCell().textContent = String(r[k]);
  }
  const parts = [`${CONTEST_TYPES[type].label} contest reference scores loaded for ${taskList(refs.map((r) => r.alias))}`];
  if (type !== normContestType(state.settings?.contestType)) parts.push('Save the contest type above to use them in the resolver');
  const missing = problems.filter((p) => !covered.has(String(p.alias).toLowerCase())).map((p) => p.alias);
  const unused = refs.filter((r) => problems.length && !known.has(String(r.alias).toLowerCase())).map((r) => r.alias);
  if (missing.length) parts.push(`Missing for ${taskList(missing)} of the loaded submissions (raw scores used as points)`);
  if (unused.length) parts.push(`No submissions for ${taskList(unused)}`);
  parts.push(...notes);
  setStatus($('referenceStatus'), parts.join(' · '), missing.length || unused.length ? 'error' : 'ok');
}

async function load() {
  state = await loadState();
  $('year').value = state.settings?.year ?? '';
  $('titleOverride').value = state.settings?.titleOverride ?? '';
  $('subtitleOverride').value = state.settings?.subtitleOverride ?? '';
  $('durationMinutes').value = state.settings?.durationMinutes ?? '';
  $('freezeMinutes').value = state.settings?.freezeMinutes ?? '';
  $('debug').checked = Boolean(state.settings?.debug);
  $('sound').checked = Boolean(state.settings?.sound);
  renderDebugStatus();
  const type = normContestType(state.settings?.contestType);
  for (const input of contestTypeInputs) input.checked = input.value === type;
  renderHeadingDefaults();
  renderDataStatus();
  renderReferences();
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

function renderDebugStatus() {
  setStatus($('debugStatus'), $('debug').checked ? 'Debug mode is on: turn it off before presenting' : '', 'error');
}

// Debug mode is saved as soon as it is toggled; an open resolver tab follows it.
$('debug').addEventListener('change', () => {
  const debug = $('debug').checked;
  try {
    saveSettings({ debug });
    if (state?.settings) state.settings.debug = debug;
    renderDebugStatus();
  } catch (err) {
    $('debug').checked = !debug;
    setStatus($('debugStatus'), err.message, 'error');
  }
});

// Sound likewise, saved as soon as it is toggled and followed by an open resolver tab.
$('sound').addEventListener('change', () => {
  const sound = $('sound').checked;
  try {
    saveSettings({ sound });
    if (state?.settings) state.settings.sound = sound;
  } catch (err) {
    $('sound').checked = !sound;
    setStatus($('debugStatus'), err.message, 'error');
  }
});

$('dataForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('loadData');
  const subFile = $('submissionsFile').files[0];
  if (!subFile) {
    setStatus($('dataStatus'), 'Select a submissions JSON file first.', 'error');
    return;
  }

  btn.disabled = true;
  setStatus($('dataStatus'), 'Loading…');
  try {
    const text = (await subFile.text()).replace(/^\uFEFF/, '');
    if (!text.trim()) throw new Error('Please select a non-empty submissions JSON file.');
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`Invalid JSON file: ${err.message}`);
    }
    let data;
    if (Array.isArray(parsed)) {
      // A list of submissions, one object per submission.
      const contestName = $('titleOverride').value.trim() || $('titleOverride').placeholder || subFile.name.replace(/\.[^.]+$/, '');
      data = parseSubmissionsJson(text, { contestName });
    } else {
      // A previously cached contest object.
      data = parsed;
      const err = validateCache(data);
      if (err) throw new Error(`Invalid file: expected a JSON array of submissions (${err}).`);
      data.importedAt = new Date().toISOString();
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

$('referenceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('loadReference');
  const file = $('referenceFile').files[0];
  if (!file) {
    setStatus($('referenceStatus'), 'Select a reference scores CSV file first.', 'error');
    return;
  }
  btn.disabled = true;
  try {
    const { references, warnings } = parseReferenceScoresCsv(await file.text());
    saveSettings({ referenceScores: references });
    $('referenceFile').value = '';
    await load();
    renderReferences(warnings);
  } catch (err) {
    setStatus($('referenceStatus'), err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('clearReference').addEventListener('click', async () => {
  saveSettings({ referenceScores: [] });
  await load();
});

load().catch((err) => setStatus($('dataStatus'), err.message, 'error'));
