// Scoring + resolver engine. Pure ES module, used by the browser and by the Node tests/server.

export const DEFAULT_SETTINGS = {
  title: '',                 // overrides the contest name on screen
  subtitle: 'Final Results',
  mode: 'auto',              // 'auto' | 'icpc' | 'score'
  durationMinutes: '',       // contest duration in minutes; '' = use the contest's duration (or unlimited)
  freezeMinutes: '',         // minutes from start; '' = use the contest's freezeTime
  penaltyMinutes: 20,        // ICPC penalty per rejected attempt
  countCE: false,            // count compilation errors as rejected attempts
  scoreTiebreak: 'none',     // score mode: 'none' (shared place) | 'lastImprovement'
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
  if (settings.mode === 'icpc' || settings.mode === 'score') return settings.mode;
  const plugin = String(contest?.standingsPlugin || 'acm').toLowerCase();
  return plugin === 'acm' || plugin === 'shad' ? 'icpc' : 'score';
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

/** Builds the immutable contest model from cached data + settings. */
export function buildModel(data, settingsIn = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...settingsIn };
  const contest = data.contest || {};
  const mode = resolveMode(settings, contest);
  let durationMs = contest.duration ? contest.duration * 1000 : Infinity;
  if (settings.durationMinutes !== '' && settings.durationMinutes != null && Number.isFinite(Number(settings.durationMinutes)) && Number(settings.durationMinutes) > 0) {
    durationMs = Number(settings.durationMinutes) * 60000;
  }

  let freezeMs = Infinity;
  if (settings.freezeMinutes !== '' && settings.freezeMinutes != null && Number.isFinite(Number(settings.freezeMinutes))) {
    freezeMs = Number(settings.freezeMinutes) * 60000;
  } else if (contest.freezeTime != null && contest.freezeTime > 0 && contest.freezeTime * 1000 < durationMs) {
    freezeMs = contest.freezeTime * 1000;
  }

  const excluded = new Set(parseLines(settings.excluded).map((s) => s.toLowerCase()));
  const names = parseNameOverrides(settings.nameOverrides);
  const problems = (data.problems || []).map((p) => ({ alias: p.alias, name: p.name || p.alias }));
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
  const maxScore = {};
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
    team.subs[s.problem].push({ id: s.id, timeMs: s.timeMs, verdict: v, score: Number(s.score) || 0, frozen: s.timeMs >= freezeMs });
    if (Number(s.score) > (maxScore[s.problem] ?? 0)) maxScore[s.problem] = Number(s.score);
  }

  const model = {
    mode,
    settings,
    title: settings.title || contest.name || 'Contest',
    subtitle: settings.subtitle,
    problems,
    freezeMs,
    hasFreeze: Number.isFinite(freezeMs),
    penaltyMinutes: Number(settings.penaltyMinutes) || 0,
    maxScore,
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
      const frozen = evalCell(model, p.alias, before);
      const final = evalCell(model, p.alias, all);
      let pending = all.length - before.length;
      if (mode === 'icpc' && frozen.solved) pending = 0;
      if (mode === 'score' && maxScore[p.alias] > 0 && frozen.score >= maxScore[p.alias]) pending = 0;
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
    if (v.score > 0 && v.bestMs != null) lastMs = Math.max(lastMs, v.bestMs);
    if (v.pending) pending++;
  }
  return { score: Math.round(score * 1e6) / 1e6, lastMs, pending };
}

function compareKey(model, a, b) {
  if (model.mode === 'icpc') return b.solved - a.solved || a.penalty - b.penalty;
  const d = b.score - a.score;
  if (d) return d;
  return model.settings.scoreTiebreak === 'lastImprovement' ? a.lastMs - b.lastMs : 0;
}

/** Returns teams ordered best-first, each with { team, totals, place }. */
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

export function formatScore(x) {
  if (x == null) return '';
  const r = Math.round(x * 100) / 100;
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/0$/, '');
}

export function formatMinutes(min) {
  const h = Math.floor(min / 60);
  const m = Math.floor(min % 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

/**
 * Compares the model's computed final standings (with all frozen cells revealed)
 * against an optional expected final leaderboard for parity checking.
 */
export function checkParity(model, expectedStandings) {
  if (!Array.isArray(expectedStandings) || expectedStandings.length === 0) return null;

  const all = {};
  for (const t of model.teams) for (const p of model.problems) all[`${t.id}|${p.alias}`] = true;
  const computed = rank(model, all);

  const byLogin = new Map();
  const byId = new Map();
  expectedStandings.forEach((row, idx) => {
    const entry = { ...row, _idx: idx };
    if (row.login) byLogin.set(String(row.login).trim().toLowerCase(), entry);
    if (row.participantId != null) byId.set(String(row.participantId).trim().toLowerCase(), entry);
  });

  const matchedExpectedIdx = new Set();
  const byTeamId = new Map();
  let matched = 0;
  let mismatched = 0;
  let extra = 0;

  for (const r of computed) {
    const loginKey = String(r.team.login || '').trim().toLowerCase();
    const idKey = String(r.team.id ?? '').trim().toLowerCase();
    const exp = (loginKey && byLogin.get(loginKey)) || (idKey && byId.get(idKey)) || (idKey && byLogin.get(idKey)) || null;

    if (!exp) {
      extra++;
      byTeamId.set(r.team.id, { status: 'extra', expected: null, diffs: ['not in expected leaderboard'] });
      continue;
    }

    matchedExpectedIdx.add(exp._idx);
    const diffs = [];

    if (exp.place != null && r.place !== Number(exp.place)) {
      diffs.push(`place: got ${r.place}, expected ${exp.place}`);
    }

    if (model.mode === 'icpc') {
      const expSolved = exp.solved != null ? Number(exp.solved) : (typeof exp.score === 'number' ? exp.score : null);
      if (expSolved != null && Number.isFinite(expSolved) && r.totals.solved !== expSolved) {
        diffs.push(`solved: got ${r.totals.solved}, expected ${expSolved}`);
      }
      if (exp.penalty != null && Number.isFinite(Number(exp.penalty)) && r.totals.penalty !== Number(exp.penalty)) {
        diffs.push(`penalty: got ${r.totals.penalty}, expected ${exp.penalty}`);
      }
    } else {
      const expScore = typeof exp.score === 'number' ? exp.score : (exp.score != null && Number.isFinite(Number(exp.score)) ? Number(exp.score) : null);
      if (expScore != null && Math.abs(r.totals.score - expScore) > 1e-4) {
        diffs.push(`score: got ${formatScore(r.totals.score)}, expected ${formatScore(expScore)}`);
      }
    }

    if (diffs.length === 0) {
      matched++;
      byTeamId.set(r.team.id, { status: 'match', expected: exp, diffs: [] });
    } else {
      mismatched++;
      byTeamId.set(r.team.id, { status: 'mismatch', expected: exp, diffs });
    }
  }

  const missingRows = expectedStandings.filter((_, idx) => !matchedExpectedIdx.has(idx));
  const missing = missingRows.length;

  return {
    ok: mismatched === 0 && missing === 0 && extra === 0,
    matched,
    mismatched,
    missing,
    extra,
    totalExpected: expectedStandings.length,
    totalComputed: computed.length,
    byTeamId,
    missingRows,
  };
}
