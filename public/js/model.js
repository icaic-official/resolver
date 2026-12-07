// Scoring + resolver engine. Pure ES module, used by the browser and by the Node tests/server.

export const DEFAULT_SETTINGS = {
  title: '',                 // overrides the contest name on screen
  subtitle: 'Final Results',
  mode: 'auto',              // 'auto' | 'icpc' | 'score' | 'icaic'
  durationMinutes: '',       // contest duration in minutes; '' = use the contest's duration (or unlimited)
  freezeMinutes: '',         // freeze time from start (HH:MM:SS, HH:MM, or minutes); '' = contest start (everything hidden)
  penaltyMinutes: 20,        // ICPC penalty per rejected attempt
  countCE: false,            // count compilation errors as rejected attempts
  scoreTiebreak: 'none',     // score mode: 'none' (shared place) | 'lastImprovement'
  scoreDirection: 'higher',  // score and ICAIC modes: 'higher' (ascending scores, #1 = highest total)
                             //           | 'lower' (descending loss values, #1 = lowest total)
  startingScore: '',         // 'lower' only: non-zero default score of every team on every problem
  icaicTasks: '',            // ICAIC mode: "A: higher 0.60 0.95" or "B: lower 5 2" per line
  includeAfterEnd: false,    // count submissions after the contest end (upsolving)
  includeVirtual: false,     // include virtual participations in standings
  showInactive: false,       // show registered participants without submissions
  awards: '1: 1st Place #f5c542\n2: 2nd Place #c9d1dc\n3: 3rd Place #d08a4a',
  excluded: '',              // logins or participant ids, one per line
  nameOverrides: '',         // "login = Display Name" per line
  rowsOnScreen: 16,
  revealDelayMs: 900,
  autoplayMs: 1200,
};

const PENDING = new Set(['', 'NO REPORT', 'NOREPORT', 'COMPILING', 'RUNNING', 'WAITING', 'QUEUED', 'TESTING', 'PENDING', 'JUDGING']);
const COMPILE_ERRORS = new Set(['CE', 'PCF', 'COMPILATIONERROR', 'COMPILATION ERROR', 'PRECOMPILECHECKFAILED', 'PRECOMPILE CHECK FAILED']);
const IGNORED = new Set(['IG', 'IGNORED', 'DQ', 'DISQUALIFIED', 'SE', 'CF', 'FAIL', 'SV', 'IT', 'INTERNAL ERROR', 'INTERNALERROR', 'CRASH', 'SECURITYERROR', 'SECURITY ERROR']);
const FAILED = new Set([
  'WA', 'WRONG ANSWER', 'WRONGANSWER',
  'TL', 'TLE', 'TIME LIMIT EXCEEDED', 'TIMELIMITEXCEEDED',
  'ML', 'MLE', 'MEMORY LIMIT EXCEEDED', 'MEMORYLIMITEXCEEDED',
  'RE', 'RTE', 'RUNTIME ERROR', 'RUNTIMEERROR',
  'PE', 'PRESENTATION ERROR', 'PRESENTATIONERROR',
  'IL', 'ILE', 'IDLENESS LIMIT EXCEEDED', 'IDLENESSLIMITEXCEEDED',
  'OL', 'OLE', 'OUTPUT LIMIT EXCEEDED', 'OUTPUTLIMITEXCEEDED',
  'FAILED', 'ERROR', 'MALFORMED',
]);
const ACCEPTED = new Set(['OK', 'AC', 'ACCEPTED']);

export const normVerdict = (v) => String(v ?? '').trim().toUpperCase();

/**
 * Converts an ISO 3166-1 alpha-2 country code (e.g. "SG") into its regional indicator
 * flag emoji ("🇸🇬"). Passes through flag emojis or other non-empty strings unchanged.
 */
export function countryToFlag(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^[a-z]{2}$/i.test(s)) {
    const up = s.toUpperCase();
    return String.fromCodePoint(0x1f1e6 + up.charCodeAt(0) - 65, 0x1f1e6 + up.charCodeAt(1) - 65);
  }
  return s;
}

export function resolveMode(settings, contest) {
  if (settings.mode === 'icpc' || settings.mode === 'score' || settings.mode === 'icaic') return settings.mode;
  const plugin = String(contest?.standingsPlugin || 'acm').toLowerCase();
  if (plugin === 'icaic') return 'icaic';
  return plugin === 'acm' || plugin === 'shad' ? 'icpc' : 'score';
}

