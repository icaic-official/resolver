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
  scoreDirection: 'higher',  // score mode only: 'higher' (ascending scores, #1 = highest total)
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

const num = (x) => (x != null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null);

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
  // The direction applies to plain scoring only: ICPC and ICAIC define their own ordering
  // (ICAIC sets the metric direction per task and always ranks the higher normalized total first).
  const lowerIsBetter = mode === 'score' && normalizeScoreDirection(settings.scoreDirection) === 'lower';
  const parsedStart = lowerIsBetter ? parseStartingScore(settings.startingScore) : null;
  const startingScore = parsedStart ?? 0;
  const maxScore = {};
  const minScore = {};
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
    // `testScore` is the submission's score (`score` in caches saved before the rename).
    const rawScore = num(s.testScore ?? s.score);
    const valScore = num(s.valScore);
    team.subs[s.problem].push({
      id: s.id,
      timeMs: s.timeMs,
      verdict: v,
      score: rawScore ?? 0,
      rawScore,
      valScore,
      flagged: Boolean(s.flagged ?? s.selected),
      frozen: s.timeMs >= freezeMs,
    });
    if (rawScore != null) {
      if (rawScore > (maxScore[s.problem] ?? 0)) maxScore[s.problem] = rawScore;
      if (minScore[s.problem] == null || rawScore < minScore[s.problem]) minScore[s.problem] = rawScore;
    }
  }

  // ICAIC: per-task normalization targets. Validation scores are normalized over the submissions
  // before the freeze (what the staged board shows); test scores over all flagged submissions.
  const icaic = {};
  if (mode === 'icaic') {
    const activeTeams = [...teams.values()].filter((t) => !t.excluded && (t.active || settings.showInactive));
    for (const p of problems) {
      const ov = icaicOverrides.get(p.alias);
      const direction = (ov?.direction || p.direction || 'higher').toLowerCase() === 'lower' ? 'lower' : 'higher';
      const baseline = ov ? ov.baseline : (p.baseline != null && Number.isFinite(Number(p.baseline)) ? Number(p.baseline) : null);
      const sc = ov ? ov.sc : (p.sc != null && Number.isFinite(Number(p.sc)) ? Number(p.sc) : null);
      const hasNorm = baseline != null && sc != null;
      let valMax = null;
      let testMax = null;
      for (const t of activeTeams) {
        for (const sub of t.subs[p.alias]) {
          if (!isIcaicValidVerdict(sub.verdict)) continue;
          if (!sub.frozen && sub.valScore != null) {
            const x = toHigherIsBetter(sub.valScore, direction);
            if (valMax == null || x > valMax) valMax = x;
          }
          if (sub.flagged && sub.rawScore != null) {
            const x = toHigherIsBetter(sub.rawScore, direction);
            if (testMax == null || x > testMax) testMax = x;
          }
        }
      }
      const minS = hasNorm ? toHigherIsBetter(baseline, direction) : 0;
      const scScore = hasNorm ? toHigherIsBetter(sc, direction) : 100;
      const referenceScore = hasNorm ? minS + 0.9 * (scScore - minS) : 100;
      const target = (m) => (hasNorm ? (m != null ? Math.max(referenceScore, m) : referenceScore) : 100);
      icaic[p.alias] = {
        direction, hasNorm, minScore: minS, scScore, referenceScore,
        valMaxSubmission: valMax, valMaxScore: target(valMax),
        testMaxSubmission: testMax, testMaxScore: target(testMax),
      };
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
    steps: [],
    awards: parseAwards(settings.awards),
    teams: [],
  };

  for (const t of teams.values()) {
    if (t.excluded) continue;
    if (!t.active && !settings.showInactive) continue;
    if (mode === 'icaic') {
      model.teams.push({ id: t.id, login: t.login, name: t.name, country: t.country, flag: t.flag, cells: {}, icaic: icaicTeam(model, t) });
      continue;
    }
    const cells = {};
    for (const p of problems) {
      const all = t.subs[p.alias];
      const before = all.filter((s) => !s.frozen);
      const frozen = evalCell(model, p.alias, before);
      const final = evalCell(model, p.alias, all);
      let pending = all.length - before.length;
      if (mode === 'icpc' && frozen.solved) pending = 0;
      if (lowerIsBetter) {
        if (minScore[p.alias] != null && frozen.bestMs != null && frozen.score <= minScore[p.alias]) pending = 0;
      } else if (maxScore[p.alias] > 0 && frozen.score >= maxScore[p.alias]) pending = 0;
      cells[p.alias] = { frozen, final, pending, triesBefore: before.length };
    }
    model.teams.push({ id: t.id, login: t.login, name: t.name, country: t.country, flag: t.flag, cells });
  }
  if (mode === 'icaic') model.steps = buildIcaicSteps(model);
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
  const d = model.lowerIsBetter ? a.score - b.score : b.score - a.score;
  if (d) return d;
  return model.settings.scoreTiebreak === 'lastImprovement' ? a.lastMs - b.lastMs : 0;
}

