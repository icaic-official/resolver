// ICAIC scoring + staged resolver engine. Pure ES module, used by the browser and by the Node tests.

export const DEFAULT_SETTINGS = {
  year: '',                  // contest year for the default title; '' = the current year
  titleOverride: '',         // replaces the default title "ICAIC <year>"
  subtitleOverride: '',      // replaces the default subtitle "Individual Contest" / "Team Contest"
  durationMinutes: '',       // contest duration (HH:MM:SS, HH:MM, or minutes); '' = use the contest's duration (or unlimited)
  freezeMinutes: '',         // freeze time from start (HH:MM:SS, HH:MM, or minutes); '' = contest start (everything hidden)
  contestType: 'team',       // 'individual' or 'team': names the contestants on screen
  includeAfterEnd: false,    // count submissions after the contest end (upsolving)
  includeVirtual: false,     // include virtual participations in standings
  showInactive: false,       // show registered participants without submissions
  referenceScores: [],       // Scicomm Reference Scores per task and contest: { alias, contest, name, direction, valMin, valSc, testMin, testSc } (raw metrics)
  referenceFileName: '',     // name of the file the reference scores came from, for the admin page
  excluded: '',              // logins or participant ids, one per line
  nameOverrides: '',         // "login = Display Name" per line
  autoplayMs: 1200,
  sound: false,              // the resolver plays its music and sound effects (off: silent, M does nothing)
  debug: false,              // resolver shows each participant's validation score per task and validation total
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
export const normVerdict = (v) => String(v ?? '').trim().toUpperCase();
/** Yandex Contest's verdict for an accepted run, the only one that scores (rules 2.7). */
const ACCEPTED = new Set(['OK']);

/**
 * Whether a verdict is one of Yandex Contest's. Any other is counted as a failed run (no score),
 * and the import says so (import.js).
 */
export function isKnownVerdict(v) {
  const n = normVerdict(v);
  return ACCEPTED.has(n) || PENDING.has(n) || COMPILE_ERRORS.has(n) || IGNORED.has(n) || FAILED.has(n);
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

export const CONTEST_TYPES = {
  individual: { label: 'Individual', participant: 'Participant', participants: 'participants' },
  team: { label: 'Team', participant: 'Team', participants: 'teams' },
};

export const normContestType = (t) => (t === 'individual' ? 'individual' : 'team');

/** The reference scores of one contest type; rows without a contest (older files) apply to both. */
export const referencesForContest = (refs, contestType) => (Array.isArray(refs) ? refs : [])
  .filter((r) => r && (!r.contest || normContestType(r.contest) === normContestType(contestType)));

export const contestYear = (year, now = new Date()) => String(year ?? '').trim() || String(now.getFullYear());

/** Title and subtitle on screen: "ICAIC <year>" and "<Type> Contest", unless overridden. */
export function contestHeadings(settings = {}, now = new Date()) {
  const type = CONTEST_TYPES[normContestType(settings.contestType)];
  return {
    defaultTitle: `ICAIC ${contestYear(settings.year, now)}`,
    defaultSubtitle: `${type.label} Contest`,
    title: String(settings.titleOverride ?? '').trim() || `ICAIC ${contestYear(settings.year, now)}`,
    subtitle: String(settings.subtitleOverride ?? '').trim() || `${type.label} Contest`,
  };
}

const num = (x) => (x != null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null);

/** A run that scores: accepted. Failed runs, and runs with a verdict that is not Yandex's, do not. */
function isValidVerdict(v) {
  return ACCEPTED.has(v);
}

function toHigherIsBetter(raw, direction) {
  return direction === 'lower' ? -raw : raw;
}

function clamp100(x) {
  if (!Number.isFinite(x)) return 0;
  return x < 0 ? 0 : x > 100 ? 100 : x;
}

/**
 * Contest rules 3.1: a planned allocation of 4 gold, 4 silver and 4 bronze medals by final rank.
 * Participants sharing a range of places across a medal boundary all receive the higher medal,
 * so a medal goes by the first place of the range and the counts may exceed the plan.
 */
export const MEDALS = [
  { key: 'gold', title: 'Gold', from: 1, to: 4, color: '#fbbf24' },
  { key: 'silver', title: 'Silver', from: 5, to: 8, color: '#c9d1dc' },
  { key: 'bronze', title: 'Bronze', from: 9, to: 12, color: '#d08a4a' },
];

export function medalForPlace(place) {
  return MEDALS.find((m) => place >= m.from && place <= m.to) || null;
}

/**
 * Numbers the sorted rows. Rows for which tied(previous, row) holds share a rank, the first place
 * of the range they take up between them, and the ranks after them are skipped: two rows tied
 * after three others are both on place 4 (placeEnd 5), and the row below them is on place 6.
 */
function assignPlaces(rows, tied) {
  for (let i = 0; i < rows.length;) {
    let j = i + 1;
    while (j < rows.length && tied(rows[j - 1], rows[j])) j++;
    for (let k = i; k < j; k++) {
      rows[k].place = i + 1;
      rows[k].placeEnd = j;
    }
    i = j;
  }
}

/**
 * The place as shown on the board: tied rows all show the first place of the range they share,
 * so two rows tied after three others both show "4" and the row below them "6".
 */
export function formatPlace(row) {
  return row?.place == null ? '' : String(row.place);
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
  let durationMs = contest.duration ? contest.duration * 1000 : Infinity;
  const parsedDuration = parseFreezeMs(settings.durationMinutes);
  if (parsedDuration > 0) durationMs = parsedDuration;

  // The scoreboard freeze. Without one every submission counts as made after it: the validation
  // stages have nothing to show and every flagged submission is revealed one by one.
  const parsedFreeze = parseFreezeMs(settings.freezeMinutes);
  const freezeMs = parsedFreeze != null && Number.isFinite(parsedFreeze) ? parsedFreeze : 0;

  const excluded = new Set(parseLines(settings.excluded).map((s) => s.toLowerCase()));
  const names = parseNameOverrides(settings.nameOverrides);
  // Per-task normalization references, most specific first: the "icaicTasks" lines (only honored
  // when passed in directly, by tests), the Scicomm Reference Scores loaded in the admin page
  // (separate Min/SC scores for the validation and the test data; only the rows of the chosen
  // contest type), then the data's own
  // baseline/sc (demo data), which serve both stages.
  const icaicOverrides = parseIcaicTasks(settingsIn.icaicTasks);
  const references = new Map();
  for (const r of referencesForContest(settings.referenceScores, settings.contestType)) {
    if (r && r.alias != null) references.set(String(r.alias).trim().toLowerCase(), r);
  }
  const referenceFor = (alias) => references.get(String(alias).trim().toLowerCase());
  const problems = (data.problems || []).map((p) => ({
    alias: p.alias,
    name: (p.name && p.name !== p.alias ? p.name : referenceFor(p.alias)?.name) || p.alias,
    direction: p.direction,
    baseline: p.baseline ?? null,
    sc: p.sc ?? null,
  }));
  const aliases = new Set(problems.map((p) => p.alias));

  const teams = new Map();
  const isExcluded = (p) => (!settings.includeVirtual && Boolean(p.virtual))
    || excluded.has(String(p.id).toLowerCase())
    || (p.login && excluded.has(p.login.toLowerCase()));
  const addTeam = (p) => {
    if (teams.has(p.id)) return teams.get(p.id);
    const login = p.login || '';
    const t = {
      id: p.id,
      login,
      name: names.get(login.toLowerCase()) || names.get(String(p.id).toLowerCase()) || p.name || login || `#${p.id}`,
      subs: Object.fromEntries(problems.map((pr) => [pr.alias, []])),
      excluded: isExcluded(p),
      active: false,
    };
    teams.set(p.id, t);
    return t;
  };
  for (const p of data.participants || []) addTeam(p);

  const subs = [...(data.submissions || [])].sort((a, b) => a.timeMs - b.timeMs || cmpId(a.id, b.id));
  for (const s of subs) {
    if (!aliases.has(s.problem)) continue;
    const v = normVerdict(s.verdict);
    if (PENDING.has(v) || IGNORED.has(v)) continue;
    // Rules 2.7: submissions made before the deadline; one at the end itself is too late.
    if (s.timeMs >= durationMs && !settings.includeAfterEnd) continue;
    if (s.timeMs < 0) continue;
    const team = addTeam({ id: s.participantId, login: '', name: '' });
    if (team.excluded) continue;
    team.active = true;
    team.subs[s.problem].push({
      id: s.id,
      // The time from the contest start: also the submission time of the ranking (rules 2.8).
      timeMs: s.timeMs,
      verdict: v,
      testScore: num(s.testScore),
      valScore: num(s.valScore),
      flagged: Boolean(s.flagged),
      frozen: s.timeMs >= freezeMs,
    });
  }
  const shown = [...teams.values()].filter((t) => !t.excluded && (t.active || settings.showInactive));

  // Per-task normalization targets (contest rules 2.8), separately for the validation and the test
  // data. Validation scores are normalized over the submissions before the freeze (what the staged
  // board shows), and separately over the flagged ones of the whole contest (`valAll`: the
  // validation order of the test stages, and debug mode); test scores over all flagged submissions.
  const icaic = {};
  for (const p of problems) {
    const ov = icaicOverrides.get(p.alias);
    const ref = referenceFor(p.alias);
    const src = ov
      ? { direction: ov.direction, valMin: ov.baseline, valSc: ov.sc, testMin: ov.baseline, testSc: ov.sc }
      : ref || { direction: p.direction, valMin: p.baseline, valSc: p.sc, testMin: p.baseline, testSc: p.sc };
    const direction = String(src.direction || 'higher').toLowerCase() === 'lower' ? 'lower' : 'higher';
    let valMax = null;
    let valAllMax = null;
    let testMax = null;
    for (const t of shown) {
      for (const sub of t.subs[p.alias]) {
        // A run's validation score counts whatever its verdict, as on Yandex Contest's public
        // standings (a failed run can have one); only an accepted run's test score counts.
        if (sub.valScore != null) {
          const x = toHigherIsBetter(sub.valScore, direction);
          if (!sub.frozen && (valMax == null || x > valMax)) valMax = x;
          if (sub.flagged && (valAllMax == null || x > valAllMax)) valAllMax = x;
        }
        if (!isValidVerdict(sub.verdict)) continue;
        if (sub.flagged && sub.testScore != null) {
          const x = toHigherIsBetter(sub.testScore, direction);
          if (testMax == null || x > testMax) testMax = x;
        }
      }
    }
    // Reference_Score = Min_Score + 0.9 × (SC_Score - Min_Score); Max_Score = max(Reference_Score,
    // Max_Submission), or Reference_Score alone when there is no valid submission.
    const stage = (minRaw, scRaw, maxSubmission) => {
      const hasNorm = num(minRaw) != null && num(scRaw) != null;
      if (!hasNorm) return { hasNorm, minScore: 0, scScore: 100, referenceScore: 100, maxSubmission, maxScore: 100 };
      const minScore = toHigherIsBetter(num(minRaw), direction);
      const scScore = toHigherIsBetter(num(scRaw), direction);
      const referenceScore = minScore + 0.9 * (scScore - minScore);
      const maxScore = maxSubmission != null ? Math.max(referenceScore, maxSubmission) : referenceScore;
      return { hasNorm, minScore, scScore, referenceScore, maxSubmission, maxScore };
    };
    icaic[p.alias] = {
      direction,
      val: stage(src.valMin, src.valSc, valMax),
      valAll: stage(src.valMin, src.valSc, valAllMax),
      test: stage(src.testMin, src.testSc, testMax),
    };
  }

  const headings = contestHeadings(settings);
  const model = {
    settings,
    title: headings.title,
    subtitle: headings.subtitle,
    contestType: normContestType(settings.contestType),
    problems,
    durationMs,
    freezeMs,
    icaic,
    teams: [],
    steps: [],
  };
  for (const t of shown) {
    model.teams.push({ id: t.id, login: t.login, name: t.name, icaic: icaicTeam(model, t) });
  }
  model.steps = buildIcaicSteps(model);
  return model;
}

const cmpId = (a, b) => (typeof a === 'number' && typeof b === 'number'
  ? a - b
  : String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true }));

