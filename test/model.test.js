import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, rank, icaicView, StagedResolver, normalizeScoreDirection, parseStartingScore, Resolver, parseAwards, parseIcaicTasks, parseFreezeMs, countPendingCells, formatScore, formatTimeMs, countryToFlag } from '../public/js/model.js';
import { generateDemo } from '../public/js/demo.js';

const min = (m) => m * 60000;
// Most tests were written against a 4h freeze; without a freeze time the model starts at contest start.
const build = (data, settings = {}) => buildModel(data, { freezeMinutes: 240, ...settings });

function contest(subs, extra = {}) {
  return {
    contest: { name: 'T', duration: 300 * 60, freezeTime: 240 * 60, standingsPlugin: 'acm' },
    problems: [{ alias: 'A' }, { alias: 'B' }],
    participants: [{ id: 1, login: 'x', name: 'X' }, { id: 2, login: 'y', name: 'Y' }, { id: 3, login: 'z', name: 'Z' }],
    submissions: subs.map((s, i) => ({ id: i + 1, ...s })),
    ...extra,
  };
}

test('ICPC penalty: minute of AC + 20 per earlier rejection, CE ignored', () => {
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'WA' },
    { participantId: 1, problem: 'A', timeMs: min(12), verdict: 'CE' },
    { participantId: 1, problem: 'A', timeMs: min(30.5), verdict: 'OK' },
    { participantId: 1, problem: 'A', timeMs: min(40), verdict: 'WA' },
  ]));
  const [r] = rank(m);
  assert.equal(r.totals.solved, 1);
  assert.equal(r.totals.penalty, 30 + 20);
});

test('submissions after freeze are hidden until revealed; final ranking uses them', () => {
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(50), verdict: 'OK' },
    { participantId: 2, problem: 'A', timeMs: min(250), verdict: 'OK' },
    { participantId: 2, problem: 'B', timeMs: min(260), verdict: 'OK' },
    { participantId: 3, problem: 'B', timeMs: min(270), verdict: 'WA' },
  ]));
  assert.equal(countPendingCells(m), 3);
  assert.deepEqual(rank(m).map((r) => r.team.name), ['X', 'Y', 'Z']);
  const all = {};
  for (const t of m.teams) for (const p of m.problems) all[`${t.id}|${p.alias}`] = true;
  assert.deepEqual(rank(m, all).map((r) => r.team.name), ['Y', 'X', 'Z']);
});

test('resolver reveals bottom-up, moves teams, gives awards, and finishes at final standings', () => {
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(50), verdict: 'OK' },
    { participantId: 2, problem: 'A', timeMs: min(250), verdict: 'OK' },
    { participantId: 2, problem: 'B', timeMs: min(260), verdict: 'OK' },
    { participantId: 3, problem: 'B', timeMs: min(270), verdict: 'WA' },
  ]), { awards: '1: Gold\n2: Silver' });
  const r = new Resolver(m);
  const acts = [];
  for (let i = 0; i < 50; i++) {
    const a = r.next();
    acts.push(a.type === 'reveal' ? `reveal ${a.teamId}${a.alias}` : a.type === 'award' ? `award ${a.teamId}@${a.place}` : a.type);
    if (a.type === 'done') break;
  }
  assert.deepEqual(acts, ['start', 'reveal 3B', 'reveal 2A', 'reveal 2B', 'award 1@2', 'award 2@1', 'done']);
  // undo walks back
  r.undo(); r.undo();
  assert.equal(r.next().type, 'award');
});

test('score mode: best score per problem, frozen submissions pending', () => {
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'PT', score: 40 },
    { participantId: 1, problem: 'A', timeMs: min(20), verdict: 'PT', score: 30 },
    { participantId: 2, problem: 'A', timeMs: min(10), verdict: 'OK', score: 100 },
    { participantId: 1, problem: 'B', timeMs: min(250), verdict: 'OK', score: 90 },
  ]), { mode: 'score' });
  assert.deepEqual(rank(m).map((r) => [r.team.name, r.totals.score]), [['Y', 100], ['X', 40]]);
  const r = new Resolver(m);
  while (r.next().type !== 'done');
  assert.deepEqual(rank(m, r.state.revealed).map((x) => [x.team.name, x.totals.score]), [['X', 130], ['Y', 100]]);
});

test('awards parser', () => {
  assert.deepEqual(parseAwards('1: Gold #ffd700\n2-4 : Silver medal\nbad line'), [
    { from: 1, to: 1, title: 'Gold', color: '#ffd700' },
    { from: 2, to: 4, title: 'Silver medal', color: null },
  ]);
});