/**
 * Parses per-task ICAIC normalization config lines:
 *   "A: higher 0.60 0.95"
 *   "B: lower 5 2"
 *   "C: 0.5 0.9" (defaults to higher)
 * Returns a Map keyed by problem alias.
 */
export function parseIcaicTasks(text) {
  const map = new Map();
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    let alias, rest;
    if (colon > 0) {
      alias = line.slice(0, colon).trim();
      rest = line.slice(colon + 1).trim();
    } else {
      const parts = line.split(/[,\s]+/).filter(Boolean);
      if (parts.length < 3) continue;
      alias = parts[0];
      rest = parts.slice(1).join(' ');
    }
    if (!alias) continue;
    const tokens = rest.split(/[,\s]+/).filter(Boolean);
    let direction = 'higher';
    let idx = 0;
    const first = (tokens[0] || '').toLowerCase();
    if (first === 'higher' || first === 'max' || first === 'up' || first === '+') {
      direction = 'higher';
      idx = 1;
    } else if (first === 'lower' || first === 'min' || first === 'down' || first === '-') {
      direction = 'lower';
      idx = 1;
    }
    const baseline = Number(tokens[idx]);
    const sc = Number(tokens[idx + 1]);
    if (Number.isFinite(baseline) && Number.isFinite(sc)) {
      map.set(alias, { direction, baseline, sc });
    }
  }
  return map;
}

function isIcaicValidVerdict(v) {
  return !PENDING.has(v) && !IGNORED.has(v) && !COMPILE_ERRORS.has(v) && !FAILED.has(v);
}

function toHigherIsBetter(raw, direction) {
  return direction === 'lower' ? -raw : raw;
}

function clamp100(x) {
  if (!Number.isFinite(x)) return 0;
  return x < 0 ? 0 : x > 100 ? 100 : x;
}

/** Parses lines like "1: Gold Medal #ffd700" or "4-10: Honorable Mention". */
export function parseAwards(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(\d+)\s*(?:-\s*(\d+))?\s*:\s*(.+?)(?:\s+(#[0-9a-fA-F]{3,8}))?$/.exec(line);
    if (!m) continue;
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    out.push({ from: Math.min(from, to), to: Math.max(from, to), title: m[3].trim(), color: m[4] || null });
  }
  return out;
}

export function awardForPlace(awards, place) {
  return awards.find((a) => place >= a.from && place <= a.to) || null;
}

function parseLines(text) {
  return String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

function parseNameOverrides(text) {
  const map = new Map();
  for (const l of parseLines(text)) {
    const i = l.indexOf('=');
    if (i > 0) map.set(l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim());
  }
  return map;
}

/**
 * Parses a manual freeze time from contest start into milliseconds.
 * Accepted formats:
 *  - empty / null / undefined: returns null (use contest default)
 *  - HH:MM:SS or HH:MM:SS.sss (e.g. "04:00:00", "3:30:15")
 *  - HH:MM (e.g. "4:00", "03:30")
 *  - explicit units: "<num>h", "<num>m"/"<num>min", "<num>s"/"<num>sec", "<num>ms"
 *  - plain non-negative number: minutes from contest start (e.g. "240" or 240)
 * Returns NaN for unrecognized or negative values.
 */
export function parseFreezeMs(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 60000) : NaN;
  }
  const s = String(raw).trim();
  if (!s) return null;

  const hms = /^(\d+):([0-5]?\d):([0-5]?\d(?:\.\d+)?)$/.exec(s);
  if (hms) {
    return Math.round(((Number(hms[1]) * 3600) + (Number(hms[2]) * 60) + Number(hms[3])) * 1000);
  }

  const hm = /^(\d+):([0-5]?\d)$/.exec(s);
  if (hm) {
    return Math.round(((Number(hm[1]) * 3600) + (Number(hm[2]) * 60)) * 1000);
  }

  const withUnit = /^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds|ms)$/i.exec(s);
  if (withUnit) {
    const val = Number(withUnit[1]);
    if (!Number.isFinite(val)) return NaN;
    const unit = withUnit[2].toLowerCase();
    if (unit === 'ms') return Math.round(val);
    if (unit.startsWith('s')) return Math.round(val * 1000);
    if (unit.startsWith('h')) return Math.round(val * 3600000);
    return Math.round(val * 60000);
  }

  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const val = Number(s);
    return Number.isFinite(val) ? Math.round(val * 60000) : NaN;
  }

  return NaN;
}