/** Earlier first; null (no submission) last. */
const cmpFirstMs = (a, b) => (a == null || b == null ? (a == null) - (b == null) : a - b);

const key = (teamId, alias) => `${teamId}|${alias}`;

/** Flagged submissions revealed one by one after the freeze. */
export function countReveals(model) {
  return model.steps.filter((s) => s.type === 'reveal').length;
}

// ───────────────────────── ICAIC staged resolver ─────────────────────────

/** Norm_Score = 100 × (Submission_Score - Min_Score) / (Max_Score - Min_Score), clamped to 0–100. */
function icaicNorm(stage, x) {
  if (!stage.hasNorm) return clamp100(x);
  const denom = stage.maxScore - stage.minScore;
  // Divide before scaling: the submission holding Max_Score then gets exactly 100, where
  // (100 × numerator) / denominator can round to 99.99999999999999.
  return denom > 0 ? clamp100(100 * ((x - stage.minScore) / denom)) : 0;
}

/**
 * Whether flagged submission `f` takes a task over from the standing `held`: a participant's result
 * on a task is their highest test score among their flagged submissions, whatever the validation
 * scores. The earlier one stays when two have the same score, so a result never goes down.
 */
function takesOver(f, held) {
  return !held.has || f.score > held.score;
}

/**
 * Between flagged submissions with the same normalized score (both below the baseline and on 0,
 * for one), the standing shows the best raw metric: `f`'s replaces the one `held` when it is
 * better. The score and the time of the standing stay as they are, so nothing moves on the board.
 */