test('demo data resolves fully to the same standings as revealing everything', () => {
  for (const mode of ['icpc', 'score']) {
    const m = build(generateDemo(mode), { awards: '1-10: Top' });
    const r = new Resolver(m);
    const all = {};
    for (const t of m.teams) for (const p of m.problems) all[`${t.id}|${p.alias}`] = true;
    const finalPlace = new Map(rank(m, all).map((x) => [x.team.id, x.place]));
    let awards = 0;
    for (let a = r.next(); a.type !== 'done'; a = r.next()) {
      if (a.type !== 'award') continue;
      awards++;
      assert.equal(a.place, finalPlace.get(a.teamId), `${mode}: award place must be final`);
    }
    assert.ok(awards >= 10, `${mode}: ${awards} awards`);
    assert.deepEqual(rank(m, r.state.revealed).map((x) => x.team.id), rank(m, all).map((x) => x.team.id));
  }
});

test('fastForward never reveals a cell that leaves a team inside the award zone', () => {
  for (const mode of ['icpc', 'score']) {
    const m = build(generateDemo(mode), { awards: '1-3: Top' });
    const r = new Resolver(m);
    r.fastForward();
    const rows = r.ranking();
    for (const row of rows) {
      if (row.place > 3) continue;
      for (const p of m.problems) assert.ok(!r.state.revealed[`${row.team.id}|${p.alias}`], `${mode}: ${row.team.name} ${p.alias}`);
    }
    // calling again from inside the zone does nothing
    const before = JSON.stringify(r.state);
    const again = r.fastForward();
    if (again === null) assert.equal(JSON.stringify(r.state), before);
  }
});

test('virtual participants are excluded by default and included when enabled', () => {
  const data = contest([
    { participantId: 1, problem: 'A', timeMs: min(20), verdict: 'OK' },
    { participantId: 2, problem: 'A', timeMs: min(10), verdict: 'OK' },
  ], {
    participants: [
      { id: 1, login: 'real', name: 'Real Team' },
      { id: 2, login: 'virt', name: 'Virtual Team', virtual: true },
    ],
  });
  const mDefault = build(data);
  assert.deepEqual(mDefault.teams.map((t) => t.name), ['Real Team']);

  const mIncluded = build(data, { includeVirtual: true });
  assert.deepEqual(rank(mIncluded).map((r) => r.team.name), ['Virtual Team', 'Real Team']);
});

test('excluded accounts do not inflate maxScore in scoring mode', () => {
  const data = contest([
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'PT', score: 60 },
    { participantId: 2, problem: 'A', timeMs: min(15), verdict: 'OK', score: 100 },
  ], {
    participants: [
      { id: 1, login: 'team1', name: 'Team 1' },
      { id: 2, login: 'jury', name: 'Jury' },
    ],
  });
  const m = build(data, { mode: 'score', excluded: 'jury' });
  assert.equal(m.maxScore.A, 60);
  assert.equal(m.teams[0].cells.A.final.full, true);
});

test('Yandex full-name CE and internal error verdicts do not add ICPC penalty', () => {
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(5), verdict: 'CompilationError' },
    { participantId: 1, problem: 'A', timeMs: min(6), verdict: 'PrecompileCheckFailed' },
    { participantId: 1, problem: 'A', timeMs: min(7), verdict: 'IT' },
    { participantId: 1, problem: 'A', timeMs: min(8), verdict: 'Crash' },
    { participantId: 1, problem: 'A', timeMs: min(25), verdict: 'OK' },
  ]));
  const [r] = rank(m);
  assert.equal(r.totals.solved, 1);
  assert.equal(r.totals.penalty, 25);
});

test('nameOverrides matches non-numeric participant IDs case-insensitively', () => {
  const data = contest([
    { participantId: 'TeamABC', problem: 'A', timeMs: min(10), verdict: 'OK' },
  ], {
    participants: [{ id: 'TeamABC', login: '', name: 'Old Name' }],
  });
  const m = build(data, { nameOverrides: 'TeamABC = New Name' });
  assert.equal(m.teams[0].name, 'New Name');
});

test('parseIcaicTasks parses higher/lower/default formats and ignores comments', () => {
  const map = parseIcaicTasks('# comment\nA: higher 0.6 0.95\nB: lower 5 2\nC: 0 10\n');
  assert.deepEqual(map.get('A'), { direction: 'higher', baseline: 0.6, sc: 0.95 });
  assert.deepEqual(map.get('B'), { direction: 'lower', baseline: 5, sc: 2 });
  assert.deepEqual(map.get('C'), { direction: 'higher', baseline: 0, sc: 10 });
});