/** Builds the immutable contest model from cached data + settings. */
export function buildModel(data, settingsIn = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...settingsIn };
  const contest = data.contest || {};
  const mode = resolveMode(settings, contest);
  let durationMs = contest.duration ? contest.duration * 1000 : Infinity;
  if (settings.durationMinutes !== '' && settings.durationMinutes != null && Number.isFinite(Number(settings.durationMinutes)) && Number(settings.durationMinutes) > 0) {
    durationMs = Number(settings.durationMinutes) * 60000;
  }

  // Without a manual freeze time the resolver starts from the beginning of the contest: every
  // submission is hidden, all teams are tied and therefore listed alphabetically.
  const parsedFreeze = parseFreezeMs(settings.freezeMinutes);
  const freezeMs = parsedFreeze != null && Number.isFinite(parsedFreeze) ? parsedFreeze : 0;

  const excluded = new Set(parseLines(settings.excluded).map((s) => s.toLowerCase()));
  const names = parseNameOverrides(settings.nameOverrides);
  const icaicOverrides = parseIcaicTasks(settings.icaicTasks);
  const problems = (data.problems || []).map((p) => ({
    alias: p.alias,
    name: p.name || p.alias,
    direction: p.direction,
    baseline: p.baseline ?? p.minScore ?? null,
    sc: p.sc ?? p.scScore ?? null,
  }));
  const aliases = new Set(problems.map((p) => p.alias));

  const teams = new Map();
  const isExcluded = (p) => (!settings.includeVirtual && Boolean(p.virtual))
    || excluded.has(String(p.id).toLowerCase())
    || (p.login && excluded.has(p.login.toLowerCase()));
  const addTeam = (p) => {
    if (teams.has(p.id)) return teams.get(p.id);
    const login = p.login || '';
    const country = String(p.country || p.flag || '').trim();
    const t = {
      id: p.id,
      login,
      name: names.get(login.toLowerCase()) || names.get(String(p.id).toLowerCase()) || p.name || login || `#${p.id}`,
      country,
      flag: countryToFlag(country),
      subs: Object.fromEntries(problems.map((pr) => [pr.alias, []])),
      excluded: isExcluded(p),
      active: false,
    };
    teams.set(p.id, t);
    return t;
  };
  for (const p of data.participants || []) addTeam(p);

  const cmpId = (a, b) => (typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true }));
  const subs = [...(data.submissions || [])].sort((a, b) => a.timeMs - b.timeMs || cmpId(a.id, b.id));
  // The direction applies to plain scoring and ICAIC; ICPC defines its own ordering.
  const lowerIsBetter = mode !== 'icpc' && normalizeScoreDirection(settings.scoreDirection) === 'lower';
  const parsedStart = lowerIsBetter ? parseStartingScore(settings.startingScore) : null;
  const startingScore = parsedStart ?? 0;
  const maxScore = {};
  const minScore = {};
  let icaicUseTestEval = false;
  for (const s of subs) {
    if (!aliases.has(s.problem)) continue;
    const v = normVerdict(s.verdict);
    if (PENDING.has(v) || IGNORED.has(v)) continue;
    if (COMPILE_ERRORS.has(v) && !settings.countCE && mode === 'icpc') continue;
    if (s.timeMs > durationMs && !settings.includeAfterEnd) continue;
    if (s.timeMs < 0) continue;
    const team = addTeam({ id: s.participantId, login: '', name: '' });
    if (team.excluded) continue;
    team.active = true;
    const rawScore = s.score != null && s.score !== '' && Number.isFinite(Number(s.score)) ? Number(s.score) : null;
    const testScore = s.testScore != null && s.testScore !== '' && Number.isFinite(Number(s.testScore)) ? Number(s.testScore) : null;
    const testVerdict = s.testVerdict != null && String(s.testVerdict).trim() !== '' ? normVerdict(s.testVerdict) : null;
    const selected = Boolean(s.selected);
    if (mode === 'icaic' && (testScore != null || selected || testVerdict != null)) {
      icaicUseTestEval = true;
    }
    team.subs[s.problem].push({
      id: s.id,
      timeMs: s.timeMs,
      verdict: v,
      score: rawScore ?? 0,
      rawScore,
      testScore,
      testVerdict,
      selected,
      frozen: s.timeMs >= freezeMs,
    });
    if (rawScore != null) {
      if (rawScore > (maxScore[s.problem] ?? 0)) maxScore[s.problem] = rawScore;
      if (minScore[s.problem] == null || rawScore < minScore[s.problem]) minScore[s.problem] = rawScore;
    }
  }

  // ICAIC Section 2.7 & 2.8: submission selection and per-task normalization targets
  const icaic = {};
  const icaicSelected = new Map(); // `${teamId}|${alias}` -> selected subs array (chronological)
  if (mode === 'icaic') {
    const activeTeams = [...teams.values()].filter((t) => !t.excluded && (t.active || settings.showInactive));
    for (const p of problems) {
      const ov = icaicOverrides.get(p.alias);
      const direction = (ov?.direction || p.direction || 'higher').toLowerCase() === 'lower' ? 'lower' : 'higher';
      const baseline = ov ? ov.baseline : (p.baseline != null && Number.isFinite(Number(p.baseline)) ? Number(p.baseline) : null);
      const sc = ov ? ov.sc : (p.sc != null && Number.isFinite(Number(p.sc)) ? Number(p.sc) : null);
      const hasNorm = baseline != null && sc != null;

      let maxSubmission = null;
      let minRaw = null;
      for (const t of activeTeams) {
        const all = t.subs[p.alias];
        let pool = all;
        if (icaicUseTestEval) {
          // Section 2.7: up to 2 explicit selections; fill remaining slots with highest valid
          // validation scores (ties broken in favor of submission received later).
          const explicit = all.filter((s) => s.selected).slice(0, 2);
          const explicitSet = new Set(explicit);
          const remaining = all
            .filter((s) => !explicitSet.has(s) && isIcaicValidVerdict(s.verdict) && s.rawScore != null)
            .sort((a, b) => {
              const va = toHigherIsBetter(a.rawScore, direction);
              const vb = toHigherIsBetter(b.rawScore, direction);
              if (vb !== va) return vb - va;
              if (b.timeMs !== a.timeMs) return b.timeMs - a.timeMs;
              return cmpId(b.id, a.id);
            });
          const picked = [...explicit, ...remaining.slice(0, Math.max(0, 2 - explicit.length))];
          picked.sort((a, b) => a.timeMs - b.timeMs || cmpId(a.id, b.id));
          icaicSelected.set(`${t.id}|${p.alias}`, picked);
          pool = picked;
        }
        for (const s of pool) {
          const evVerdict = icaicUseTestEval && s.testVerdict != null ? s.testVerdict : s.verdict;
          const evRaw = icaicUseTestEval ? s.testScore : s.rawScore;
          if (!isIcaicValidVerdict(evVerdict) || evRaw == null) continue;
          const subScore = toHigherIsBetter(evRaw, direction);
          if (maxSubmission == null || subScore > maxSubmission) maxSubmission = subScore;
          if (minRaw == null || evRaw < minRaw) minRaw = evRaw;
        }
      }
      // Lower-is-better ranks raw loss values: the best result is the lowest evaluated value.
      if (lowerIsBetter) minScore[p.alias] = minRaw;

      if (hasNorm) {
        const minScore = toHigherIsBetter(baseline, direction);
        const scScore = toHigherIsBetter(sc, direction);
        const referenceScore = minScore + 0.9 * (scScore - minScore);
        const target = maxSubmission != null ? Math.max(referenceScore, maxSubmission) : referenceScore;
        icaic[p.alias] = { direction, hasNorm: true, minScore, scScore, referenceScore, maxSubmission, maxScore: target };
      } else {
        icaic[p.alias] = { direction, hasNorm: false, minScore: 0, scScore: 100, referenceScore: 100, maxSubmission, maxScore: 100 };
      }
      maxScore[p.alias] = 100;
    }
  }

  const model = {
    mode,
    lowerIsBetter,
    startingScore,
    // Lower-is-better needs a default score from the admin page; without it the board is meaningless.
    needsStartingScore: lowerIsBetter && parsedStart == null,
    settings,
    title: settings.title || contest.name || 'Contest',
    subtitle: settings.subtitle,
    problems,
    freezeMs,
    hasFreeze: Number.isFinite(freezeMs),
    penaltyMinutes: Number(settings.penaltyMinutes) || 0,
    maxScore,
    minScore,
    icaic,
    icaicUseTestEval,
    awards: parseAwards(settings.awards),
    teams: [],
  };

  for (const t of teams.values()) {
    if (t.excluded) continue;
    if (!t.active && !settings.showInactive) continue;
    const cells = {};
    for (const p of problems) {
      const all = t.subs[p.alias];
      const before = all.filter((s) => !s.frozen);
      const evalAll = mode === 'icaic' && icaicUseTestEval ? (icaicSelected.get(`${t.id}|${p.alias}`) || []) : all;
      const evalBefore = evalAll.filter((s) => !s.frozen);
      const frozen = evalCell(model, p.alias, evalBefore);
      const final = evalCell(model, p.alias, evalAll);
      if (mode === 'icaic' && icaicUseTestEval) {
        frozen.attempts = before.length;
        final.attempts = all.length;
      }
      let pending = all.length - before.length;
      if (mode === 'icpc' && frozen.solved) pending = 0;
      if (lowerIsBetter) {
        if (minScore[p.alias] != null && frozen.bestMs != null && frozen.score <= minScore[p.alias]) pending = 0;
      } else if (mode === 'score') {
        if (maxScore[p.alias] > 0 && frozen.score >= maxScore[p.alias]) pending = 0;
      } else if (mode === 'icaic' && frozen.score >= 100) pending = 0;
      cells[p.alias] = { frozen, final, pending, triesBefore: before.length };
    }
    model.teams.push({ id: t.id, login: t.login, name: t.name, country: t.country, flag: t.flag, cells });
  }
  return model;
}

