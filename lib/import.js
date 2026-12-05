// Dependency-free CSV/TSV parser and importer for contest submissions and optional
// final leaderboard parity files. Designed to be generic across competition platforms
// while being straightforward to produce from Yandex Contest exports.

export const SUBMISSIONS_TEMPLATE = [
  'id,login,name,country,problem,time,verdict,score',
  '1,team01,Gradient Descenders,SG,A,00:15:30,WA,',
  '2,team01,Gradient Descenders,SG,A,00:24:10,OK,',
  '3,team02,Neural Owls,JP,A,00:31:00,OK,',
  '4,team02,Neural Owls,JP,B,04:12:05,OK,',
  '5,team01,Gradient Descenders,SG,B,04:35:00,OK,',
].join('\n') + '\n';

export const LEADERBOARD_TEMPLATE = [
  'place,login,name,country,solved,penalty,score',
  '1,team02,Neural Owls,JP,2,283,',
  '2,team01,Gradient Descenders,SG,2,319,',
].join('\n') + '\n';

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

/**
 * Parses a submissions CSV into the normalized contest cache object.
 * Required columns: login, problem, time, verdict
 * Optional columns: id, name, country (or flag), score, virtual
 */
export function parseSubmissionsCsv(text, { contestName = '', durationMinutes = null } = {}) {
  const { headers, rows } = parseCsv(text);

  const iLogin = colIndex(headers, 'login');
  const iProblem = colIndex(headers, 'problem');
  const iTime = colIndex(headers, 'time');
  const iVerdict = colIndex(headers, 'verdict');
  const iId = colIndex(headers, 'id');
  const iName = colIndex(headers, 'name');
  const iCountry = colIndex(headers, 'country', 'flag', 'country_code');
  const iScore = colIndex(headers, 'score');
  const iVirtual = colIndex(headers, 'virtual');
  const iSelected = colIndex(headers, 'selected');
  const iTestScore = colIndex(headers, 'test_score', 'testscore');
  const iTestVerdict = colIndex(headers, 'test_verdict', 'testverdict');
  const hasIcaicColumns = iSelected !== -1 || iTestScore !== -1 || iTestVerdict !== -1;

  const missing = [];
  if (iLogin === -1) missing.push('login');
  if (iProblem === -1) missing.push('problem');
  if (iTime === -1) missing.push('time');
  if (iVerdict === -1) missing.push('verdict');
  if (missing.length) {
    throw new Error(`Submissions CSV is missing required column(s): ${missing.join(', ')}. Expected headers: login, problem, time, verdict (optional: id, name, country, score, virtual).`);
  }

  const warnings = [];
  const participantsByKey = new Map();
  const problemSet = new Set();
  const submissions = [];
  let skippedRows = 0;
  let invalidScoreCount = 0;
  let hasScoringSignals = false;
  let seq = 1;

  for (const { line, cells } of rows) {
    const login = (cells[iLogin] || '').trim();
    const problem = (cells[iProblem] || '').trim();
    const rawTime = cells[iTime] ?? '';
    const verdict = (cells[iVerdict] || '').trim();
    const name = iName !== -1 ? (cells[iName] || '').trim() : '';
    const country = iCountry !== -1 ? (cells[iCountry] || '').trim() : '';
    const virtual = iVirtual !== -1 ? parseBool(cells[iVirtual]) : false;

    if (!login || !problem) {
      skippedRows++;
      if (skippedRows <= 5) warnings.push(`Line ${line}: skipped row with missing login or problem.`);
      continue;
    }

    const timeMs = parseTimeMs(rawTime);
    if (timeMs == null) {
      skippedRows++;
      if (skippedRows <= 5) warnings.push(`Line ${line}: skipped row with unrecognized time "${rawTime}". Use HH:MM:SS, seconds, or <n>ms/<n>s/<n>m.`);
      continue;
    }

    let score = null;
    if (iScore !== -1) {
      const parsed = parseOptionalNumber(cells[iScore]);
      if (!parsed.ok) {
        invalidScoreCount++;
      } else {
        score = parsed.value;
      }
    }

    let testScore = null;
    if (iTestScore !== -1) {
      const parsed = parseOptionalNumber(cells[iTestScore]);
      if (!parsed.ok) {
        invalidScoreCount++;
      } else {
        testScore = parsed.value;
      }
    }
    const selected = iSelected !== -1 ? parseBool(cells[iSelected]) : false;
    const testVerdict = iTestVerdict !== -1 ? (cells[iTestVerdict] || '').trim() : '';

    if ((score != null && score > 1) || (score != null && !Number.isInteger(score)) || verdict.toUpperCase() === 'PT') {
      hasScoringSignals = true;
    }

    const pKey = login.toLowerCase();
    const cur = participantsByKey.get(pKey) || { id: login, login, name: '', country: '', virtual: false };
    if (name && !cur.name) cur.name = name;
    if (country && !cur.country) cur.country = country;
    if (virtual) cur.virtual = true;
    participantsByKey.set(pKey, cur);
    problemSet.add(problem);

    let id = seq++;
    if (iId !== -1 && cells[iId]) {
      const n = Number(cells[iId]);
      id = Number.isFinite(n) ? n : cells[iId];
    }

    const sub = {
      id,
      participantId: cur.id,
      problem,
      timeMs,
      verdict,
      score,
    };
    if (iSelected !== -1) sub.selected = selected;
    if (iTestScore !== -1) sub.testScore = testScore;
    if (iTestVerdict !== -1 && testVerdict) sub.testVerdict = testVerdict;
    submissions.push(sub);
  }

  if (skippedRows > 5) {
    warnings.push(`Skipped ${skippedRows} invalid submission rows in total.`);
  }
  if (invalidScoreCount > 0) {
    warnings.push(`${invalidScoreCount} submission${invalidScoreCount === 1 ? '' : 's'} had a non-numeric score value (ignored).`);
  }
  if (!submissions.length) {
    throw new Error('Submissions CSV contained no valid submission rows.');
  }

  const virtualCount = [...participantsByKey.values()].filter((p) => p.virtual).length;
  if (virtualCount > 0) {
    warnings.push(`${virtualCount} virtual participation${virtualCount === 1 ? '' : 's'} found (excluded by default; toggle "Include virtual participations" if needed).`);
  }

  const problems = [...problemSet]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .map((alias) => ({ alias, name: alias }));

  const participants = [...participantsByKey.values()].map(({ id, login, name, country, virtual }) => {
    const p = { id, login, name: name || login };
    if (country) p.country = country;
    if (virtual) p.virtual = true;
    return p;
  });

  const durMin = durationMinutes !== '' && durationMinutes != null ? Number(durationMinutes) : null;
  const duration = Number.isFinite(durMin) && durMin > 0 ? Math.round(durMin * 60) : null;
  const maxTimeSec = submissions.reduce((m, s) => Math.max(m, s.timeMs / 1000), 0);
  const freezeBase = duration ?? maxTimeSec;
  const freezeTime = freezeBase > 0 ? Math.floor(freezeBase * 0.8) : null;
  const cleanName = String(contestName || '').trim() || 'Uploaded Contest';

  return {
    source: 'upload',
    contestId: slugify(cleanName) || 'uploaded',
    fetchedAt: new Date().toISOString(),
    contest: {
      name: cleanName,
      startTime: null,
      duration,
      freezeTime,
      standingsPlugin: hasIcaicColumns ? 'icaic' : hasScoringSignals ? 'scoring' : 'acm',
      type: null,
    },
    problems,
    participants,
    submissions,
    expectedStandings: null,
    warnings,
  };
}