test('countryToFlag converts ISO codes to flag emojis and preserves raw flags or blanks', () => {
  assert.equal(countryToFlag('SG'), '🇸🇬');
  assert.equal(countryToFlag('jp'), '🇯🇵');
  assert.equal(countryToFlag(' 🇺🇸 '), '🇺🇸');
  assert.equal(countryToFlag(''), '');
  assert.equal(countryToFlag(null), '');

  const data = contest([
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK' },
    { participantId: 2, problem: 'A', timeMs: min(20), verdict: 'OK' },
  ], {
    participants: [
      { id: 1, login: 't1', name: 'One', country: 'SG' },
      { id: 2, login: 't2', name: 'Two' },
    ],
  });
  const m = build(data);
  assert.equal(m.teams.find((t) => t.id === 1).flag, '🇸🇬');
  assert.equal(m.teams.find((t) => t.id === 1).country, 'SG');
  assert.equal(m.teams.find((t) => t.id === 2).flag, '');
});

test('score mode ascending (default): #1 is the highest score, last is the lowest, problems start at 0', () => {
  assert.equal(normalizeScoreDirection('lower'), 'lower');
  assert.equal(normalizeScoreDirection('higher'), 'higher');
  assert.equal(normalizeScoreDirection('invalid'), 'higher');

  const subs = [
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'PT', score: 25 },
    { participantId: 2, problem: 'A', timeMs: min(15), verdict: 'PT', score: 60 },
    { participantId: 3, problem: 'A', timeMs: min(20), verdict: 'OK', score: 100 },
    { participantId: 3, problem: 'B', timeMs: min(30), verdict: 'PT', score: 5 },
  ];
  const m = build(contest(subs), { mode: 'score' });
  assert.equal(m.lowerIsBetter, false);
  assert.deepEqual(rank(m).map((r) => [r.team.name, r.totals.score, r.place]), [
    ['Z', 105, 1],
    ['Y', 60, 2],
    ['X', 25, 3],
  ]);
  // A starting score has no effect unless lower-is-better is selected.
  const withStart = build(contest(subs), { mode: 'score', scoreDirection: 'higher', startingScore: '100' });
  assert.deepEqual(rank(withStart).map((r) => r.totals.score), [105, 60, 25]);
});

test('score direction does not apply to ICPC mode', () => {
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK' },
    { participantId: 2, problem: 'A', timeMs: min(15), verdict: 'WA' },
  ]), { mode: 'icpc', scoreDirection: 'lower' });
  assert.equal(m.lowerIsBetter, false);
  assert.equal(m.needsStartingScore, false);
  assert.deepEqual(rank(m).slice(0, 2).map((r) => [r.team.name, r.place]), [['X', 1], ['Y', 2]]);
});

test('parseFreezeMs and formatTimeMs handle HH:MM:SS, HH:MM, units, minutes, zero, and invalid inputs', () => {
  assert.equal(parseFreezeMs(''), null);
  assert.equal(parseFreezeMs('   '), null);
  assert.equal(parseFreezeMs(null), null);
  assert.equal(parseFreezeMs(240), 240 * 60000);
  assert.equal(parseFreezeMs('240'), 240 * 60000);
  assert.equal(parseFreezeMs(0), 0);
  assert.equal(parseFreezeMs('0'), 0);
  assert.equal(parseFreezeMs('00:00:00'), 0);
  assert.equal(parseFreezeMs('04:00:00'), 4 * 3600000);
  assert.equal(parseFreezeMs('03:30:15'), (3 * 3600 + 30 * 60 + 15) * 1000);
  assert.equal(parseFreezeMs('4:00'), 4 * 3600000);
  assert.equal(parseFreezeMs('3:45'), (3 * 60 + 45) * 60000);
  assert.equal(parseFreezeMs('4h'), 4 * 3600000);
  assert.equal(parseFreezeMs('210m'), 210 * 60000);
  assert.equal(parseFreezeMs('90s'), 90000);
  assert.equal(parseFreezeMs('5000ms'), 5000);
  assert.ok(Number.isNaN(parseFreezeMs('-5')));
  assert.ok(Number.isNaN(parseFreezeMs('abc')));
  assert.ok(Number.isNaN(parseFreezeMs('1:99:00')));

  assert.equal(formatTimeMs(0), '0:00');
  assert.equal(formatTimeMs(4 * 3600000), '4:00');
  assert.equal(formatTimeMs((3 * 3600 + 30 * 60 + 15) * 1000), '3:30:15');
});