function takeBetterRaw(f, held) {
  if (f.score !== held.score || f.x == null || (held.x != null && f.x <= held.x)) return;
  held.raw = f.raw;
  held.x = f.x;
}

/**
 * Per-team ICAIC data:
 *  val[alias]     – best validation result before the freeze: { raw, x, norm, ms } or null
 *  flagged[alias] – flagged submissions in chronological order: { id, timeMs, frozen, score, raw, x },
 *                   timeMs being the time from the contest start, which places the submission in
 *                   the contest (before or after the freeze, the order of the reveals) and is the
 *                   submission time the ranking counts (rules 2.8), score the normalized test score (0 for a failed or unscored run), raw
 *                   the test metric it comes from and x that metric as higher is better (both
 *                   null for such a run)
 *  pre[alias]     – standing from the flagged submissions before the freeze, the one with the
 *                   highest test score among them (see takesOver): { has, score, ms, raw, x }, ms
 *                   being the submission time (timeMs) of that submission and raw the best metric among the flagged submissions with that score, those
 *                   after the freeze included (see takeBetterRaw)
 *  valAll[alias]  – best validation result among the flagged submissions of the whole contest,
 *                   those after the freeze included, normalized over all of them:
 *                   { raw, x, norm, ms } or null
 *  valTotal       – sum of valAll[alias].norm over all tasks, and valTimeMs the summed time of the
 *                   submissions behind it: the validation order of the test stages, which breaks
 *                   ties on the test result (and what debug mode shows)
 *  valFirstMs     – time of the earliest of those submissions, whatever they scored (null without
 *                   any): the earlier one goes first between participants still tied
 */