/** Returns teams ordered best-first (#1 first), each with { team, totals, place }. ICPC and scoring modes only. */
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
  if (model.mode === 'icaic') return model.steps.filter((s) => s.type === 'reveal').length;
  let n = 0;
  for (const t of model.teams) for (const p of model.problems) if (t.cells[p.alias].pending) n++;
  return n;
}

/**
 * ICPC / scoring resolver state machine (ICAIC uses StagedResolver). Each call to next() returns one visible action:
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

// ───────────────────────── ICAIC staged resolver ─────────────────────────

function icaicNorm(cfg, x, maxScore) {
  if (!cfg.hasNorm) return clamp100(x);
  const denom = maxScore - cfg.minScore;
  return denom > 0 ? clamp100((100 * (x - cfg.minScore)) / denom) : 0;
}

/**
 * Per-team ICAIC data:
 *  val[alias]     – best validation result before the freeze: { raw, x, norm, ms } or null
 *  flagged[alias] – flagged submissions in chronological order: { id, timeMs, frozen, score },
 *                   score being the normalized test score (0 for a failed or unscored run)
 *  pre[alias]     – standing from the flagged submissions before the freeze: { has, score, ms }
 */
function icaicTeam(model, t) {
  const val = {}, flagged = {}, pre = {};
  for (const p of model.problems) {
    const cfg = model.icaic[p.alias];
    let best = null;
    const list = [];
    const before = { has: false, score: 0, ms: null };
    for (const s of t.subs[p.alias]) {
      const valid = isIcaicValidVerdict(s.verdict);
      if (!s.frozen && valid && s.valScore != null) {
        const x = toHigherIsBetter(s.valScore, cfg.direction);
        // Strict '>' keeps the earlier submission when two have the same score.
        if (!best || x > best.x) best = { raw: s.valScore, x, ms: s.timeMs };
      }
      if (!s.flagged) continue;
      const score = valid && s.rawScore != null
        ? icaicNorm(cfg, toHigherIsBetter(s.rawScore, cfg.direction), cfg.testMaxScore)
        : 0;
      list.push({ id: s.id, timeMs: s.timeMs, frozen: s.frozen, score });
      if (s.frozen) continue;
      before.has = true;
      if (score > before.score) { before.score = score; before.ms = s.timeMs; }
    }
    val[p.alias] = best ? { ...best, norm: icaicNorm(cfg, best.x, cfg.valMaxScore) } : null;
    flagged[p.alias] = list;
    pre[p.alias] = before;
  }
  return { val, flagged, pre };
}

/**
 * The whole ceremony as a fixed list of steps:
 *  - {type:'val', raw:true,  shown:1, alias}   raw validation score of the first task, everyone reordered
 *  - {type:'val', raw:false, shown:k, alias}   first k tasks normalized, everyone reordered by their sum
 *  - {type:'promote'}                          teams with flagged submissions before the freeze move to
 *                                              the top, ordered by their test (actual) total
 *  - {type:'reveal', teamId, alias, before, after, timeMs, subId}
 *                                              one flagged submission after the freeze, chronological;
 *                                              those that do not beat the team's standing are skipped
 *  - {type:'award', teamId, place, award, team, totals}  award cards, last award place first
 */