test('manual freeze time starts resolver from the frozen state at that exact time', () => {
  const data = contest([
    { participantId: 1, problem: 'A', timeMs: min(30), verdict: 'OK' },
    { participantId: 2, problem: 'A', timeMs: min(120), verdict: 'OK' },
    { participantId: 2, problem: 'B', timeMs: min(150), verdict: 'OK' },
    { participantId: 3, problem: 'A', timeMs: min(200), verdict: 'OK' },
  ]);

  // Manual freeze at 02:00:00 (120 min): submission at 30m is visible, submissions at >= 120m are frozen.
  const m = build(data, { freezeMinutes: '02:00:00' });
  assert.equal(m.hasFreeze, true);
  assert.equal(m.freezeMs, 120 * 60000);
  assert.equal(countPendingCells(m), 3);

  const initial = rank(m);
  assert.deepEqual(initial.map((r) => [r.team.name, r.totals.solved, r.totals.pending]), [
    ['X', 1, 0],
    ['Y', 0, 2],
    ['Z', 0, 1],
  ]);

  // Manual freeze at 00:00:00 freezes all submissions.
  const mZero = build(data, { freezeMinutes: '00:00:00' });
  assert.equal(mZero.freezeMs, 0);
  assert.equal(countPendingCells(mZero), 4);
  assert.deepEqual(rank(mZero).map((r) => r.totals.solved), [0, 0, 0]);
});

test('score mode descending (loss): lowest score ranks #1, every problem defaults to the starting score, resolver starts from the freeze and moves improved teams up', () => {
  assert.equal(parseStartingScore('100'), 100);
  assert.equal(parseStartingScore('-2.5'), -2.5);
  assert.equal(parseStartingScore('0'), null); // the default must not be 0
  assert.equal(parseStartingScore(''), null);
  assert.equal(parseStartingScore('abc'), null);

  const m = build(contest([
    // Team X: A=0 (perfect loss) before freeze, B=10 before freeze -> total 10
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK', score: 0 },
    { participantId: 1, problem: 'B', timeMs: min(20), verdict: 'PT', score: 10 },
    // Team Y: A=40 before freeze, B unattempted before freeze (starts at 100) -> frozen total 140;
    // blank-score WA must NOT count as 0!
    // After freeze: A=0, B=0 -> final total 0 -> jumps to #1!
    { participantId: 2, problem: 'A', timeMs: min(15), verdict: 'WA', score: null },
    { participantId: 2, problem: 'A', timeMs: min(25), verdict: 'PT', score: 40 },
    { participantId: 2, problem: 'A', timeMs: min(250), verdict: 'OK', score: 0 },
    { participantId: 2, problem: 'B', timeMs: min(260), verdict: 'OK', score: 0 },
    // Team Z: A=120 (worse than startingScore 100 -> stays 100), B=50 -> total 150
    { participantId: 3, problem: 'A', timeMs: min(30), verdict: 'PT', score: 120 },
    { participantId: 3, problem: 'B', timeMs: min(35), verdict: 'PT', score: 50 },
  ]), { mode: 'score', scoreDirection: 'lower', startingScore: '100', awards: '1: 1st Place\n2: 2nd Place' });
  assert.equal(m.lowerIsBetter, true);
  assert.equal(m.needsStartingScore, false);
  // Y's post-freeze submissions are hidden at the start: B still shows the default.
  const y = m.teams.find((t) => t.id === 2);
  assert.deepEqual([y.cells.A.frozen.score, y.cells.B.frozen.score, y.cells.B.frozen.attempts], [40, 100, 0]);
  assert.equal(countPendingCells(m), 2);

  // Frozen standings: X (10, #1), Y (140, #2), Z (150, #3)
  assert.deepEqual(rank(m).map((r) => [r.team.name, r.totals.score, r.place]), [
    ['X', 10, 1],
    ['Y', 140, 2],
    ['Z', 150, 3],
  ]);
  assert.equal(m.teams.find((t) => t.id === 1).cells.A.final.full, true);

  // Resolve step by step: Y drops from 140 -> 0 and takes #1 ahead of X (10)
  const r = new Resolver(m);
  const awards = [];
  for (let a = r.next(); a.type !== 'done'; a = r.next()) {
    if (a.type === 'award') awards.push([a.team.name, a.place, a.totals.score]);
  }
  assert.deepEqual(rank(m, r.state.revealed).map((x) => [x.team.name, x.totals.score, x.place]), [
    ['Y', 0, 1],
    ['X', 10, 2],
    ['Z', 150, 3],
  ]);
  assert.deepEqual(awards, [
    ['X', 2, 10],
    ['Y', 1, 0],
  ]);
});