function icaicTeam(model, t) {
  const val = {}, valAll = {}, flagged = {}, pre = {};
  let valTotal = 0, valTimeMs = 0, valFirstMs = null;
  for (const p of model.problems) {
    const cfg = model.icaic[p.alias];
    let best = null, bestAll = null;
    const list = [];
    let before = { has: false, score: 0, ms: null, raw: null, x: null };
    for (const s of t.subs[p.alias]) {
      const valid = isValidVerdict(s.verdict);
      if (s.valScore != null) {
        const x = toHigherIsBetter(s.valScore, cfg.direction);
        // Strict '>' keeps the earlier submission when two have the same score.
        if (!s.frozen && (!best || x > best.x)) best = { raw: s.valScore, x, ms: s.timeMs };
        if (s.flagged && (!bestAll || x > bestAll.x)) bestAll = { raw: s.valScore, x, ms: s.timeMs };
      }
      if (!s.flagged) continue;
      const raw = valid && s.testScore != null ? s.testScore : null;
      const x = raw != null ? toHigherIsBetter(raw, cfg.direction) : null;
      const score = raw != null ? icaicNorm(cfg.test, x) : 0;
      const f = { id: s.id, timeMs: s.timeMs, frozen: s.frozen, score, raw, x };
      list.push(f);
      if (s.frozen) continue;
      if (takesOver(f, before)) before = { has: true, score, ms: s.timeMs, raw, x };
      else takeBetterRaw(f, before);
    }
    val[p.alias] = best ? { ...best, norm: icaicNorm(cfg.val, best.x) } : null;
    valAll[p.alias] = bestAll ? { ...bestAll, norm: icaicNorm(cfg.valAll, bestAll.x) } : null;
    if (bestAll) {
      valTotal += valAll[p.alias].norm;
      if (valAll[p.alias].norm > 0) valTimeMs += bestAll.ms;
      if (valFirstMs == null || bestAll.ms < valFirstMs) valFirstMs = bestAll.ms;
    }
    flagged[p.alias] = list;
    pre[p.alias] = before;
  }
  return { val, valAll, flagged, pre, valTotal, valTimeMs, valFirstMs };
}