/**
 * Parses an optional final leaderboard CSV for parity checking.
 * Required columns: place (or rank), login
 * Optional columns: name, country (or flag), solved, penalty, score
 */
export function parseLeaderboardCsv(text) {
  const { headers, rows } = parseCsv(text);

  const iPlace = colIndex(headers, 'place', 'rank');
  const iLogin = colIndex(headers, 'login');
  const iName = colIndex(headers, 'name');
  const iCountry = colIndex(headers, 'country', 'flag', 'country_code');
  const iSolved = colIndex(headers, 'solved');
  const iPenalty = colIndex(headers, 'penalty');
  const iScore = colIndex(headers, 'score');

  const missing = [];
  if (iPlace === -1) missing.push('place');
  if (iLogin === -1) missing.push('login');
  if (missing.length) {
    throw new Error(`Leaderboard CSV is missing required column(s): ${missing.join(', ')}. Expected headers: place, login (optional: name, country, solved, penalty, score).`);
  }

  const warnings = [];
  const parsed = [];
  const seen = new Set();
  let skipped = 0;

  for (const { line, cells } of rows) {
    const login = (cells[iLogin] || '').trim();
    const rawPlace = (cells[iPlace] || '').trim();
    const placeMatch = /^(\d+)(?:\s*[-–]\s*\d+)?$/.exec(rawPlace);

    if (!login || !placeMatch) {
      skipped++;
      if (skipped <= 5) warnings.push(`Leaderboard line ${line}: skipped row with missing login or invalid place "${rawPlace}".`);
      continue;
    }

    const key = login.toLowerCase();
    if (seen.has(key)) {
      warnings.push(`Leaderboard line ${line}: duplicate entry for login "${login}" (kept first).`);
      continue;
    }
    seen.add(key);

    const solved = iSolved !== -1 ? parseOptionalNumber(cells[iSolved]) : { ok: true, value: null };
    const penalty = iPenalty !== -1 ? parseOptionalNumber(cells[iPenalty]) : { ok: true, value: null };
    const score = iScore !== -1 ? parseOptionalNumber(cells[iScore]) : { ok: true, value: null };
    if (!solved.ok || !penalty.ok || !score.ok) {
      warnings.push(`Leaderboard line ${line}: non-numeric solved/penalty/score for "${login}" (ignored that field).`);
    }

    const entry = {
      place: Number(placeMatch[1]),
      login,
      name: iName !== -1 ? (cells[iName] || '').trim() : '',
      solved: solved.value,
      penalty: penalty.value,
      score: score.value,
    };
    const country = iCountry !== -1 ? (cells[iCountry] || '').trim() : '';
    if (country) entry.country = country;
    parsed.push(entry);
  }

  if (skipped > 5) warnings.push(`Skipped ${skipped} invalid leaderboard rows in total.`);
  if (!parsed.length) {
    throw new Error('Leaderboard CSV contained no valid rows.');
  }

  return { rows: parsed, warnings };
}

/**
 * Convenience helper to parse submissions CSV + optional final leaderboard CSV together.
 */
export function buildUploadedContest(submissionsCsv, leaderboardCsv = '', meta = {}) {
  const data = parseSubmissionsCsv(submissionsCsv, meta);
  if (leaderboardCsv && String(leaderboardCsv).trim()) {
    const lb = parseLeaderboardCsv(leaderboardCsv);
    data.expectedStandings = lb.rows;
    data.warnings.push(...lb.warnings);
    // Backfill optional country from leaderboard CSV when not present in submissions CSV.
    const countryByLogin = new Map();
    for (const row of lb.rows) {
      if (row.country) countryByLogin.set(row.login.toLowerCase(), row.country);
    }
    if (countryByLogin.size) {
      for (const p of data.participants) {
        if (!p.country) {
          const c = countryByLogin.get(String(p.login || '').toLowerCase());
          if (c) p.country = c;
        }
      }
    }
  }
  return data;
}