function buildIcaicSteps(model) {
  const steps = [];
  const problems = model.problems;
  if (!problems.length || !model.teams.length) return steps;
  steps.push({ type: 'val', raw: true, shown: 1, alias: problems[0].alias });
  problems.forEach((p, i) => steps.push({ type: 'val', raw: false, shown: i + 1, alias: p.alias }));
  steps.push({ type: 'promote' });

  const events = [];
  const cur = new Map();
  for (const team of model.teams) {
    for (const p of problems) {
      cur.set(key(team.id, p.alias), { ...team.icaic.pre[p.alias] });
      for (const f of team.icaic.flagged[p.alias]) if (f.frozen) events.push({ team, alias: p.alias, f });
    }
  }
  const cmpId = (a, b) => (typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true }));
  events.sort((a, b) => a.f.timeMs - b.f.timeMs || cmpId(a.f.id, b.f.id));
  for (const { team, alias, f } of events) {
    const k = key(team.id, alias);
    const before = cur.get(k);
    // Not better than what the team already holds: skipped. A team's first flagged result on a
    // task is always shown, even when it scores 0.
    if (before.has && f.score <= before.score) continue;
    const after = f.score > before.score
      ? { has: true, score: f.score, ms: f.timeMs }
      : { has: true, score: before.score, ms: before.ms };
    cur.set(k, after);
    steps.push({ type: 'reveal', teamId: team.id, alias, timeMs: f.timeMs, subId: f.id, before, after });
  }

  const final = icaicView(model, steps.length, steps).rows;
  for (let i = final.length - 1; i >= 0; i--) {
    const row = final[i];
    const award = row.promoted ? awardForPlace(model.awards, row.place) : null;
    if (award) steps.push({ type: 'award', teamId: row.team.id, place: row.place, award, team: row.team, totals: row.totals });
  }
  return steps;
}

/**
 * The board after `pos` steps. Returns { phase, pos, step, rows, awarded } where phase is
 * 'start' (alphabetical, nothing shown) | 'val' (validation scores) | 'test' (flagged test scores),
 * and rows are ordered top to bottom, each
 *   { team, index, place, promoted, totals, cells }
 * place is null at the start; totals ({ score, totalTimeMs }) is null until the team has a
 * flagged result on the board; cells[alias] is { kind, score, raw } with kind one of
 * 'hidden' | 'val-raw' | 'val' | 'test' | 'pending' (flagged result still to be revealed) | 'none'.
 */