/**
 * The whole ceremony as a fixed list of steps:
 *  - {type:'val', raw:true,  shown:1, alias}   raw validation score of the first task, everyone reordered
 *  - {type:'val', raw:false, shown:k, alias}   first k tasks normalized, everyone reordered by their sum
 *  - {type:'promote'}                          teams with flagged submissions before the freeze move to
 *                                              the top, ordered by their test (actual) total
 *  - {type:'reveal', teamId, alias, before, after, timeMs, subId}
 *                                              one flagged submission after the freeze, chronological;
 *                                              those whose test score is not higher than the result
 *                                              the team holds on the task are skipped
 *  - {type:'best', alias, teamIds, score}     per task, in task order: the team(s) holding the
 *                                              overall best final score on it (skipped if nobody scored)
 *  - {type:'medals'}                           final standings: gold, silver and bronze are shown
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
      cur.set(key(team.id, p.alias), team.icaic.pre[p.alias]);
      for (const f of team.icaic.flagged[p.alias]) if (f.frozen) events.push({ team, alias: p.alias, f });
    }
  }
  events.sort((a, b) => a.f.timeMs - b.f.timeMs || cmpId(a.f.id, b.f.id));
  for (const { team, alias, f } of events) {
    const k = key(team.id, alias);
    const before = cur.get(k);
    // The team's result is its highest test score among its flagged submissions: one that does
    // not score higher than the result held is skipped. A team's first flagged result on a task
    // is always shown, even when it scores 0. A skipped one with the same score and a better raw
    // metric only gives the result held that metric.
    if (!takesOver(f, before)) { takeBetterRaw(f, before); continue; }
    const after = { has: true, score: f.score, ms: f.timeMs, raw: f.raw, x: f.x };
    cur.set(k, after);
    steps.push({ type: 'reveal', teamId: team.id, alias, timeMs: f.timeMs, subId: f.id, before, after });
  }

  for (const p of problems) {
    let best = 0;
    for (const team of model.teams) best = Math.max(best, cur.get(key(team.id, p.alias)).score);
    if (!(best > 0)) continue;
    const teamIds = model.teams.filter((t) => cur.get(key(t.id, p.alias)).score === best).map((t) => t.id);
    steps.push({ type: 'best', alias: p.alias, teamIds, score: best });
  }

  steps.push({ type: 'medals' });
  return steps;
}

/**
 * The board after `pos` steps. Returns { phase, pos, step, rows, medals } where phase is
 * 'start' (alphabetical, nothing shown) | 'val' (validation scores) | 'test' (flagged test scores),
 * and rows are ordered top to bottom, each
 *   { team, index, place, placeEnd, promoted, totals, medal, best, cells }
 * best lists the task aliases whose overall best score the team has been announced for;
 * medal is the medal the team's place earns (shown on screen once `medals` is true);
 * place and placeEnd are the first and last place of the range the team shares with those it
 * is tied with (equal when it is tied with nobody), both null at the start; totals ({ score, totalTimeMs, done, timeMs },
 * done saying that all the team's results are shown and final, timeMs being the time it is ranked by
 * (rules 2.8): the summed submission time of the tasks that beat the baseline among the results
 * counted so far, 0 when none does, so that every team on 0 ties; totalTimeMs the same) is null until
 * the team has a flagged result on the board; cells[alias] is { kind, score, raw } with kind one of
 * 'hidden' | 'val-raw' | 'val' | 'test' | 'pending' (flagged result still to be revealed) | 'none',
 * raw being the metric the score was normalized from (null when there is none). A 'test' cell
 * also has `timeMs`, the submission time (from the contest start) of the submission its score comes from (counted in
 * totalTimeMs when the score is above 0), and `final`: false while a submission still to be revealed replaces the result shown,
 * true once it is the one that counts.
 */
