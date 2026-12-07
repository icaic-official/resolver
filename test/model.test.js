import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, rank, normalizeScoreDirection, parseStartingScore, Resolver, parseAwards, parseIcaicTasks, parseFreezeMs, countPendingCells, formatScore, formatTimeMs, countryToFlag } from '../public/js/model.js';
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
  for (const mode of ['icpc', 'score', 'icaic']) {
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
  for (const mode of ['icpc', 'score', 'icaic']) {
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

test('ICAIC mode: official higher-is-better (accuracy) and lower-is-better (RMSE) worked examples', () => {
  // Worked examples from https://icaic-official.github.io/docs/contest-rules.html Section 2.8:
  // Task A (accuracy, higher is better): sub 0.85, baseline 0.60, SC 0.95, max 0.90 -> 79.365079... (79.3651)
  // Task B (RMSE, lower is better): sub 3, baseline 5, SC 2, max 2.5 -> 74.074074... (74.0741)
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(20), verdict: 'OK', score: 0.85 },
    { participantId: 2, problem: 'A', timeMs: min(30), verdict: 'OK', score: 0.90 },
    { participantId: 1, problem: 'B', timeMs: min(40), verdict: 'OK', score: 3 },
    { participantId: 2, problem: 'B', timeMs: min(50), verdict: 'OK', score: 2.5 },
  ]), {
    mode: 'icaic',
    icaicTasks: 'A: higher 0.60 0.95\nB: lower 5 2',
  });

  const rows = rank(m);
  const teamX = rows.find((r) => r.team.name === 'X');
  const expectedA = (100 * (0.85 - 0.60)) / (0.915 - 0.60);
  const expectedB = (100 * (-3 - (-5))) / (-2.3 - (-5));
  assert.ok(Math.abs(teamX.team.cells.A.final.score - expectedA) < 1e-12);
  assert.ok(Math.abs(teamX.team.cells.B.final.score - expectedB) < 1e-12);
  assert.equal(formatScore(teamX.team.cells.A.final.score, 'icaic'), '79.3651');
  assert.equal(formatScore(teamX.team.cells.B.final.score, 'icaic'), '74.0741');
  assert.equal(teamX.totals.score, expectedA + expectedB);
  assert.equal(teamX.totals.totalTimeMs, min(20) + min(40));
});

test('ICAIC mode: participant exceeding Reference_Score raises Max_Score, and scores clamp to 0-100', () => {
  const m = build(contest([
    // Reference_Score = 0.60 + 0.9*(0.95-0.60) = 0.915, Max_Submission = 0.98 > 0.915 -> Max_Score = 0.98
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK', score: 0.98 },
    { participantId: 2, problem: 'A', timeMs: min(15), verdict: 'OK', score: 0.79 },
    // Below baseline -> clamped to 0, contributes 0 to totalTimeMs
    { participantId: 3, problem: 'A', timeMs: min(5), verdict: 'OK', score: 0.40 },
  ]), {
    mode: 'icaic',
    icaicTasks: 'A: higher 0.60 0.95',
  });

  const rows = rank(m);
  assert.equal(rows[0].team.name, 'X');
  assert.equal(rows[0].totals.score, 100);
  assert.equal(rows[0].team.cells.A.final.full, true);

  const yExpected = (100 * (0.79 - 0.60)) / (0.98 - 0.60);
  assert.ok(Math.abs(rows[1].totals.score - yExpected) < 1e-12);
  assert.equal(rows[2].team.name, 'Z');
  assert.equal(rows[2].totals.score, 0);
  assert.equal(rows[2].totals.totalTimeMs, 0);
});