test('descending scoring without a valid starting score is flagged instead of silently using 0', () => {
  const subs = [{ participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK', score: 3 }];
  for (const startingScore of ['', '0', 'abc']) {
    assert.equal(build(contest(subs), { mode: 'score', scoreDirection: 'lower', startingScore }).needsStartingScore, true);
  }
  const ok = build(contest(subs), { mode: 'score', scoreDirection: 'lower', startingScore: '50' });
  assert.equal(ok.needsStartingScore, false);
  // Teams without any submission sit at the default on every problem (2 problems x 50).
  const all = build(contest(subs), { mode: 'score', scoreDirection: 'lower', startingScore: '50', showInactive: true });
  assert.deepEqual(rank(all).map((r) => [r.team.name, r.totals.score, r.place]), [['X', 53, 1], ['Y', 100, 2], ['Z', 100, 2]]);
});

test('without a freeze time the resolver starts at contest start: everything hidden, teams alphabetical', () => {
  const data = contest([
    { participantId: 3, problem: 'A', timeMs: min(5), verdict: 'OK', score: 90 },
    { participantId: 2, problem: 'A', timeMs: min(10), verdict: 'OK', score: 50 },
    { participantId: 1, problem: 'B', timeMs: min(250), verdict: 'OK', score: 10 },
  ]);
  for (const mode of ['icpc', 'score']) {
    const m = buildModel(data, { mode });
    assert.equal(m.freezeMs, 0);
    assert.equal(countPendingCells(m), 3);
    assert.deepEqual(rank(m).map((r) => [r.team.name, r.place]), [['X', 1], ['Y', 1], ['Z', 1]]);
  }
  // The contest's own freeze time no longer applies implicitly; a manual one still does.
  assert.equal(countPendingCells(buildModel(data, { mode: 'score', freezeMinutes: '4:00' })), 1);

  const m = buildModel(data, { mode: 'score', awards: '' });
  const r = new Resolver(m);
  while (r.next().type !== 'done');
  assert.deepEqual(rank(m, r.state.revealed).map((x) => [x.team.name, x.totals.score]), [['Z', 90], ['Y', 50], ['X', 10]]);
});

// ───────────────────────── ICAIC staged resolver ─────────────────────────

const HOUR4 = 240;
function icaicContest(subs, extra = {}) {
  return {
    contest: { name: 'T', duration: 300 * 60, standingsPlugin: 'icaic' },
    problems: [{ alias: 'A' }, { alias: 'B' }, { alias: 'C' }],
    participants: [{ id: 1, login: 'x', name: 'X' }, { id: 2, login: 'y', name: 'Y' }, { id: 3, login: 'z', name: 'Z' }, { id: 4, login: 'w', name: 'W' }],
    submissions: subs.map((s, i) => ({ id: i + 1, verdict: 'OK', ...s })),
    ...extra,
  };
}
const sub = (participantId, problem, minute, valScore, testScore, flagged = false, extra = {}) =>
  ({ participantId, problem, timeMs: min(minute), valScore, testScore, flagged, ...extra });
const names = (view) => view.rows.map((r) => r.team.name);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
// Baseline 0.60, SC 0.95 -> Reference_Score 0.915.
const n915 = (x) => (100 * (x - 0.60)) / (0.915 - 0.60);

function stagedFixture(settings = {}) {
  return buildModel(icaicContest([
    // before the freeze
    sub(1, 'A', 10, 0.70, 0.72, true),
    sub(2, 'A', 20, 0.90, 0.80, true),
    sub(3, 'A', 30, 0.80, 0.99),          // not flagged: its test score never counts
    sub(4, 'A', 35, 0.99, 0.99, false, { verdict: 'RE' }), // failed run: no validation score either
    sub(1, 'B', 40, 0.85, 0.85, true),
    sub(2, 'B', 50, 0.70, 0.60),
    sub(3, 'B', 60, 0.78, 0.60),
    sub(1, 'C', 70, 0.93, 0.60),
    sub(2, 'C', 80, 0.915, 0.75, true),
    sub(3, 'C', 90, 0.80, 0.60),
    // after the freeze
    sub(3, 'A', 250, 0.95, 0.90, true),   // Z's first flagged result
    sub(1, 'A', 255, 0.99, 0.65, true),   // worse than X's flagged 0.72: skipped
    sub(2, 'B', 260, 0.99, 0.90, true),   // Y's first flagged result on B
    sub(4, 'A', 270, 0.99, 0.99, true, { verdict: 'RE' }), // W's first flagged result: a failed run, 0 points
    sub(3, 'A', 280, 0.99, 0.85, true),   // worse than Z's 0.90: skipped
    sub(2, 'C', 290, 0.50, 0.99),         // not flagged: ignored
  ]), {
    freezeMinutes: HOUR4,
    icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95\nC: higher 0.60 0.95',
    awards: '1: Champion',
    ...settings,
  });
}

test('ICAIC staged resolver: step list is raw A, normalised A/B/C, promotion, chronological flagged reveals, awards', () => {
  const m = stagedFixture();
  assert.equal(m.mode, 'icaic');
  assert.deepEqual(m.steps.map((s) => [s.type, s.raw ?? null, s.alias ?? null, s.teamId ?? null]), [
    ['val', true, 'A', null],
    ['val', false, 'A', null],
    ['val', false, 'B', null],
    ['val', false, 'C', null],
    ['promote', null, null, null],
    ['reveal', null, 'A', 3],
    ['reveal', null, 'B', 2],
    ['reveal', null, 'A', 4],
    ['award', null, null, 2],
  ]);
  assert.equal(countPendingCells(m), 3);
});

test('ICAIC stage 1: alphabetical order, no scores, no ranks, no totals', () => {
  const v = icaicView(stagedFixture(), 0);
  assert.equal(v.phase, 'start');
  assert.deepEqual(names(v), ['W', 'X', 'Y', 'Z']);
  for (const r of v.rows) {
    assert.equal(r.place, null);
    assert.equal(r.totals, null);
    assert.deepEqual(Object.values(r.cells).map((c) => c.kind), ['hidden', 'hidden', 'hidden']);
  }
});

test('ICAIC stage 2: raw validation score of the first task up to the freeze, everyone ranked, no totals', () => {
  const v = icaicView(stagedFixture(), 1);
  assert.equal(v.phase, 'val');
  assert.deepEqual(v.rows.map((r) => [r.team.name, r.place, r.cells.A.kind, r.cells.A.raw]), [
    ['Y', 1, 'val-raw', 0.90],
    ['Z', 2, 'val-raw', 0.80],   // the 0.95 after the freeze is not shown yet
    ['X', 3, 'val-raw', 0.70],
    ['W', 4, 'val-raw', null],   // only a failed run
  ]);
  for (const r of v.rows) {
    assert.equal(r.totals, null);
    assert.equal(r.cells.B.kind, 'hidden');
    assert.equal(r.cells.C.kind, 'hidden');
  }
});

test('ICAIC stages 3-5: normalised validation scores, ordered by their running sum, totals still hidden', () => {
  const m = stagedFixture();
  // Normalised over submissions before the freeze only: the 0.95/0.99 made later do not raise Max_Score.
  assert.equal(m.icaic.A.valMaxSubmission, 0.90);
  assert.equal(m.icaic.A.valMaxScore, 0.915);
  assert.equal(m.icaic.C.valMaxScore, 0.93); // X's 0.93 exceeds the reference score

  const a = icaicView(m, 2);
  assert.deepEqual(names(a), ['Y', 'Z', 'X', 'W']);
  near(a.rows[0].cells.A.score, n915(0.90));
  assert.equal(a.rows[0].cells.A.kind, 'val');
  assert.equal(a.rows[0].cells.B.kind, 'hidden');

  const ab = icaicView(m, 3);
  assert.deepEqual(names(ab), ['Y', 'Z', 'X', 'W']);
  near(ab.rows[2].cells.B.score, n915(0.85));
  assert.equal(ab.rows[2].cells.C.kind, 'hidden');

  const abc = icaicView(m, 4);
  // X: 31.75 + 79.37 + 100 = 211.1 overtakes Z: 63.49 + 57.14 + 60.61 = 181.2; Y stays first with 222.4.
  assert.deepEqual(abc.rows.map((r) => [r.team.name, r.place]), [['Y', 1], ['X', 2], ['Z', 3], ['W', 4]]);
  assert.equal(abc.rows[1].cells.C.score, 100);
  for (const v of [a, ab, abc]) for (const r of v.rows) assert.equal(r.totals, null);
});

test('ICAIC stage 6: teams with flagged submissions before the freeze move to the top, ordered by their test total', () => {
  const m = stagedFixture();
  // Test scores are normalised across flagged submissions only (Z's unflagged 0.99 does not count).
  assert.equal(m.icaic.A.testMaxSubmission, 0.90);
  assert.equal(m.icaic.A.testMaxScore, 0.915);

  const v = icaicView(m, 5);
  assert.equal(v.phase, 'test');
  // Validation order was Y, X, Z, W; on flagged test scores X (117.46) is ahead of Y (111.11).
  assert.deepEqual(v.rows.map((r) => [r.team.name, r.place, r.promoted]), [['X', 1, true], ['Y', 2, true], ['Z', 3, false], ['W', 4, false]]);
  const [x, y, z, w] = v.rows;
  near(x.totals.score, n915(0.72) + n915(0.85));
  assert.equal(x.totals.totalTimeMs, min(10) + min(40));
  near(y.totals.score, n915(0.80) + n915(0.75));
  assert.equal(z.totals, null);
  assert.equal(w.totals, null);
  assert.deepEqual(Object.values(x.cells).map((c) => c.kind), ['test', 'test', 'none']);
  assert.deepEqual(Object.values(y.cells).map((c) => c.kind), ['test', 'pending', 'test']);
  assert.deepEqual(Object.values(z.cells).map((c) => c.kind), ['pending', 'none', 'none']);
  assert.deepEqual(Object.values(w.cells).map((c) => c.kind), ['pending', 'none', 'none']);
});

test('ICAIC stage 7: flagged submissions after the freeze are revealed one by one in time order, worse ones skipped', () => {
  const m = stagedFixture();
  const r = new StagedResolver(m);
  for (let i = 0; i < 5; i++) r.next();

  let act = r.next();
  assert.deepEqual([act.type, act.teamId, act.alias, act.timeMs], ['reveal', 3, 'A', min(250)]);
  assert.deepEqual(names(r.view()), ['X', 'Y', 'Z', 'W']);
  near(r.view().rows[2].totals.score, n915(0.90));

  // X's flagged 0.65 at 4:15 is worse than its 0.72 and never becomes a step.
  act = r.next();
  assert.deepEqual([act.type, act.teamId, act.alias, act.timeMs], ['reveal', 2, 'B', min(260)]);
  assert.deepEqual(names(r.view()), ['Y', 'X', 'Z', 'W']);
  near(act.after.score - act.before.score, n915(0.90));

  // A failed flagged run still puts the team on the board, with 0 points.
  act = r.next();
  assert.deepEqual([act.type, act.teamId, act.alias], ['reveal', 4, 'A']);
  const w = r.view().rows[3];
  assert.deepEqual([w.team.name, w.promoted, w.totals.score, w.totals.totalTimeMs, w.place], ['W', true, 0, 0, 4]);

  act = r.next();
  assert.deepEqual([act.type, act.teamId, act.place, act.award.title], ['award', 2, 1, 'Champion']);
  assert.equal(r.state.done, true);
  assert.equal(r.next().type, 'done');

  // Final standings use the better of each team's flagged submissions per task.
  const final = r.view();
  assert.deepEqual(final.rows.map((x) => [x.team.name, x.place]), [['Y', 1], ['X', 2], ['Z', 3], ['W', 4]]);
  near(final.rows[0].totals.score, n915(0.80) + n915(0.90) + n915(0.75));
  near(final.rows[1].totals.score, n915(0.72) + n915(0.85));
  near(final.rows[2].totals.score, n915(0.90));
  assert.ok(final.awarded.has(2));
});

test('ICAIC staged resolver: undo steps back, fastForward jumps to the promotion and then past the reveals', () => {
  const m = stagedFixture();
  const r = new StagedResolver(m);
  assert.equal(r.undo(), false);
  r.next(); r.next();
  assert.equal(r.undo(), true);
  assert.equal(r.state.pos, 1);
  assert.equal(r.fastForward().type, 'promote');
  assert.equal(r.state.pos, 5);
  assert.equal(r.fastForward().type, 'reveal');
  assert.equal(r.state.pos, 8);
  assert.equal(r.fastForward(), null);
  assert.equal(r.next().type, 'award');
  r.setPos(JSON.parse(JSON.stringify(r.state)).pos);
  assert.equal(r.state.done, true);
  r.reset();
  assert.deepEqual(r.state, { pos: 0, done: false });
});

test('ICAIC lower-is-better task: lowest raw value first, official worked examples for normalisation', () => {
  // https://icaic-official.github.io/docs/contest-rules.html Section 2.8:
  // RMSE (lower is better): sub 3, baseline 5, SC 2, best 2.5 -> 74.0741
  // accuracy (higher is better): sub 0.85, baseline 0.60, SC 0.95, best 0.90 -> 79.3651
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 3, 3, true),
    sub(2, 'A', 20, 2.5, 2.5, true),
    sub(3, 'A', 30, 6, 6, true),          // worse than the baseline -> 0, adds no submission time
    sub(1, 'B', 40, 0.85, 0.85, true),
    sub(2, 'B', 50, 0.90, 0.90, true),
  ], { problems: [{ alias: 'A' }, { alias: 'B' }] }), {
    freezeMinutes: HOUR4, icaicTasks: 'A: lower 5 2\nB: higher 0.60 0.95', awards: '', scoreDirection: 'lower', startingScore: '2',
  });
  assert.equal(m.lowerIsBetter, false);
  assert.equal(m.needsStartingScore, false);
  assert.deepEqual(icaicView(m, 1).rows.map((r) => [r.team.name, r.cells.A.raw]), [['Y', 2.5], ['X', 3], ['Z', 6]]);
  const final = icaicView(m, m.steps.length);
  const x = final.rows.find((r) => r.team.name === 'X');
  assert.equal(formatScore(x.cells.A.score, 'icaic'), '74.0741');
  assert.equal(formatScore(x.cells.B.score, 'icaic'), '79.3651');
  assert.equal(x.totals.totalTimeMs, min(10) + min(40));
  const z = final.rows.find((r) => r.team.name === 'Z');
  assert.deepEqual([z.totals.score, z.totals.totalTimeMs, z.place], [0, 0, 3]);
});