export function icaicView(model, pos = 0, steps = model.steps) {
  pos = Math.max(0, Math.min(steps.length, Math.floor(pos) || 0));
  const problems = model.problems;
  const step = pos > 0 ? steps[pos - 1] : null;
  const promoteIdx = steps.findIndex((s) => s.type === 'promote');
  const inTest = promoteIdx !== -1 && pos > promoteIdx;
  const valStep = inTest ? steps[promoteIdx - 1] : step;
  const byName = (a, b) => a.team.name.localeCompare(b.team.name) || String(a.team.id).localeCompare(String(b.team.id));

  const rows = model.teams.map((team) => ({ team, index: 0, place: null, placeEnd: null, promoted: false, totals: null, medal: null, best: [], cells: {} }));
  const shown = valStep ? problems.slice(0, valStep.shown) : [];
  for (const r of rows) {
    const v = r.team.icaic.val;
    if (valStep?.raw) {
      const a = v[shown[0].alias];
      r.val = a ? { has: 1, score: a.x, timeMs: a.ms, firstMs: a.ms } : { has: 0, score: 0, timeMs: 0, firstMs: null };
    } else {
      r.val = { has: 1, score: 0, timeMs: 0, firstMs: null };
      for (const p of shown) {
        const a = v[p.alias];
        if (!a) continue;
        r.val.score += a.norm;
        if (a.norm > 0) r.val.timeMs += a.ms;
        if (r.val.firstMs == null || a.ms < r.val.firstMs) r.val.firstMs = a.ms;
      }
    }
  }
  // Same validation score and total time (all those on 0, for one): the earliest to submit goes first.
  const cmpVal = (a, b) => b.val.has - a.val.has || b.val.score - a.val.score || a.val.timeMs - b.val.timeMs
    || cmpFirstMs(a.val.firstMs, b.val.firstMs);
  rows.sort((a, b) => cmpVal(a, b) || byName(a, b));

  if (!inTest) {
    if (valStep) assignPlaces(rows, (a, b) => cmpVal(a, b) === 0);
    rows.forEach((r, i) => {
      r.index = i;
      problems.forEach((p, j) => {
        const a = r.team.icaic.val[p.alias];
        r.cells[p.alias] = j < shown.length
          ? { kind: valStep.raw ? 'val-raw' : 'val', score: a ? a.norm : null, raw: a ? a.raw : null }
          : { kind: 'hidden', score: null, raw: null };
      });
    });
    return { phase: pos === 0 ? 'start' : 'val', pos, step, rows, medals: false };
  }

  const state = new Map();
  for (const team of model.teams) for (const p of problems) state.set(key(team.id, p.alias), team.icaic.pre[p.alias]);
  const pending = new Set();
  const replaced = new Set();
  const bests = new Map();
  let medals = false;
  for (let i = promoteIdx + 1; i < steps.length; i++) {
    const s = steps[i];
    if (s.type === 'reveal') {
      const k = key(s.teamId, s.alias);
      if (i < pos) state.set(k, s.after);
      else if (!state.get(k).has) pending.add(k);
      else replaced.add(k);
    } else if (s.type === 'best' && i < pos) {
      for (const id of s.teamIds) bests.set(id, [...(bests.get(id) || []), s.alias]);
    } else if (s.type === 'medals' && i < pos) medals = true;
  }
  // Validation order of the test stages: by the validation scores of the flagged submissions, the
  // submissions after the freeze included (higher total, then lower total submission time, then
  // the earliest to submit). It only says who is listed first among teams sharing a rank, and
  // orders the teams still without a flagged result.
  const cmpValAll = (a, b) => b.team.icaic.valTotal - a.team.icaic.valTotal || a.team.icaic.valTimeMs - b.team.icaic.valTimeMs
    || cmpFirstMs(a.team.icaic.valFirstMs, b.team.icaic.valFirstMs);
  [...rows]
    .sort((a, b) => cmpValAll(a, b) || byName(a, b))
    .forEach((r, i) => { r.valIndex = i; });
  rows.forEach((r) => {
    r.best = bests.get(r.team.id) || [];
    let score = 0, totalTimeMs = 0, done = true;
    for (const p of problems) {
      const k = key(r.team.id, p.alias);
      const c = state.get(k);
      if (c.has) {
        r.promoted = true;
        score += c.score;
        if (c.score > 0 && c.ms != null) totalTimeMs += c.ms;
        if (replaced.has(k)) done = false;
        r.cells[p.alias] = { kind: 'test', score: c.score, raw: c.raw ?? null, timeMs: c.ms ?? null, final: !replaced.has(k) };
      } else {
        r.cells[p.alias] = { kind: pending.has(k) ? 'pending' : 'none', score: null, raw: null };
        if (pending.has(k)) done = false;
      }
    }
    // IEEE 754 double precision with no intermediate rounding.
    // The team is ranked by the total time of the tasks that beat the baseline (rules 2.8), of
    // the results on the board so far. A total of 0 has no task that beats the baseline, so no
    // time: all teams on 0 tie.
    if (r.promoted) {
      r.totals = { score, totalTimeMs, done, timeMs: totalTimeMs };
    }
  });
  // Contest rules 2.8: teams are ranked by higher full-precision total test score, then lower
  // total submission time of the tasks that beat the baseline; remaining ties share a rank,
  // and the ranks they take up are skipped after them (two teams on rank 6 are followed by rank
  // 8). Those on 0 have no task that beats the baseline, so no time: they all tie.
  // Teams sharing a rank are listed in validation order. Those without a result on the board are
  // below the ranked ones and go by their validation score, sharing a rank when it is the same.
  const cmpTest = (a, b) => {
    if (a.promoted !== b.promoted) return a.promoted ? -1 : 1;
    if (!a.promoted) return a.valIndex - b.valIndex;
    return b.totals.score - a.totals.score || a.totals.timeMs - b.totals.timeMs;
  };
  rows.sort((a, b) => cmpTest(a, b) || a.valIndex - b.valIndex);
  assignPlaces(rows, (a, b) => (b.promoted ? cmpTest(a, b) === 0 : !a.promoted && cmpValAll(a, b) === 0));
  rows.forEach((r, i) => {
    r.index = i;
    r.medal = r.promoted ? medalForPlace(r.place) : null;
  });
  return { phase: 'test', pos, step, rows, medals };
}