export function evalCell(model, alias, subs) {
  if (model.mode === 'icpc') {
    let rejected = 0;
    for (const s of subs) {
      if (ACCEPTED.has(s.verdict)) {
        const minute = Math.floor(s.timeMs / 60000);
        return { solved: true, minute, solveMs: s.timeMs, attempts: rejected + 1, penalty: minute + rejected * model.penaltyMinutes };
      }
      rejected++;
    }
    return { solved: false, attempts: rejected };
  }
  if (model.mode === 'icaic' && model.lowerIsBetter) {
    // Loss values: no normalization. Every team starts the task at the configured default and
    // only a valid, lower evaluated value improves it (the earlier submission wins a tie).
    let score = model.startingScore;
    let bestMs = null;
    for (const s of subs) {
      const evVerdict = model.icaicUseTestEval && s.testVerdict != null ? s.testVerdict : s.verdict;
      const evRaw = model.icaicUseTestEval ? s.testScore : s.rawScore;
      if (!isIcaicValidVerdict(evVerdict) || evRaw == null) continue;
      if (evRaw < score) { score = evRaw; bestMs = s.timeMs; }
    }
    const best = model.minScore?.[alias];
    return { score, bestMs, attempts: subs.length, full: bestMs != null && best != null && score <= best };
  }
  if (model.mode === 'icaic') {
    const cfg = model.icaic?.[alias] || { direction: 'higher', hasNorm: false, minScore: 0, maxScore: 100 };
    let bestScore = 0;
    let bestMs = null;
    for (const s of subs) {
      const evVerdict = model.icaicUseTestEval && s.testVerdict != null ? s.testVerdict : s.verdict;
      const evRaw = model.icaicUseTestEval ? s.testScore : s.rawScore;
      if (!isIcaicValidVerdict(evVerdict) || evRaw == null) continue;
      const subScore = toHigherIsBetter(evRaw, cfg.direction);
      let norm = 0;
      let beats = false;
      if (cfg.hasNorm) {
        const denom = cfg.maxScore - cfg.minScore;
        beats = subScore > cfg.minScore;
        norm = denom > 0 ? clamp100((100 * (subScore - cfg.minScore)) / denom) : 0;
      } else {
        norm = clamp100(subScore);
        beats = norm > 0;
      }
      // Strict '>' keeps the earlier submission when two earn the same final task score.
      if (beats && norm > bestScore) {
        bestScore = norm;
        bestMs = s.timeMs;
      }
    }
    return { score: bestScore, bestMs, attempts: subs.length, full: bestScore >= 100 };
  }
  if (model.lowerIsBetter) {
    // Every team starts the problem at the configured default; only a lower submission improves it.
    let score = model.startingScore;
    let bestMs = null;
    for (const s of subs) {
      if (s.rawScore != null && s.rawScore < score) {
        score = s.rawScore;
        bestMs = s.timeMs;
      }
    }
    const best = model.minScore?.[alias];
    return { score, bestMs, attempts: subs.length, full: bestMs != null && best != null && score <= best };
  }
  let score = 0;
  let bestMs = null;
  for (const s of subs) {
    if (s.score > score) { score = s.score; bestMs = s.timeMs; }
  }
  return { score, bestMs, attempts: subs.length, full: model.maxScore[alias] > 0 && score >= model.maxScore[alias] };
}