test('ICAIC: excluded participants do not affect normalisation; ties on total and time share a place', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.80, 0.80, true),
    sub(2, 'A', 10, 0.80, 0.80, true),
    sub(3, 'A', 20, 0.80, 0.80, true),
    sub(4, 'A', 5, 0.99, 0.99, true),
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95', excluded: 'w', awards: '' });
  assert.equal(m.teams.length, 3);
  assert.equal(m.icaic.A.testMaxScore, 0.915);
  assert.equal(m.icaic.A.valMaxScore, 0.915);
  const final = icaicView(m, m.steps.length);
  assert.deepEqual(final.rows.map((r) => [r.team.name, r.place]), [['X', 1], ['Y', 1], ['Z', 3]]);
});

test('ICAIC without a freeze time: nothing to show before the reveals, every flagged submission is revealed', () => {
  const m = stagedFixture({ freezeMinutes: '' });
  assert.equal(m.freezeMs, 0);
  const promoted = icaicView(m, 5);
  assert.deepEqual(names(promoted), ['W', 'X', 'Y', 'Z']);
  assert.ok(promoted.rows.every((r) => !r.promoted && r.totals == null));
  const final = icaicView(m, m.steps.length);
  assert.deepEqual(names(final), ['Y', 'X', 'Z', 'W']);
});

