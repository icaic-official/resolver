import { parseSubmissionsJson, parseReferenceScoresCsv } from './import.js';
import { buildModel, countReveals, parseFreezeMs, CONTEST_TYPES, normContestType, contestHeadings, referencesForContest } from './model.js';
import { estimateRun } from './pacing.js';
import { loadState, saveSettings, saveCache, validateCache, loadUpload, saveUpload } from './storage.js';

// The admin page is a board of what the resolver has loaded and one popup that sets it all up in
// order: the contest type and headings, the submissions of that contest, then the Scicomm
// Reference Scores. Nothing is saved until the last step is finished, and every step offers what
// was entered or uploaded before.

const $ = (id) => document.getElementById(id);
let state = { settings: {}, data: null };
// The last submissions upload of each contest type.
let uploads = { individual: null, team: null };

const lower = (x) => String(x ?? '').trim().toLowerCase();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const taskList = (aliases) => `${aliases.length === 1 ? 'task' : 'tasks'} ${aliases.join(', ')}`;

function setStatus(el, text, kind = '') {
  el.textContent = text;
  el.className = kind ? `status ${kind}` : 'status';
}

/** A time of the contest as HH:MM:SS. */
function clock(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

function uploadedAt(d) {
  const at = new Date(d?.importedAt || d?.fetchedAt || '');
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** What a submissions upload holds, in a line. */
function describeData(d, type) {
  const problems = d.problems || [];
  return [
    plural(d.participants?.length || 0, CONTEST_TYPES[type].participant.toLowerCase()),
    problems.length ? taskList(problems.map((p) => p.alias)) : 'no tasks',
    plural(d.submissions?.length || 0, 'submission'),
  ].join(' · ');
}

const fileLine = (name, at) => [name, at && `uploaded ${at}`].filter(Boolean).join(' · ');

/** The reference scores of one contest type, checked against the tasks of the submissions. */
function checkReferences(all, type, problems = []) {
  const refs = referencesForContest(all, type);
  const known = new Set(problems.map((p) => lower(p.alias)));
  const covered = new Set(refs.map((r) => lower(r.alias)));
  return {
    refs,
    known,
    missing: problems.filter((p) => !covered.has(lower(p.alias))).map((p) => p.alias),
    unused: problems.length ? refs.filter((r) => !known.has(lower(r.alias))).map((r) => r.alias) : [],
  };
}

function fillReferenceTable(table, check) {
  const body = table.tBodies[0];
  body.replaceChildren();
  table.hidden = !check.refs.length;
  for (const r of check.refs) {
    const tr = body.insertRow();
    if (check.known.size && !check.known.has(lower(r.alias))) tr.className = 'unused';
    const task = tr.insertCell();
    task.textContent = r.alias;
    if (r.name) task.appendChild(Object.assign(document.createElement('small'), { textContent: r.name }));
    tr.insertCell().textContent = r.direction === 'lower' ? 'Lower' : 'Higher';
    for (const k of ['valMin', 'valSc', 'testMin', 'testSc']) tr.insertCell().textContent = String(r[k]);
  }
}

/** What is wrong with a set of reference scores for the contest, one line each. */
function referenceProblems(all, check, type) {
  const label = CONTEST_TYPES[type].label.toLowerCase();
  if (!all.length) return [];
  if (!check.refs.length) return [`The reference scores file has no rows for the ${label} contest: raw scores are used as points`];
  const out = [];
  if (check.missing.length) out.push(`No reference scores for ${taskList(check.missing)} of the submissions: raw scores are used as points`);
  if (check.unused.length) out.push(`Reference scores for ${taskList(check.unused)}, which ${check.unused.length === 1 ? 'has' : 'have'} no submissions`);
  return out;
}

// ---- The board ----

function setMeta(id, text, detail = '') {
  const el = $(id);
  el.textContent = text || '-';
  el.classList.toggle('empty', !text);
  if (text && detail) el.appendChild(Object.assign(document.createElement('small'), { textContent: detail }));
}

function renderBoard() {
  const { settings: s, data: d } = state;
  const type = normContestType(s.contestType);
  const all = Array.isArray(s.referenceScores) ? s.referenceScores : [];
  const notes = [];
  $('openWizard').textContent = d ? 'Change contest' : 'Set up contest';

  // Until submissions are loaded the resolver shows nothing, so neither does the board.
  for (const id of ['mType', 'mTitle', 'mSubtitle', 'mSubmissions', 'mFreeze', 'mDuration', 'mReference', 'mReveals']) setMeta(id, '');
  $('referenceTable').hidden = true;
  if (d) {
    const h = contestHeadings(s);
    setMeta('mType', CONTEST_TYPES[type].label);
    setMeta('mTitle', h.title);
    setMeta('mSubtitle', h.subtitle);
    setMeta('mSubmissions', describeData(d, type), fileLine(d.fileName, uploadedAt(d)));

    const check = checkReferences(all, type, d.problems);
    if (all.length) {
      setMeta('mReference', check.refs.length ? `${CONTEST_TYPES[type].label} contest: ${taskList(check.refs.map((r) => r.alias))}` : `None for the ${CONTEST_TYPES[type].label.toLowerCase()} contest`, s.referenceFileName);
      fillReferenceTable($('referenceTable'), check);
    } else {
      notes.push('No Scicomm reference scores: raw scores are used as points, without normalisation');
    }
    notes.push(...referenceProblems(all, check, type));

    try {
      const model = buildModel(d, s);
      const flagged = d.submissions.filter((x) => x.flagged).length;
      if (model.freezeMs > 0) setMeta('mFreeze', clock(model.freezeMs));
      else notes.push('No freeze time: the validation stages show nothing');
      if (Number.isFinite(model.durationMs) && model.durationMs > 0) setMeta('mDuration', clock(model.durationMs));
      else notes.push('No contest duration: the resolver has no Time Left clock');
      if (!flagged) notes.push('No flagged submissions: the final ranking will be empty (add a "chosen" field)');
      if (!d.submissions.some((x) => x.valScore != null)) notes.push('No publicScore values: the validation stages will be empty');
      // How long the show runs, so that the ceremony can be planned around it.
      const run = estimateRun(model, { autoplayMs: Number(s.autoplayMs) || 1200 });
      const sec = Math.round(run.totalMs / 1000);
      setMeta('mReveals',
        `${plural(countReveals(model), 'reveal')} after the freeze, of ${plural(flagged, 'flagged submission')}`,
        `About ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} on autoplay from the first stage to the last reveal`);
    } catch (err) {
      notes.push(`The loaded data cannot be shown: ${err.message}`);
    }
  }
  const list = $('notes');
  list.replaceChildren(...notes.map((text) => Object.assign(document.createElement('li'), { textContent: text })));
  list.hidden = !notes.length;
  setStatus($('boardStatus'), d ? '' : 'No contest loaded yet. Set one up to use the resolver.');
}

async function load() {
  state = await loadState();
  const [individual, team] = await Promise.all([loadUpload('individual'), loadUpload('team')]);
  uploads = { individual, team };
  // A contest loaded before uploads were kept by type is the previous upload of its type.
  const type = normContestType(state.settings.contestType);
  if (state.data && !uploads[type]) uploads[type] = state.data;
  $('debug').checked = Boolean(state.settings.debug);
  $('sound').checked = Boolean(state.settings.sound);
  renderDebugStatus();
  renderBoard();
}

// ---- The set-up popup ----

const dialog = $('wizard');
const STEPS = 3;
const radios = (name) => [...dialog.querySelectorAll(`input[name="${name}"]`)];
const picked = (name) => radios(name).find((i) => i.checked)?.value;
const pick = (name, value) => { for (const i of radios(name)) i.checked = i.value === value; };
let w = null; // the popup's working copy, saved only when the last step is finished

const defaultHeadings = (type) => {
  const h = contestHeadings({ contestType: type });
  return { title: h.defaultTitle, subtitle: h.defaultSubtitle };
};

function openWizard() {
  const s = state.settings;
  const type = normContestType(s.contestType);
  const h = contestHeadings(s);
  const previousRefs = Array.isArray(s.referenceScores) ? s.referenceScores : [];
  w = {
    step: 0,
    type,
    subChoice: uploads[type] ? 'previous' : 'new',
    subNew: null,      // { data, fileName } of the file picked in this popup
    subError: '',
    previousRefs,
    refChoice: previousRefs.length ? 'previous' : 'new',
    refNew: null,      // { references, warnings, fileName }
    refError: '',
  };
  pick('contestType', type);
  // The headings shown last time, which are the defaults unless they were customised.
  $('wTitle').value = h.title;
  $('wSubtitle').value = h.subtitle;
  $('freezeMinutes').value = s.freezeMinutes ?? '';
  $('durationMinutes').value = s.durationMinutes ?? '';
  $('submissionsFile').value = '';
  $('referenceFile').value = '';
  showStep(0);
  dialog.showModal();
}

function showStep(n) {
  w.step = n;
  for (const el of dialog.querySelectorAll('section.step')) el.hidden = Number(el.dataset.step) !== n;
  for (const li of dialog.querySelectorAll('.steps li')) {
    const i = Number(li.dataset.step);
    li.className = i === n ? 'current' : i < n ? 'done' : '';
    if (i === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  }
  $('wizardBack').hidden = n === 0;
  $('wizardNext').textContent = n === STEPS - 1 ? 'Finish' : 'Next';
  setStatus($('wizardError'), '', 'error');
  if (n === 0) renderHeadingHint();
  if (n === 1) renderSubmissionsStep();
  if (n === 2) renderReferenceStep();
  dialog.querySelector(`section.step[data-step="${n}"]`).querySelector('input:checked, input:not([type="radio"])')?.focus();
}

function renderHeadingHint() {
  const d = defaultHeadings(w.type);
  $('wTitle').placeholder = d.title;
  $('wSubtitle').placeholder = d.subtitle;
  const custom = ($('wTitle').value.trim() || d.title) !== d.title || ($('wSubtitle').value.trim() || d.subtitle) !== d.subtitle;
  setStatus($('headingHint'), custom ? `Customised; the defaults are "${d.title}" and "${d.subtitle}". Clear a field to go back to its default.` : '');
}

// Switching the contest type takes the subheader along when it is still the default one, and
// offers the other type's previous upload in the next step.
for (const input of radios('contestType')) {
  input.addEventListener('change', () => {
    const before = defaultHeadings(w.type);
    w.type = normContestType(picked('contestType'));
    if (!$('wSubtitle').value.trim() || $('wSubtitle').value.trim() === before.subtitle) $('wSubtitle').value = defaultHeadings(w.type).subtitle;
    w.subNew = null;
    w.subError = '';
    $('submissionsFile').value = '';
    w.subChoice = uploads[w.type] ? 'previous' : 'new';
    renderHeadingHint();
  });
}
$('wTitle').addEventListener('input', renderHeadingHint);
$('wSubtitle').addEventListener('input', renderHeadingHint);

/** The submissions the popup would load as it stands. */
const chosenData = () => (w.subChoice === 'previous' ? uploads[w.type] : w.subNew?.data) || null;

function renderSubmissionsStep() {
  const label = CONTEST_TYPES[w.type].label;
  const prev = uploads[w.type];
  if (!prev) w.subChoice = 'new';
  $('subHeading').textContent = `${label} contest submissions`;
  $('subPrevRow').hidden = !prev;
  $('subNewRow').hidden = !prev; // with nothing to choose between, only the file field is shown
  if (prev) $('subPrevInfo').textContent = [fileLine(prev.fileName, uploadedAt(prev)), describeData(prev, w.type)].filter(Boolean).join(' · ');
  pick('subChoice', w.subChoice);
  $('subUpload').hidden = w.subChoice !== 'new';
  if (w.subError) setStatus($('subStatus'), w.subError, 'error');
  else if (w.subNew) setStatus($('subStatus'), `${w.subNew.fileName}: ${describeData(w.subNew.data, w.type)}`, 'ok');
  else setStatus($('subStatus'), `Select the submissions JSON of the ${label.toLowerCase()} contest.`);
}

for (const input of radios('subChoice')) {
  input.addEventListener('change', () => {
    w.subChoice = picked('subChoice');
    renderSubmissionsStep();
  });
}

function parseSubmissionsFile(text, fileName) {
  const input = text.replace(/^﻿/, '');
  if (!input.trim()) throw new Error('The file is empty.');
  let parsed;
  try {
    parsed = JSON.parse(input);
  } catch (err) {
    throw new Error(`Invalid JSON file: ${err.message}`);
  }
  let data;
  if (Array.isArray(parsed)) {
    // A list of submissions, one object per submission.
    data = parseSubmissionsJson(input, { contestName: fileName.replace(/\.[^.]+$/, '') });
  } else {
    // A previously cached contest object.
    data = parsed;
    const err = validateCache(data);
    if (err) throw new Error(`Invalid file: expected a JSON array of submissions (${err}).`);
  }
  data.importedAt = new Date().toISOString();
  data.fileName = fileName;
  return data;
}

// A file is read and checked as soon as it is picked, so that a wrong one shows before going on.
$('submissionsFile').addEventListener('change', async () => {
  const file = $('submissionsFile').files[0];
  w.subNew = null;
  w.subError = '';
  if (file) {
    try {
      const data = parseSubmissionsFile(await file.text(), file.name);
      if ($('submissionsFile').files[0] !== file) return; // another file was picked meanwhile
      w.subNew = { data, fileName: file.name };
    } catch (err) {
      w.subError = `${file.name}: ${err.message}`;
    }
  }
  setStatus($('wizardError'), '', 'error');
  renderSubmissionsStep();
});

function renderReferenceStep() {
  const hasPrev = w.previousRefs.length > 0;
  if (!hasPrev && w.refChoice === 'previous') w.refChoice = 'new';
  $('refPrevRow').hidden = !hasPrev;
  if (hasPrev) {
    const contests = ['individual', 'team']
      .map((t) => [t, referencesForContest(w.previousRefs, t)])
      .filter(([, refs]) => refs.length)
      .map(([t, refs]) => `${CONTEST_TYPES[t].label.toLowerCase()} ${taskList(refs.map((r) => r.alias))}`);
    $('refPrevInfo').textContent = [state.settings.referenceFileName, ...contests].filter(Boolean).join(' · ');
  }
  pick('refChoice', w.refChoice);
  $('refUpload').hidden = w.refChoice !== 'new';

  const all = w.refChoice === 'previous' ? w.previousRefs : w.refChoice === 'new' ? w.refNew?.references || [] : [];
  const check = checkReferences(all, w.type, chosenData()?.problems);
  fillReferenceTable($('wizardRefTable'), check);
  const label = CONTEST_TYPES[w.type].label;
  if (w.refChoice === 'none') {
    setStatus($('refStatus'), '');
  } else if (w.refChoice === 'new' && w.refError) {
    setStatus($('refStatus'), w.refError, 'error');
  } else if (w.refChoice === 'new' && !w.refNew) {
    setStatus($('refStatus'), 'Select the reference scores CSV.');
  } else {
    const problems = [...referenceProblems(all, check, w.type), ...(w.refChoice === 'new' ? w.refNew.warnings || [] : [])];
    const lead = check.refs.length ? `${label} contest: reference scores for ${taskList(check.refs.map((r) => r.alias))}` : '';
    setStatus($('refStatus'), [lead, ...problems].filter(Boolean).join(' · '), problems.length ? 'error' : 'ok');
  }
}

for (const input of radios('refChoice')) {
  input.addEventListener('change', () => {
    w.refChoice = picked('refChoice');
    setStatus($('wizardError'), '', 'error');
    renderReferenceStep();
  });
}

$('referenceFile').addEventListener('change', async () => {
  const file = $('referenceFile').files[0];
  w.refNew = null;
  w.refError = '';
  if (file) {
    try {
      const { references, warnings } = parseReferenceScoresCsv(await file.text());
      if ($('referenceFile').files[0] !== file) return;
      w.refNew = { references, warnings, fileName: file.name };
    } catch (err) {
      w.refError = `${file.name}: ${err.message}`;
    }
  }
  setStatus($('wizardError'), '', 'error');
  renderReferenceStep();
});

/** Checks the step being left; throws what has to be put right first. */
function validateStep(n) {
  if (n === 1) {
    if (w.subChoice === 'new' && w.subError) throw new Error('The selected submissions file cannot be used. Pick another one.');
    if (!chosenData()) throw new Error('Select a submissions JSON file first.');
    const freezeRaw = $('freezeMinutes').value.trim();
    if (freezeRaw && !Number.isFinite(parseFreezeMs(freezeRaw))) {
      throw new Error('Invalid freeze time. Use HH:MM:SS, HH:MM, or minutes from start (e.g. 04:00:00 or 240).');
    }
    const durationRaw = $('durationMinutes').value.trim();
    if (durationRaw && !(parseFreezeMs(durationRaw) > 0)) {
      throw new Error('Invalid contest duration. Use HH:MM:SS, HH:MM, or minutes (e.g. 05:00:00 or 300).');
    }
    if (freezeRaw && durationRaw && parseFreezeMs(freezeRaw) > parseFreezeMs(durationRaw)) {
      throw new Error('The freeze time is after the end of the contest.');
    }
  }
  if (n === 2 && w.refChoice === 'new') {
    if (w.refError) throw new Error('The selected reference scores file cannot be used. Pick another one.');
    if (!w.refNew) throw new Error('Select a reference scores CSV first, or choose another option.');
  }
}

async function finish() {
  const data = chosenData();
  const defaults = defaultHeadings(w.type);
  const title = $('wTitle').value.trim();
  const subtitle = $('wSubtitle').value.trim();
  const reference = w.refChoice === 'previous'
    ? {}
    : w.refChoice === 'new'
      ? { referenceScores: w.refNew.references, referenceFileName: w.refNew.fileName }
      : { referenceScores: [], referenceFileName: '' };
  await saveUpload(w.type, data);
  await saveCache(data);
  saveSettings({
    contestType: w.type,
    year: '',
    // Headings left at their defaults stay defaults, so that they follow the year and the type.
    titleOverride: title === defaults.title ? '' : title,
    subtitleOverride: subtitle === defaults.subtitle ? '' : subtitle,
    freezeMinutes: $('freezeMinutes').value.trim(),
    durationMinutes: $('durationMinutes').value.trim(),
    ...reference,
  });
}

$('wizardForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('wizardNext');
  if (btn.disabled) return;
  try {
    validateStep(w.step);
    if (w.step < STEPS - 1) {
      showStep(w.step + 1);
      return;
    }
    btn.disabled = true;
    await finish();
    dialog.close();
    await load();
  } catch (err) {
    setStatus($('wizardError'), err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('wizardBack').addEventListener('click', () => showStep(Math.max(0, w.step - 1)));
$('wizardCancel').addEventListener('click', () => dialog.close());
$('openWizard').addEventListener('click', openWizard);

// ---- Debug and sound ----

function renderDebugStatus() {
  setStatus($('debugStatus'), $('debug').checked ? 'Debug mode is on: turn it off before presenting' : '', 'error');
}

// Debug mode is saved as soon as it is toggled; an open resolver tab follows it.
$('debug').addEventListener('change', () => {
  const debug = $('debug').checked;
  try {
    saveSettings({ debug });
    state.settings.debug = debug;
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
    state.settings.sound = sound;
  } catch (err) {
    $('sound').checked = !sound;
    setStatus($('debugStatus'), err.message, 'error');
  }
});

load().catch((err) => setStatus($('boardStatus'), err.message, 'error'));