const key = (teamId, alias) => `${teamId}|${alias}`;

/** Current visible value of a cell given the set of revealed cells. */
export function cellView(team, alias, revealed) {
  const c = team.cells[alias];
  const isRevealed = c.pending === 0 || Boolean(revealed[key(team.id, alias)]);
  return { ...(isRevealed ? c.final : c.frozen), pending: isRevealed ? 0 : c.pending, triesBefore: c.triesBefore, revealed: isRevealed };
}

function totals(model, team, revealed) {
  if (model.mode === 'icpc') {
    let solved = 0, penalty = 0, lastMs = 0, pending = 0;
    for (const p of model.problems) {
      const v = cellView(team, p.alias, revealed);
      if (v.solved) { solved++; penalty += v.penalty; lastMs = Math.max(lastMs, v.solveMs); }
      if (v.pending) pending++;
    }
    return { solved, penalty, lastMs, pending };
  }
  if (model.mode === 'icaic') {
    let score = 0, totalTimeMs = 0, pending = 0;
    for (const p of model.problems) {
      const v = cellView(team, p.alias, revealed);
      score += v.score;
      if (v.bestMs != null) totalTimeMs += v.bestMs;
      if (v.pending) pending++;
    }
    // IEEE 754 double precision with no intermediate rounding.
    return { score, totalTimeMs, pending };
  }
  let score = 0, lastMs = 0, pending = 0;
  for (const p of model.problems) {
    const v = cellView(team, p.alias, revealed);
    score += v.score;
    if (v.bestMs != null && (model.lowerIsBetter ? v.score < model.startingScore : v.score > 0)) {
      lastMs = Math.max(lastMs, v.bestMs);
    }
    if (v.pending) pending++;
  }
  return { score: Math.round(score * 1e6) / 1e6, lastMs, pending };
}