/**
 * Walks the step list: next(), undo(), reset(), fastForward(), and a JSON-serializable
 * `state` ({ pos, done }).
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
   * being shown, then past the remaining reveals (stopping before the best scores). Returns the last
   * step applied, or null if there was nothing to skip.
   */
  fastForward() {
    const promote = this.steps.findIndex((s) => s.type === 'promote') + 1;
    const end = this.steps.findIndex((s) => s.type === 'best' || s.type === 'medals');
    const revealsEnd = end === -1 ? this.steps.length : end;
    const target = this.state.pos < promote ? promote : revealsEnd;
    if (target <= this.state.pos) return null;
    this.setPos(target);
    return this.steps[target - 1];
  }
}

/**
 * Debug mode's copy of the board: the column titles of debugRow(). Per task, the cell's own score,
 * the raw one behind it and the submission time (ms from the contest start) of that submission, then the
 * validation score of the flagged submissions and its raw one. After the score, the total
 * submission time, which breaks ties on it.
 */
export function debugHeader(model) {
  return ['Place', CONTEST_TYPES[model.contestType]?.participant || 'Participant',
    ...model.problems.flatMap((p) => [`${p.alias} score`, `${p.alias} raw`, `${p.alias} time (ms)`, `${p.alias} val`, `${p.alias} val raw`]),
    'Val total', 'Score', 'Total time (ms)'];
}

/**
 * One row of an icaicView() as the values debug mode shows for it, in the order of debugHeader():
 * numbers at full precision, '' where the board shows nothing and '?' for a result still to be
 * revealed. The first stage has the raw score only, and only a test result has a submission time.
 */
export function debugRow(model, row) {
  const n = (x) => (x == null ? '' : String(x));
  const { icaic } = row.team;
  const out = [formatPlace(row), row.team.name];
  for (const p of model.problems) {
    const c = row.cells[p.alias];
    const v = icaic.valAll[p.alias];
    const scored = c.kind === 'val' || c.kind === 'test';
    out.push(c.kind === 'pending' ? '?' : scored ? n(c.score) : '', scored || c.kind === 'val-raw' ? n(c.raw) : '',
      c.kind === 'test' ? n(c.timeMs) : '', n(v?.norm), n(v?.raw));
  }
  out.push(n(icaic.valTotal), n(row.totals?.score), n(row.totals?.totalTimeMs));
  return out;
}

/** Normalized scores show 4 decimals; raw metrics (`raw = true`) up to 4, without trailing zeros. */
export function formatScore(x, raw = false) {
  if (x == null) return '';
  return raw ? String(Math.round(Number(x) * 1e4) / 1e4) : Number(x).toFixed(4);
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
