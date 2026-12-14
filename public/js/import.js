// Dependency-free importers for ICAIC contest data: submissions (JSON) and reference scores (CSV/TSV).
import { isKnownVerdict } from './model.js';

export const SUBMISSIONS_TEMPLATE = JSON.stringify([
  { runId: 1, login: 'team01', name: 'Gradient Descenders', problem: 'A', chosen: true, privateScore: 0.8125, publicScore: 0.8400, verdict: 'OK', timeFromStart: '00:24:10' },
  { runId: 2, login: 'team02', name: 'Neural Owls', problem: 'A', chosen: true, privateScore: 0.9010, publicScore: 0.8850, verdict: 'OK', timeFromStart: '00:31:00' },
  { runId: 3, login: 'team01', name: 'Gradient Descenders', problem: 'A', chosen: false, privateScore: 0.7900, publicScore: 0.8600, verdict: 'OK', timeFromStart: '03:02:00' },
  { runId: 4, login: 'team02', name: 'Neural Owls', problem: 'B', chosen: true, privateScore: 2.6100, publicScore: 2.5000, verdict: 'OK', timeFromStart: '04:12:05' },
  { runId: 5, login: 'team01', name: 'Gradient Descenders', problem: 'A', chosen: true, privateScore: 0.8800, publicScore: 0.8700, verdict: 'OK', timeFromStart: '04:35:00' },
], null, 2) + '\n';

/**
 * RFC 4180 CSV parser (also auto-detects TSV when the header line uses tabs and no commas).
 * Strips UTF-8 BOM and ignores completely blank rows.
 */
export function parseCsv(text) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  const firstLine = input.split(/\r?\n/, 1)[0] || '';
  const delim = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';

  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let rowStartLine = 1;
  let line = 1;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell !== '')) {
        records.push({ line: rowStartLine, cells: row });
      }
      row = [];
      line++;
      rowStartLine = line;
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error(`Unterminated quoted field starting on line ${rowStartLine}.`);
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) {
    records.push({ line: rowStartLine, cells: row });
  }

  if (!records.length) {
    throw new Error('CSV file is empty.');
  }
  const headers = records[0].cells.map((h) => h.trim().toLowerCase());
  const rows = records.slice(1);
  return { headers, rows, delimiter: delim };
}

/**
 * Parses a relative time from contest start into milliseconds.
 * Accepted formats:
 *  - HH:MM:SS or HH:MM:SS.sss (e.g. "01:23:45", "4:05:10.5")
 *  - explicit units: "<num>ms", "<num>s", "<num>sec", "<num>m", "<num>min"
 *  - plain number: seconds (e.g. "5025")
 */
export function parseTimeMs(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;

  const hms = /^(\d+):([0-5]?\d):([0-5]?\d(?:\.\d+)?)$/.exec(s);
  if (hms) {
    const h = Number(hms[1]);
    const m = Number(hms[2]);
    const sec = Number(hms[3]);
    return Math.round(((h * 3600) + (m * 60) + sec) * 1000);
  }

  const withUnit = /^(-?\d+(?:\.\d+)?)\s*(ms|s|sec|m|min)$/i.exec(s);
  if (withUnit) {
    const val = Number(withUnit[1]);
    if (!Number.isFinite(val)) return null;
    const unit = withUnit[2].toLowerCase();
    if (unit === 'ms') return Math.round(val);
    if (unit === 's' || unit === 'sec') return Math.round(val * 1000);
    return Math.round(val * 60000);
  }

  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    const val = Number(s);
    return Number.isFinite(val) ? Math.round(val * 1000) : null;
  }

  return null;
}

function parseBool(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes' || s === 'y';
}

function parseOptionalNumber(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, value: null };
  const n = Number(s);
  return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, value: null };
}

function colIndex(headers, ...names) {
  for (const name of names) {
    const idx = headers.indexOf(name);
    if (idx !== -1) return idx;
  }
  return -1;
}

function slugify(str) {
  return String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
}

export const REFERENCE_SCORES_HEADER = 'ps_letter,contest,ps_name,direction (better),Min_Score (validation),SC_Score (validation),Min_Score (test),SC_Score (test)';

function parseDirection(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (/^(lower|low|less|smaller|min|down|desc|-|↓)/.test(s)) return 'lower';
  if (/^(higher|high|greater|larger|max|up|asc|\+|↑)/.test(s)) return 'higher';
  return null;
}