function compareKey(model, a, b) {
  if (model.mode === 'icpc') return b.solved - a.solved || a.penalty - b.penalty;
  if (model.mode === 'icaic') {
    if (b.score !== a.score) return model.lowerIsBetter ? a.score - b.score : b.score - a.score;
    return a.totalTimeMs - b.totalTimeMs;
  }
  const d = model.lowerIsBetter ? a.score - b.score : b.score - a.score;
  if (d) return d;
  return model.settings.scoreTiebreak === 'lastImprovement' ? a.lastMs - b.lastMs : 0;
}

/** Returns teams ordered best-first (#1 first), each with { team, totals, place }. */
export function rank(model, revealed = {}) {
  const rows = model.teams.map((team) => ({ team, totals: totals(model, team, revealed) }));
  // Among tied teams, those with unrevealed cells go last: they are resolved first, so when the
  // cursor reaches a fully revealed team, nobody tied above it can still change its place.
  rows.sort((a, b) => compareKey(model, a.totals, b.totals)
    || (a.totals.pending > 0) - (b.totals.pending > 0)
    || a.team.name.localeCompare(b.team.name)
    || String(a.team.id).localeCompare(String(b.team.id)));
  rows.forEach((r, i) => {
    r.index = i;
    r.place = i > 0 && compareKey(model, rows[i - 1].totals, r.totals) === 0 ? rows[i - 1].place : i + 1;
  });
  return rows;
}

export function normalizeScoreDirection(value) {
  return value === 'lower' ? 'lower' : 'higher';
}