export function icaicView(model, pos = 0, steps = model.steps) {
  pos = Math.max(0, Math.min(steps.length, Math.floor(pos) || 0));
  const problems = model.problems;
  const step = pos > 0 ? steps[pos - 1] : null;
  const promoteIdx = steps.findIndex((s) => s.type === 'promote');
  const inTest = promoteIdx !== -1 && pos > promoteIdx;
  const valStep = inTest ? steps[promoteIdx - 1] : step;
  const byName = (a, b) => a.team.name.localeCompare(b.team.name) || String(a.team.id).localeCompare(String(b.team.id));

  const rows = model.teams.map((team) => ({ team, index: 0, place: null, promoted: false, totals: null, cells: {} }));
  const shown = valStep ? problems.slice(0, valStep.shown) : [];
  for (const r of rows) {
    const v = r.team.icaic.val;
    if (valStep?.raw) {
      const a = v[shown[0].alias];
      r.val = a ? { has: 1, score: a.x, timeMs: a.ms } : { has: 0, score: 0, timeMs: 0 };
    } else {
      r.val = { has: 1, score: 0, timeMs: 0 };
      for (const p of shown) {
        const a = v[p.alias];
        if (!a) continue;
        r.val.score += a.norm;
        if (a.norm > 0) r.val.timeMs += a.ms;
      }
    }
  }
  const cmpVal = (a, b) => b.val.has - a.val.has || b.val.score - a.val.score || a.val.timeMs - b.val.timeMs;
  rows.sort((a, b) => cmpVal(a, b) || byName(a, b));

  if (!inTest) {
    rows.forEach((r, i) => {
      r.index = i;
      if (valStep) r.place = i > 0 && cmpVal(rows[i - 1], r) === 0 ? rows[i - 1].place : i + 1;
      problems.forEach((p, j) => {
        const a = r.team.icaic.val[p.alias];
        r.cells[p.alias] = j < shown.length
          ? { kind: valStep.raw ? 'val-raw' : 'val', score: a ? a.norm : null, raw: a ? a.raw : null }
          : { kind: 'hidden', score: null, raw: null };
      });
    });
    return { phase: pos === 0 ? 'start' : 'val', pos, step, rows, awarded: new Set() };
  }

  const state = new Map();
  for (const team of model.teams) for (const p of problems) state.set(key(team.id, p.alias), team.icaic.pre[p.alias]);
  const pending = new Set();
  const awarded = new Set();
  for (let i = promoteIdx + 1; i < steps.length; i++) {
    const s = steps[i];
    if (s.type === 'reveal') {
      const k = key(s.teamId, s.alias);
      if (i < pos) state.set(k, s.after);
      else if (!state.get(k).has) pending.add(k);
    } else if (s.type === 'award' && i < pos) awarded.add(s.teamId);
  }
  rows.forEach((r, i) => {
    r.valIndex = i;
    let score = 0, totalTimeMs = 0;
    for (const p of problems) {
      const k = key(r.team.id, p.alias);
      const c = state.get(k);
      if (c.has) {
        r.promoted = true;
        score += c.score;
        if (c.score > 0 && c.ms != null) totalTimeMs += c.ms;
        r.cells[p.alias] = { kind: 'test', score: c.score, raw: null };
      } else {
        r.cells[p.alias] = { kind: pending.has(k) ? 'pending' : 'none', score: null, raw: null };
      }
    }
    // IEEE 754 double precision with no intermediate rounding.
    if (r.promoted) r.totals = { score, totalTimeMs };
  });
  // Teams with a flagged result first: higher total, then lower total submission time. The
  // others keep their validation order below them.
  const cmpTest = (a, b) => {
    if (a.promoted !== b.promoted) return a.promoted ? -1 : 1;
    if (!a.promoted) return a.valIndex - b.valIndex;
    return b.totals.score - a.totals.score || a.totals.totalTimeMs - b.totals.totalTimeMs;
  };
  rows.sort((a, b) => cmpTest(a, b) || byName(a, b));
  rows.forEach((r, i) => {
    r.index = i;
    r.place = i > 0 && r.promoted && cmpTest(rows[i - 1], r) === 0 ? rows[i - 1].place : i + 1;
  });
  return { phase: 'test', pos, step, rows, awarded };
}

/**
 * Walks the ICAIC step list. Same surface as Resolver where the screen needs it: next(), undo(),
 * reset(), fastForward(), and a JSON-serializable `state` ({ pos, done }).
 */
export class StagedResolver {
  constructor(model) {
    this.model = model;
    this.steps = model.steps;
    this.reset();
  }

  reset() { this.state = { pos: 0, done: this.steps.length === 0 }; }

  setPos(pos) {
    const p = Math.max(0, Math.min(this.steps.length, Math.floor(Number(pos)) || 0));
    this.state = { pos: p, done: p >= this.steps.length };
  }

  view(pos = this.state.pos) { return icaicView(this.model, pos); }

  canUndo() { return this.state.pos > 0; }

  undo() {
    if (!this.canUndo()) return false;
    this.setPos(this.state.pos - 1);
    return true;
  }

  next() {
    if (this.state.done) return { type: 'done' };
    const step = this.steps[this.state.pos];
    this.setPos(this.state.pos + 1);
    return step;
  }

  /**
   * Jumps to the end of the current part: through the promotion while the validation scores are
   * being shown, then past the remaining reveals (stopping before the awards). Returns the last
   * step applied, or null if there was nothing to skip.
   */
  fastForward() {
    const promote = this.steps.findIndex((s) => s.type === 'promote') + 1;
    const firstAward = this.steps.findIndex((s) => s.type === 'award');
    const revealsEnd = firstAward === -1 ? this.steps.length : firstAward;
    const target = this.state.pos < promote ? promote : revealsEnd;
    if (target <= this.state.pos) return null;
    this.setPos(target);
    return this.steps[target - 1];
  }
}

export function formatScore(x, mode = 'score') {
  if (x == null) return '';
  if (mode === 'icaic') return Number(x).toFixed(4);
  if (mode === 'raw') return String(Math.round(Number(x) * 1e4) / 1e4);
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