/**
 * Parses the Scicomm Reference Scores CSV: one row per task with the baseline (Min_Score) and the
 * Scientific Committee (SC_Score) results on the validation and on the test data.
 * Columns: ps_letter, contest, ps_name, direction (better), Min_Score (validation),
 * SC_Score (validation), Min_Score (test), SC_Score (test). Headers are matched ignoring case, spaces
 * and punctuation; ps_name is optional. `contest` is "team", "individual" or "practice": the file holds
 * the tasks of both contests, and the resolver uses the rows of the contest type chosen in the admin
 * page; practice rows are ignored (not even checked).
 *
 * Scores are the raw metrics, as in the submissions file: for a lower-is-better task the SC score
 * is below the Min score. A lower-is-better row already written in the rules' higher-is-better
 * form (negated, so SC above Min and neither positive) is accepted and converted back.
 * Returns { references: [{ alias, contest, name, direction, valMin, valSc, testMin, testSc }], warnings }.
 */
export function parseReferenceScoresCsv(text) {
  const { headers: rawHeaders, rows } = parseCsv(text);
  const headers = rawHeaders.map((h) => h.replace(/[^a-z0-9]+/g, ''));
  const cols = {
    alias: colIndex(headers, 'psletter'),
    contest: colIndex(headers, 'contest', 'contesttype'),
    name: colIndex(headers, 'psname'),
    direction: colIndex(headers, 'directionbetter', 'direction'),
    valMin: colIndex(headers, 'minscorevalidation'),
    valSc: colIndex(headers, 'scscorevalidation'),
    testMin: colIndex(headers, 'minscoretest'),
    testSc: colIndex(headers, 'scscoretest'),
  };
  const labels = {
    alias: 'ps_letter', contest: 'contest', direction: 'direction (better)',
    valMin: 'Min_Score (validation)', valSc: 'SC_Score (validation)',
    testMin: 'Min_Score (test)', testSc: 'SC_Score (test)',
  };
  const missing = Object.keys(labels).filter((k) => cols[k] === -1).map((k) => labels[k]);
  if (missing.length) {
    throw new Error(`Reference scores CSV is missing required column(s): ${missing.join(', ')}. Expected headers: ${REFERENCE_SCORES_HEADER}.`);
  }

  const references = [];
  const warnings = [];
  const seen = new Set();
  let practice = 0;
  for (const { line, cells } of rows) {
    const alias = (cells[cols.alias] || '').trim();
    if (!alias) throw new Error(`Line ${line}: missing ps_letter.`);
    const contestRaw = (cells[cols.contest] || '').trim();
    const contest = contestRaw.toLowerCase();
    // Practice tasks are not part of the ranked contests: their rows are skipped unchecked.
    if (contest === 'practice') {
      practice += 1;
      continue;
    }
    if (contest !== 'team' && contest !== 'individual') {
      throw new Error(`Line ${line}: unrecognized contest "${contestRaw}" for task ${alias}. Use "team", "individual" or "practice".`);
    }
    const key = `${contest}:${alias.toLowerCase()}`;
    if (seen.has(key)) throw new Error(`Line ${line}: task ${alias} is listed more than once for the ${contest} contest.`);
    seen.add(key);

    const direction = parseDirection(cells[cols.direction]);
    if (!direction) {
      throw new Error(`Line ${line}: unrecognized direction "${cells[cols.direction] ?? ''}" for task ${alias}. Use "higher" or "lower".`);
    }
    const number = (k) => {
      const parsed = parseOptionalNumber(cells[cols[k]]);
      if (!parsed.ok || parsed.value == null) {
        throw new Error(`Line ${line}: ${labels[k]} for task ${alias} is ${parsed.ok ? 'missing' : `not a number ("${cells[cols[k]]}")`}.`);
      }
      return parsed.value;
    };
    const ref = { alias, contest, name: cols.name !== -1 ? (cells[cols.name] || '').trim() : '', direction };
    for (const [stage, label] of [['val', 'validation'], ['test', 'test']]) {
      let min = number(`${stage}Min`);
      let sc = number(`${stage}Sc`);
      if (direction === 'lower' && sc > min && sc <= 0) {
        min = -min;
        sc = -sc;
        warnings.push(`Task ${alias} (${label}): scores look already converted to higher-is-better; read as Min ${min}, SC ${sc}.`);
      }
      // The Scientific Committee guarantees SC_Score > Min_Score on both data sets (rules 2.8).
      if (direction === 'lower' ? !(sc < min) : !(sc > min)) {
        throw new Error(`Line ${line}: the ${label} SC score for task ${alias} (${sc}) must be ${direction} than its Min score (${min}), as ${direction} is better.`);
      }
      ref[`${stage}Min`] = min;
      ref[`${stage}Sc`] = sc;
    }
    references.push(ref);
  }
  if (!references.length) {
    throw new Error(practice ? 'Reference scores CSV contained only practice tasks, no team or individual task rows.' : 'Reference scores CSV contained no task rows.');
  }
  if (practice) warnings.push(`${practice} practice ${practice === 1 ? 'task' : 'tasks'} ignored`);
  return { references, warnings };
}