/** Default score for lower-is-better scoring: any finite number except 0, else null. */
export function parseStartingScore(value) {
  if (value == null || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

export function countPendingCells(model) {
  let n = 0;
  for (const t of model.teams) for (const p of model.problems) if (t.cells[p.alias].pending) n++;
  return n;
}

/**
 * ICPC resolver state machine. Each call to next() returns one visible action:
 *  - {type:'start'}                       cursor placed at the bottom
 *  - {type:'reveal', teamId, alias, ...}  one frozen cell of the cursor team is revealed
 *  - {type:'award', teamId, place, award} the cursor team is finalized inside an award range
 *  - {type:'done'}
 * The cursor walks from the last row upwards; a team below the cursor is final.
 */
export class Resolver {
  constructor(model) {
    this.model = model;
    this.history = [];
    this.state = { revealed: {}, awarded: {}, cursor: null, done: false };
  }

  ranking(revealed = this.state.revealed) {
    return rank(this.model, revealed);
  }

  snapshot() {
    return { revealed: { ...this.state.revealed }, awarded: { ...this.state.awarded }, cursor: this.state.cursor, done: this.state.done };
  }

  canUndo() { return this.history.length > 0; }

  undo() {
    if (!this.history.length) return false;
    this.state = this.history.pop();
    return true;
  }

  reset() {
    this.history = [];
    this.state = { revealed: {}, awarded: {}, cursor: null, done: false };
  }

  next() {
    if (this.state.done) return { type: 'done' };
    this.history.push(this.snapshot());
    const st = this.state;
    if (st.cursor == null) {
      st.cursor = this.model.teams.length - 1;
      if (st.cursor >= 0) return { type: 'start' };
    }
    while (st.cursor >= 0) {
      const rows = this.ranking();
      const row = rows[st.cursor];
      const alias = this.model.problems.map((p) => p.alias).find((a) => cellView(row.team, a, st.revealed).pending);
      if (alias) {
        const before = cellView(row.team, alias, st.revealed);
        st.revealed[key(row.team.id, alias)] = true;
        const after = cellView(row.team, alias, st.revealed);
        const newIndex = this.ranking().findIndex((r) => r.team.id === row.team.id);
        return { type: 'reveal', teamId: row.team.id, alias, before, after, fromIndex: st.cursor, toIndex: newIndex };
      }
      if (!st.awarded[row.team.id]) {
        const award = awardForPlace(this.model.awards, row.place);
        if (award) {
          st.awarded[row.team.id] = true;
          return { type: 'award', teamId: row.team.id, place: row.place, award, totals: row.totals, team: row.team };
        }
      }
      st.cursor--;
    }
    st.done = true;
    st.cursor = null;
    return { type: 'done' };
  }

  /**
   * Instantly resolves everything below the award zone (places worse than every award range),
   * stopping as soon as the cursor team could finish inside an award range, so the exciting part
   * is still revealed step by step. Returns the last action, or null if nothing was done.
   */
  fastForward() {
    const maxPlace = Math.max(0, ...this.model.awards.map((a) => a.to));
    let act = null;
    while (!this.state.done) {
      if (this.state.cursor != null && this.state.cursor >= 0) {
        const row = this.ranking()[this.state.cursor];
        if (row && row.place <= maxPlace) break;
      }
      const step = this.next();
      if (step.type === 'reveal') {
        const place = this.ranking().find((r) => r.team.id === step.teamId).place;
        if (place <= maxPlace) { this.undo(); break; } // a jump into the award zone deserves animation
      }
      act = step;
      if (act.type === 'award' || act.type === 'done') break;
    }
    return act;
  }

  /** Cursor team id (the team being resolved), or null. */
  cursorTeamId() {
    if (this.state.cursor == null || this.state.cursor < 0) return null;
    return this.ranking()[this.state.cursor]?.team.id ?? null;
  }
}

export function formatScore(x, mode = 'score') {
  if (x == null) return '';
  if (mode === 'icaic') return Number(x).toFixed(4);
  const r = Math.round(x * 100) / 100;
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/0$/, '');
}

export function formatMinutes(min) {
  const h = Math.floor(min / 60);
  const m = Math.floor(min % 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

export function formatTimeMs(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const hm = `${h}:${String(m).padStart(2, '0')}`;
  return s ? `${hm}:${String(s).padStart(2, '0')}` : hm;
}