test('ICAIC demo data walks every step to consistent final standings', () => {
  const m = build(generateDemo('icaic'), { awards: '1-10: Top' });
  const r = new StagedResolver(m);
  const kinds = [];
  for (let a = r.next(); a.type !== 'done'; a = r.next()) kinds.push(a.type);
  assert.equal(kinds.filter((k) => k === 'val').length, m.problems.length + 1);
  assert.equal(kinds.filter((k) => k === 'promote').length, 1);
  assert.ok(kinds.filter((k) => k === 'reveal').length > 10);
  assert.ok(kinds.filter((k) => k === 'award').length >= 10);
  // order of step kinds never goes backwards
  const rankOf = { val: 0, promote: 1, reveal: 2, award: 3 };
  assert.deepEqual(kinds, [...kinds].sort((a, b) => rankOf[a] - rankOf[b]));
  const reveals = m.steps.filter((s) => s.type === 'reveal');
  assert.ok(reveals.every((s, i) => i === 0 || reveals[i - 1].timeMs <= s.timeMs), 'reveals are chronological');
  assert.ok(reveals.every((s) => s.timeMs >= m.freezeMs));
  const final = r.view();
  const ranked = final.rows.filter((x) => x.promoted);
  assert.ok(ranked.every((x, i) => i === 0 || ranked[i - 1].totals.score >= x.totals.score));
  for (const s of m.steps.filter((x) => x.type === 'award')) {
    assert.equal(final.rows.find((x) => x.team.id === s.teamId).place, s.place);
  }
});