/**
 * Parses a submissions JSON file into the normalized contest cache object.
 * The file is a JSON array with one object per submission, using the same field names as the
 * former CSV headers (case-insensitive, any order):
 * Required fields: login, problem, timeFromStart, verdict
 * Optional fields: runId, name, chosen, privateScore, publicScore, virtual
 * Mapped to submission fields: runId -> id, chosen -> flagged, privateScore -> testScore,
 * publicScore -> valScore, timeFromStart -> timeMs
 * timeFromStart is also the submission time of the ranking's tiebreak (rules 2.8). Other fields,
 * usedTimeMillis among them, are ignored.
 * Values may be strings, numbers or booleans; null or a missing field counts as blank.
 */
export function parseSubmissionsJson(text, { contestName = '', durationMinutes = null } = {}) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  if (!input.trim()) throw new Error('Submissions JSON file is empty.');
  let entries;
  try {
    entries = JSON.parse(input);
  } catch (err) {
    throw new Error(`Invalid submissions JSON: ${err.message}`);
  }
  if (!Array.isArray(entries)) {
    throw new Error('Submissions JSON must be an array of submission objects.');
  }

  // Field names are case-insensitive; null, nested values and missing fields read as blank.
  const fieldSet = new Set();
  const rows = entries.map((entry, i) => {
    const cells = {};
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      for (const [key, value] of Object.entries(entry)) {
        const k = key.trim().toLowerCase();
        fieldSet.add(k);
        cells[k] = value == null || typeof value === 'object' ? '' : String(value).trim();
      }
    }
    return { line: i + 1, cells };
  });
  const cell = (cells, name) => cells[name] ?? '';

  const missing = entries.length
    ? ['login', 'problem', 'timeFromStart', 'verdict'].filter((f) => !fieldSet.has(f.toLowerCase()))
    : [];
  if (missing.length) {
    throw new Error(`Submissions JSON is missing required field(s): ${missing.join(', ')}. Expected fields: runId, login, name, problem, chosen, privateScore, publicScore, verdict, timeFromStart (required: login, problem, verdict, timeFromStart; also optional: virtual).`);
  }

  const warnings = [];
  const participantsByKey = new Map();
  const problemSet = new Set();
  const submissions = [];
  let skippedRows = 0;
  let invalidScoreCount = 0;
  let seq = 1;

  for (const { line, cells } of rows) {
    const login = cell(cells, 'login');
    const problem = cell(cells, 'problem');
    const rawTime = cell(cells, 'timefromstart');
    const verdict = cell(cells, 'verdict');
    const name = cell(cells, 'name');
    const virtual = parseBool(cell(cells, 'virtual'));

    if (!login || !problem) {
      skippedRows++;
      if (skippedRows <= 5) warnings.push(`Submission ${line}: skipped entry with missing login or problem.`);
      continue;
    }

    const timeMs = parseTimeMs(rawTime);
    if (timeMs == null) {
      skippedRows++;
      if (skippedRows <= 5) warnings.push(`Submission ${line}: skipped entry with unrecognized timeFromStart "${rawTime}". Use HH:MM:SS, seconds, or <n>ms/<n>s/<n>m.`);
      continue;
    }

    const numberAt = (field) => {
      const parsed = parseOptionalNumber(cell(cells, field));
      if (!parsed.ok) invalidScoreCount++;
      return parsed.value;
    };
    const testScore = numberAt('privatescore');
    const valScore = numberAt('publicscore');
    const flagged = parseBool(cell(cells, 'chosen'));

    const pKey = login.toLowerCase();
    const cur = participantsByKey.get(pKey) || { id: login, login, name: '', virtual: false };
    if (name && !cur.name) cur.name = name;
    if (virtual) cur.virtual = true;
    participantsByKey.set(pKey, cur);
    problemSet.add(problem);

    let id = seq++;
    const rawId = cell(cells, 'runid');
    if (rawId) {
      const n = Number(rawId);
      id = Number.isFinite(n) ? n : rawId;
    }

    const sub = { id, participantId: cur.id, problem, timeMs, verdict, testScore, valScore, flagged };
    submissions.push(sub);
  }

  if (skippedRows > 5) {
    warnings.push(`Skipped ${skippedRows} invalid submissions in total.`);
  }
  if (invalidScoreCount > 0) {
    warnings.push(`${invalidScoreCount} submission${invalidScoreCount === 1 ? '' : 's'} had a non-numeric privateScore or publicScore (ignored).`);
  }
  if (!submissions.length) {
    throw new Error('Submissions JSON contained no valid submissions.');
  }

  // Rules 2.7: up to two chosen submissions per task. More means a broken export, which would
  // change the results: refuse it.
  const chosen = new Map(); // participant + task -> chosen run ids
  const tried = new Map(); // participant + task -> whether any run was chosen
  for (const s of submissions) {
    const k = `${s.participantId}\u0000${s.problem}`;
    tried.set(k, tried.get(k) || s.flagged);
    if (s.flagged) chosen.set(k, [...(chosen.get(k) || []), s.id]);
  }
  const tooMany = [...chosen].filter(([, ids]) => ids.length > 2);
  if (tooMany.length) {
    const list = tooMany.slice(0, 5).map(([k, ids]) => { const [who, task] = k.split('\u0000'); return `${who} task ${task} (runs ${ids.join(', ')})`; });
    throw new Error(`The contest rules allow up to two chosen submissions per task, but ${tooMany.length === 1 ? 'one participant has' : `${tooMany.length} participants have`} more: ${list.join('; ')}${tooMany.length > 5 ? '; …' : ''}.`);
  }
  // Yandex Contest chooses for a participant who did not: a task tried with nothing chosen means
  // the export lacks those choices, and the task scores 0 for them here.
  const unchosen = [...tried].filter(([, any]) => !any).length;
  if (unchosen > 0) {
    warnings.push(`${unchosen} participant${unchosen === 1 ? ' has' : 's have'} submissions for a task with none of them chosen (that task scores 0 for them): check that the export includes Yandex Contest's choices.`);
  }
  // Verdicts that are not Yandex Contest's are counted as failed runs.
  const unknown = new Map();
  for (const s of submissions) if (!isKnownVerdict(s.verdict)) unknown.set(String(s.verdict), (unknown.get(String(s.verdict)) || 0) + 1);
  if (unknown.size) {
    const list = [...unknown].map(([v, n]) => `"${v}" (${n})`).join(', ');
    warnings.push(`Verdicts that are not Yandex Contest's, counted as failed runs: ${list}.`);
  }

  const virtualCount = [...participantsByKey.values()].filter((p) => p.virtual).length;
  if (virtualCount > 0) {
    warnings.push(`${virtualCount} virtual participation${virtualCount === 1 ? '' : 's'} found (excluded by default; toggle "Include virtual participations" if needed).`);
  }

  const problems = [...problemSet]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .map((alias) => ({ alias, name: alias }));

  const participants = [...participantsByKey.values()].map(({ id, login, name, virtual }) => {
    const p = { id, login, name: name || login };
    if (virtual) p.virtual = true;
    return p;
  });

  const durMin = durationMinutes !== '' && durationMinutes != null ? Number(durationMinutes) : null;
  const duration = Number.isFinite(durMin) && durMin > 0 ? Math.round(durMin * 60) : null;
  const cleanName = String(contestName || '').trim() || 'Uploaded Contest';

  return {
    source: 'upload',
    contestId: slugify(cleanName) || 'uploaded',
    fetchedAt: new Date().toISOString(),
    contest: { name: cleanName, startTime: null, duration },
    problems,
    participants,
    submissions,
    warnings,
  };
}