test('ICAIC mode: failed submissions receive 0, excluded participants do not affect normalization', () => {
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(5), verdict: 'TL', score: 0.99 },
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'RE', score: 0.99 },
    { participantId: 1, problem: 'A', timeMs: min(15), verdict: 'OK', score: 0.85 },
    // Disqualified/excluded team with 0.99 must NOT raise Max_Score above Reference_Score (0.915)
    { participantId: 2, problem: 'A', timeMs: min(5), verdict: 'OK', score: 0.99 },
    // Lower-is-better: raw 0 on failed submission must NOT count as RMSE=0!
    { participantId: 1, problem: 'B', timeMs: min(20), verdict: 'ML', score: 0 },
  ], {
    participants: [
      { id: 1, login: 'team1', name: 'Team 1' },
      { id: 2, login: 'dq_team', name: 'DQ Team' },
    ],
  }), {
    mode: 'icaic',
    excluded: 'dq_team',
    icaicTasks: 'A: higher 0.60 0.95\nB: lower 5 2',
  });

  assert.equal(m.teams.length, 1);
  const [r] = rank(m);
  const expectedA = (100 * (0.85 - 0.60)) / (0.915 - 0.60);
  assert.ok(Math.abs(r.team.cells.A.final.score - expectedA) < 1e-12);
  assert.equal(r.team.cells.B.final.score, 0);
  assert.equal(r.totals.totalTimeMs, min(15));
});

test('ICAIC mode: tiebreaker sums submission times of tasks beating baseline, uses earlier on equal score, shares rank on exact tie', () => {
  const m = build(contest([
    // Team X: Task A=0.80 at 10m and 0.80 again at 50m (use earlier 10m); Task B=0.80 at 40m -> sum = 50m
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK', score: 0.80 },
    { participantId: 1, problem: 'A', timeMs: min(50), verdict: 'OK', score: 0.80 },
    { participantId: 1, problem: 'B', timeMs: min(40), verdict: 'OK', score: 0.80 },
    // Team Y: Task A=0.80 at 20m; Task B=0.80 at 30m -> sum = 50m (exact tie with X!)
    { participantId: 2, problem: 'A', timeMs: min(20), verdict: 'OK', score: 0.80 },
    { participantId: 2, problem: 'B', timeMs: min(30), verdict: 'OK', score: 0.80 },
    // Team Z: Task A=0.80 at 25m; Task B=0.80 at 35m -> sum = 60m (loses tiebreak to X and Y)
    { participantId: 3, problem: 'A', timeMs: min(25), verdict: 'OK', score: 0.80 },
    { participantId: 3, problem: 'B', timeMs: min(35), verdict: 'OK', score: 0.80 },
  ]), {
    mode: 'icaic',
    icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95',
  });

  const rows = rank(m);
  assert.equal(rows[0].place, 1);
  assert.equal(rows[1].place, 1);
  assert.equal(rows[2].place, 3);
  assert.equal(rows[2].team.name, 'Z');
  assert.equal(rows[0].totals.totalTimeMs, min(50));
  assert.equal(rows[1].totals.totalTimeMs, min(50));
  assert.equal(rows[2].totals.totalTimeMs, min(60));
});

test('ICAIC mode: full IEEE 754 precision ranking even when 4-decimal displayed scores are equal', () => {
  const m = build(contest([
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK', score: 0.8000001 },
    { participantId: 2, problem: 'A', timeMs: min(5), verdict: 'OK', score: 0.8000000 },
  ]), {
    mode: 'icaic',
    icaicTasks: 'A: higher 0.60 0.95',
  });
  const rows = rank(m);
  assert.equal(formatScore(rows[0].totals.score, 'icaic'), formatScore(rows[1].totals.score, 'icaic'));
  assert.equal(rows[0].team.name, 'X');
  assert.equal(rows[0].place, 1);
  assert.equal(rows[1].place, 2);
});

test('ICAIC mode: Section 2.7 submission selection and test normalization across selected submissions only', () => {
  const m = build(contest([
    // Team X: 0 explicit selections. Validations: 0.70@10m, 0.80@20m, 0.80@30m, 0.85@40m
    // Auto-select top 2 by val score, breaking ties in favor of LATER submission -> 0.85@40m and 0.80@30m.
    // Note: 0.80@20m has a huge testScore 0.99, but is NOT selected so it must NOT count or affect Max_Submission!
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK', score: 0.70, testScore: 0.65 },
    { participantId: 1, problem: 'A', timeMs: min(20), verdict: 'OK', score: 0.80, testScore: 0.99 },
    { participantId: 1, problem: 'A', timeMs: min(30), verdict: 'OK', score: 0.80, testScore: 0.85 },
    { participantId: 1, problem: 'A', timeMs: min(40), verdict: 'OK', score: 0.85, testScore: 0.80 },
    // Team Y: 1 explicit selection (0.65@15m) + 1 auto-filled (highest remaining val = 0.82@25m)
    { participantId: 2, problem: 'A', timeMs: min(15), verdict: 'OK', score: 0.65, testScore: 0.88, selected: true },
    { participantId: 2, problem: 'A', timeMs: min(25), verdict: 'OK', score: 0.82, testScore: 0.75 },
    { participantId: 2, problem: 'A', timeMs: min(35), verdict: 'OK', score: 0.70, testScore: 0.97 },
  ]), {
    mode: 'icaic',
    icaicTasks: 'A: higher 0.60 0.95',
  });

  // Max_Submission across selected submissions only = max(0.85, 0.80, 0.88, 0.75) = 0.88
  // Reference_Score = 0.915 -> Max_Score = 0.915 (NOT 0.99 or 0.97!)
  assert.equal(m.icaic.A.maxSubmission, 0.88);
  assert.equal(m.icaic.A.maxScore, 0.915);

  const rows = rank(m);
  assert.equal(rows[0].team.name, 'Y');
  assert.ok(Math.abs(rows[0].totals.score - (100 * (0.88 - 0.60)) / (0.915 - 0.60)) < 1e-12);
  assert.equal(rows[0].totals.totalTimeMs, min(15));

  assert.equal(rows[1].team.name, 'X');
  assert.ok(Math.abs(rows[1].totals.score - (100 * (0.85 - 0.60)) / (0.915 - 0.60)) < 1e-12);
  assert.equal(rows[1].totals.totalTimeMs, min(30));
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
  for (const mode of ['icpc', 'score', 'icaic']) {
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

test('ICAIC descending (loss): raw values, default starting score, lowest total is #1, ties by total time', () => {
  const data = contest([
    // X: A=0.30, B=0.50 -> 0.80, time 10+20
    { participantId: 1, problem: 'A', timeMs: min(10), verdict: 'OK', score: 0.3 },
    { participantId: 1, problem: 'B', timeMs: min(20), verdict: 'OK', score: 0.5 },
    // Y: A=0.20 (later worse run ignored, failed run ignored), B untouched (2) -> 2.20
    { participantId: 2, problem: 'A', timeMs: min(15), verdict: 'OK', score: 0.2 },
    { participantId: 2, problem: 'A', timeMs: min(30), verdict: 'OK', score: 0.9 },
    { participantId: 2, problem: 'A', timeMs: min(40), verdict: 'RE', score: 0.01 },
    // Z: A=0.50, B=0.30 -> 0.80, time 50+60 -> loses the tie to X
    { participantId: 3, problem: 'A', timeMs: min(50), verdict: 'OK', score: 0.5 },
    { participantId: 3, problem: 'B', timeMs: min(60), verdict: 'OK', score: 0.3 },
    { participantId: 3, problem: 'B', timeMs: min(70), verdict: 'OK', score: 5 }, // worse than the default
  ], { contest: { name: 'T', duration: 300 * 60, standingsPlugin: 'icaic' } });
  const settings = { scoreDirection: 'lower', startingScore: '2', awards: '' };

  assert.equal(buildModel(data, { scoreDirection: 'lower' }).needsStartingScore, true);
  const m = buildModel(data, settings);
  assert.equal(m.mode, 'icaic');
  assert.equal(m.lowerIsBetter, true);
  // Contest start: every team holds the default on both tasks.
  assert.deepEqual(rank(m).map((r) => [r.team.name, r.totals.score, r.place]), [['X', 4, 1], ['Y', 4, 1], ['Z', 4, 1]]);

  const r = new Resolver(m);
  while (r.next().type !== 'done');
  const final = rank(m, r.state.revealed).map((x) => [x.team.name, Math.round(x.totals.score * 1e6) / 1e6, x.place]);
  assert.deepEqual(final, [['X', 0.8, 1], ['Z', 0.8, 2], ['Y', 2.2, 3]]);
  assert.equal(m.teams.find((t) => t.id === 2).cells.A.final.full, true);
  assert.equal(m.teams.find((t) => t.id === 3).cells.B.final.bestMs, min(60));

  // Higher-is-better ICAIC is unchanged by a stray starting score.
  const hi = buildModel(data, { startingScore: '2', freezeMinutes: 240 });
  assert.equal(hi.lowerIsBetter, false);
  assert.equal(rank(hi)[0].team.name, 'Z');
});
