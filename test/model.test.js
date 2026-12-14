import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, icaicView, StagedResolver, medalForPlace, formatPlace, parseIcaicTasks, parseFreezeMs, countReveals, formatScore, formatTimeMs, contestHeadings, debugHeader, debugRow, isKnownVerdict } from '../public/js/model.js';
import { generateDemo } from '../public/js/demo.js';

const min = (m) => m * 60000;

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

test('parseIcaicTasks parses higher/lower/default formats and ignores comments', () => {
  const map = parseIcaicTasks('# comment\nA: higher 0.6 0.95\nB: lower 5 2\nC: 0 10\n');
  assert.deepEqual(map.get('A'), { direction: 'higher', baseline: 0.6, sc: 0.95 });
  assert.deepEqual(map.get('B'), { direction: 'lower', baseline: 5, sc: 2 });
  assert.deepEqual(map.get('C'), { direction: 'higher', baseline: 0, sc: 10 });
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

function stagedFixture(settings = {}) {
  return buildModel(icaicContest([
    // before the freeze
    sub(1, 'A', 10, 0.70, 0.72, true),
    sub(2, 'A', 20, 0.90, 0.80, true),
    sub(3, 'A', 30, 0.80, 0.99),          // not flagged: its test score never counts
    sub(4, 'A', 35, null, 0.99, false, { verdict: 'RE' }), // failed run with no validation score
    sub(1, 'B', 40, 0.85, 0.85, true),
    sub(2, 'B', 50, 0.70, 0.60),
    sub(3, 'B', 60, 0.78, 0.60),
    sub(1, 'C', 70, 0.93, 0.60),
    sub(2, 'C', 80, 0.915, 0.75, true),
    sub(3, 'C', 90, 0.80, 0.60),
    // after the freeze
    sub(3, 'A', 250, 0.95, 0.90, true),   // Z's first flagged result
    sub(1, 'A', 255, 0.65, 0.65, true),   // lower test score than X's flagged 0.72: skipped
    sub(2, 'B', 260, 0.99, 0.90, true),   // Y's first flagged result on B
    sub(4, 'A', 270, null, 0.99, true, { verdict: 'RE' }), // W's first flagged result: a failed run, 0 points
    sub(3, 'A', 280, 0.90, 0.85, true),   // lower test score than Z's 0.90: skipped
    sub(2, 'C', 290, 0.50, 0.99),         // not flagged: ignored
  ]), {
    freezeMinutes: HOUR4,
    icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95\nC: higher 0.60 0.95',
    ...settings,
  });
}

test('ICAIC staged resolver: step list is raw A, normalised A/B/C, promotion, chronological flagged reveals, best scores, medals', () => {
  const m = stagedFixture();
  assert.deepEqual(m.steps.map((s) => [s.type, s.raw ?? null, s.alias ?? null, s.teamId ?? null]), [
    ['val', true, 'A', null],
    ['val', false, 'A', null],
    ['val', false, 'B', null],
    ['val', false, 'C', null],
    ['promote', null, null, null],
    ['reveal', null, 'A', 3],
    ['reveal', null, 'B', 2],
    ['reveal', null, 'A', 4],
    ['best', null, 'A', null],
    ['best', null, 'B', null],
    ['best', null, 'C', null],
    ['medals', null, null, null],
  ]);
  assert.deepEqual(m.steps.filter((s) => s.type === 'best').map((s) => s.teamIds), [[3], [2], [2]]);
  assert.equal(countReveals(m), 3);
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
  assert.equal(m.icaic.A.val.maxSubmission, 0.90);
  assert.equal(m.icaic.A.val.maxScore, 0.915);
  assert.equal(m.icaic.C.val.maxScore, 0.93); // X's 0.93 exceeds the reference score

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
  assert.equal(m.icaic.A.test.maxSubmission, 0.90);
  assert.equal(m.icaic.A.test.maxScore, 0.915);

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

test('a test cell is final only once no submission still to be revealed replaces its result', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.70, 0.70, true),
    sub(2, 'A', 20, 0.70, 0.80, true),
    sub(1, 'A', 250, 0.70, 0.75, true),   // replaces X's 0.70
    sub(2, 'A', 255, 0.70, 0.65, true),   // lower than Y's 0.80: skipped, so Y's result already counts
    sub(1, 'A', 260, 0.70, 0.90, true),   // replaces X's 0.75
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95\nC: higher 0.60 0.95' });
  const promote = m.steps.findIndex((s) => s.type === 'promote') + 1;
  const cell = (pos, name) => icaicView(m, pos).rows.find((r) => r.team.name === name).cells.A;
  assert.deepEqual(m.steps.filter((s) => s.type === 'reveal').map((s) => s.teamId), [1, 1]);
  assert.equal(cell(promote, 'X').final, false);
  assert.equal(cell(promote, 'Y').final, true);
  assert.equal(cell(promote + 1, 'X').final, false);
  near(cell(promote + 1, 'X').raw, 0.75);
  assert.equal(cell(promote + 2, 'X').final, true);
  near(cell(promote + 2, 'X').raw, 0.90);
});

test('ICAIC cells carry the raw score their normalised one comes from (shown in debug mode)', () => {
  const m = stagedFixture();
  const raws = (pos) => Object.fromEntries(icaicView(m, pos).rows.map((r) => [r.team.name, Object.values(r.cells).map((c) => c.raw)]));
  // Validation stages: the best valScore before the freeze of the tasks shown so far.
  assert.deepEqual(raws(4), { X: [0.70, 0.85, 0.93], Y: [0.90, 0.70, 0.915], Z: [0.80, 0.78, 0.80], W: [null, null, null] });
  // Test stages: the testScore of the flagged submission behind the cell, nothing while it is pending.
  assert.deepEqual(raws(5), { X: [0.72, 0.85, null], Y: [0.80, null, 0.75], Z: [null, null, null], W: [null, null, null] });
  // After the reveals: X keeps its 0.72 (the later 0.65 is worse), and W's failed run has no raw score.
  assert.deepEqual(raws(8), { X: [0.72, 0.85, null], Y: [0.80, 0.90, 0.75], Z: [0.90, null, null], W: [null, null, null] });
});

test('debugHeader and debugRow: the values debug mode shows for a row, for copying', () => {
  const m = stagedFixture();
  assert.deepEqual(debugHeader(m), ['Place', 'Team',
    'A score', 'A raw', 'A time (ms)', 'A val', 'A val raw', 'B score', 'B raw', 'B time (ms)', 'B val', 'B val raw',
    'C score', 'C raw', 'C time (ms)', 'C val', 'C val raw',
    'Val total', 'Score', 'Total time (ms)']);
  const row = (pos, name) => debugRow(m, icaicView(m, pos).rows.find((r) => r.team.name === name));
  const y = m.teams.find((t) => t.name === 'Y').icaic;
  const val = [String(y.valAll.A.norm), '0.9', String(y.valAll.B.norm), '0.99', String(y.valAll.C.norm), '0.915'];
  // Nothing shown yet: only the validation scores of the flagged submissions that debug mode adds.
  assert.deepEqual(row(0, 'Y'), ['', 'Y', '', '', '', val[0], val[1], '', '', '', val[2], val[3], '', '', '', val[4], val[5], String(y.valTotal), '', '']);
  // First stage: the raw score alone; then normalised, task by task.
  assert.deepEqual(row(1, 'Y').slice(0, 4), ['1', 'Y', '', '0.9']);
  assert.deepEqual(row(2, 'Y').slice(0, 4), ['1', 'Y', String(n915(0.90)), '0.9']);
  // Test stages: full precision, '?' for a result still to be revealed, the submission time of each
  // result (the time from the contest start), and the totals.
  const y5 = icaicView(m, 5).rows.find((r) => r.team.name === 'Y');
  const usedA = String(y5.cells.A.timeMs), usedC = String(y5.cells.C.timeMs);
  assert.deepEqual(row(5, 'Y'), ['2', 'Y', String(y5.cells.A.score), '0.8', usedA, val[0], val[1], '?', '', '', val[2], val[3],
    String(y5.cells.C.score), '0.75', usedC, val[4], val[5], String(y.valTotal), String(y5.totals.score), String(y5.totals.totalTimeMs)]);
  assert.equal(y5.totals.totalTimeMs, y5.cells.A.timeMs + y5.cells.C.timeMs);
  assert.equal(y5.totals.timeMs, y5.totals.totalTimeMs);
  // A participant without flagged submissions on a task has no validation score for it.
  assert.deepEqual(row(5, 'X').slice(12, 17), ['', '', '', '', '']);
});

test('ICAIC raw score of a flagged result that earns 0 points', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.50, 0.55, true),                      // below the baseline: 0 points, raw 0.55
    sub(2, 'A', 20, 0.50, 0.99, true, { verdict: 'RE' }),   // a failed run first: no raw score yet
    sub(2, 'A', 30, 0.50, 0.58, true),                      // then a scored one that earns 0 as well
    sub(3, 'A', 40, 0.90, 0.90, true),
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95' });
  const v = icaicView(m, m.steps.findIndex((s) => s.type === 'promote') + 1);
  assert.deepEqual(v.rows.map((r) => [r.team.name, r.cells.A.score > 0, r.cells.A.raw]), [['Z', true, 0.90], ['X', false, 0.55], ['Y', false, 0.58]]);
});

test('ICAIC stage 7: flagged submissions after the freeze are revealed one by one in time order, worse ones skipped', () => {
  const m = stagedFixture();
  const r = new StagedResolver(m);
  for (let i = 0; i < 5; i++) r.next();

  let act = r.next();
  assert.deepEqual([act.type, act.teamId, act.alias, act.timeMs], ['reveal', 3, 'A', min(250)]);
  assert.deepEqual(names(r.view()), ['X', 'Y', 'Z', 'W']);
  near(r.view().rows[2].totals.score, n915(0.90));

  // X's flagged submission at 4:15 has a lower test score than the one it holds and never becomes a step.
  act = r.next();
  assert.deepEqual([act.type, act.teamId, act.alias, act.timeMs], ['reveal', 2, 'B', min(260)]);
  assert.deepEqual(names(r.view()), ['Y', 'X', 'Z', 'W']);
  near(act.after.score - act.before.score, n915(0.90));

  // A failed flagged run still puts the team on the board, with 0 points.
  act = r.next();
  assert.deepEqual([act.type, act.teamId, act.alias], ['reveal', 4, 'A']);
  const w = r.view().rows[3];
  assert.deepEqual([w.team.name, w.promoted, w.totals.score, w.totals.totalTimeMs, w.place], ['W', true, 0, 0, 4]);

  // Best score per task, in task order; a team holding several stacks them.
  const bestOf = (v) => Object.fromEntries(v.rows.map((x) => [x.team.name, x.best]));
  assert.deepEqual(bestOf(r.view()), { Y: [], X: [], Z: [], W: [] });
  act = r.next();
  assert.deepEqual([act.type, act.alias, act.teamIds], ['best', 'A', [3]]);
  near(act.score, n915(0.90));
  assert.deepEqual([r.next().alias, r.next().alias], ['B', 'C']);
  assert.deepEqual(bestOf(r.view()), { Y: ['B', 'C'], X: [], Z: ['A'], W: [] });
  assert.equal(r.view().medals, false);
  assert.equal(r.next().type, 'medals');
  assert.equal(r.state.done, true);
  assert.deepEqual(bestOf(r.view()).Y, ['B', 'C']);
  assert.equal(r.next().type, 'done');

  // Final standings use each team's highest test score among its flagged submissions per task.
  const final = r.view();
  assert.deepEqual(final.rows.map((x) => [x.team.name, x.place]), [['Y', 1], ['X', 2], ['Z', 3], ['W', 4]]);
  near(final.rows[0].totals.score, n915(0.80) + n915(0.90) + n915(0.75));
  near(final.rows[1].totals.score, n915(0.72) + n915(0.85));
  near(final.rows[2].totals.score, n915(0.90));
  assert.equal(final.medals, true);
  assert.deepEqual(final.rows.map((x) => x.medal?.key), ['gold', 'gold', 'gold', 'gold']);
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
  assert.equal(r.next().type, 'best');
  assert.equal(r.fastForward(), null);
  r.next(); r.next();
  assert.equal(r.next().type, 'medals');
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
    freezeMinutes: HOUR4, icaicTasks: 'A: lower 5 2\nB: higher 0.60 0.95',
  });
  assert.deepEqual(icaicView(m, 1).rows.map((r) => [r.team.name, r.cells.A.raw]), [['Y', 2.5], ['X', 3], ['Z', 6]]);
  const final = icaicView(m, m.steps.length);
  const x = final.rows.find((r) => r.team.name === 'X');
  assert.equal(formatScore(x.cells.A.score), '74.0741');
  assert.equal(formatScore(x.cells.B.score), '79.3651');
  assert.equal(x.totals.totalTimeMs, min(10) + min(40));
  const z = final.rows.find((r) => r.team.name === 'Z');
  assert.deepEqual([z.totals.score, z.totals.totalTimeMs, z.place], [0, 0, 3]);
});

test('ICAIC: excluded participants do not affect normalisation; ties on total and time share a range of places', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.80, 0.80, true),
    sub(2, 'A', 10, 0.80, 0.80, true),
    sub(3, 'A', 20, 0.80, 0.80, true),
    sub(4, 'A', 5, 0.99, 0.99, true),
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95', excluded: 'w' });
  assert.equal(m.teams.length, 3);
  assert.equal(m.icaic.A.test.maxScore, 0.915);
  assert.equal(m.icaic.A.val.maxScore, 0.915);
  const final = icaicView(m, m.steps.length);
  assert.deepEqual(final.rows.map((r) => [r.team.name, r.place, r.placeEnd, formatPlace(r)]), [['X', 1, 2, '1'], ['Y', 1, 2, '1'], ['Z', 3, 3, '3']]);
});

test('ICAIC test stage: the test total takes precedence, those tied (including on a total of 0) share a rank and are listed in validation order', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.70, 0.50, true), // X: test below the baseline -> 0
    sub(2, 'A', 10, 0.90, 0.40, true), // Y: 0 as well, better validation than X
    sub(3, 'A', 10, 0.65, 0.80, true), // Z: worst validation, the only test score above 0
    sub(4, 'A', 10, 0.80, null, true, { verdict: 'RT' }), // W: failed flagged run -> 0, no validation
    sub(4, 'A', 20, 0.80, 0.10, false), // W: unflagged, counts for validation only
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95' });
  const promoteIdx = m.steps.findIndex((s) => s.type === 'promote');
  assert.deepEqual(names(icaicView(m, promoteIdx)), ['Y', 'W', 'X', 'Z']);
  for (const pos of [promoteIdx + 1, m.steps.length]) {
    const v = icaicView(m, pos);
    assert.deepEqual(v.rows.map((r) => [r.team.name, formatPlace(r), r.totals.score > 0]),
      [['Z', '1', true], ['Y', '2', false], ['W', '2', false], ['X', '2', false]]);
  }
});

test('ICAIC valTotal: validation scores of the flagged submissions of the whole contest, those after the freeze included, order those sharing a rank in the test stages', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.70, 0.50, true), // X: test below the baseline -> 0
    sub(1, 'A', 20, 0.80, null), // the better of X's two before the freeze, but not flagged
    sub(1, 'B', 30, 0.75, null), // not flagged either
    sub(2, 'A', 10, 0.65, 0.50, true), // Y: test 0 as well, behind X before the freeze
    sub(2, 'C', HOUR4 + 5, 0.97, 0.50, true), // flagged after the freeze: Y overtakes X on validation
    sub(3, 'C', HOUR4 + 6, 0.99, null), // not flagged: does not count, nor raise Max_Score
    sub(3, 'A', 10, 0.50, 0.40, true), // Z: validation below the baseline -> 0
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95\nC: higher 0.60 0.95' });
  const team = (name) => m.teams.find((t) => t.name === name).icaic;
  // Normalized over the flagged submissions of the whole contest: C's best, 0.97, is above the reference score.
  assert.equal(m.icaic.C.val.maxScore, 0.915);
  assert.equal(m.icaic.C.valAll.maxScore, 0.97);
  near(team('X').valTotal, n915(0.70));
  assert.equal(team('X').valAll.A.raw, 0.70);
  assert.equal(team('X').valAll.B, null);
  near(team('Y').valTotal, n915(0.65) + 100);
  assert.equal(team('Y').val.C, null);
  assert.equal(team('Y').valAll.C.raw, 0.97);
  assert.equal(team('Z').valTotal, 0);
  // The validation stages still show the board as it was at the freeze...
  const promoteIdx = m.steps.findIndex((s) => s.type === 'promote');
  assert.deepEqual(names(icaicView(m, promoteIdx)), ['X', 'Y', 'Z']);
  // ...while the test stages list those tied on the test result by the validation scores of their flagged submissions.
  const v = icaicView(m, promoteIdx + 1);
  assert.deepEqual(v.rows.map((r) => [r.team.name, formatPlace(r)]), [['Y', '1'], ['X', '1'], ['Z', '1']]);
});

test('ICAIC: participants tied on the validation score are ordered by their earliest submission', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 30, 0.50, 0.50, true), // X: validation and test below the baseline -> 0
    sub(2, 'A', 20, 0.50, 0.50, true), // Y: the same scores, submitted earlier
    sub(3, 'A', 25, 0.55, 0.50, true), // Z: 0 as well
    sub(3, 'B', 10, 0.40, null), // Z's earliest, not flagged
    sub(4, 'A', 5, null, 0.50, true), // W: no validation score at all
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95\nC: higher 0.60 0.95' });
  assert.deepEqual(m.teams.map((t) => t.icaic.valFirstMs), [min(30), min(20), min(25), null]);
  // Normalised A alone: Y before Z before X; W has no submission behind its 0.
  assert.deepEqual(icaicView(m, 2).rows.map((r) => [r.team.name, r.place]), [['Y', 1], ['Z', 2], ['X', 3], ['W', 4]]);
  // With B shown, Z's submission at 0:10 is the earliest.
  assert.deepEqual(names(icaicView(m, 3)), ['Z', 'Y', 'X', 'W']);
  // Test stages: everyone has a test total of 0, so no time, and they all share place 1, listed in
  // validation order.
  const final = icaicView(m, m.steps.length);
  assert.deepEqual(final.rows.map((r) => [r.team.name, r.place, r.totals.totalTimeMs]),
    [['Y', 1, 0], ['Z', 1, 0], ['X', 1, 0], ['W', 1, 0]]);
});

test('ICAIC without a freeze time: nothing to show before the reveals, every flagged submission is revealed', () => {
  const m = stagedFixture({ freezeMinutes: '' });
  assert.equal(m.freezeMs, 0);
  assert.deepEqual(names(icaicView(m, 4)), ['W', 'X', 'Y', 'Z']);
  // Waiting for their reveals, in the order of the validation scores of their flagged submissions.
  const promoted = icaicView(m, 5);
  assert.deepEqual(names(promoted), ['Y', 'Z', 'X', 'W']);
  assert.ok(promoted.rows.every((r) => !r.promoted && r.totals == null));
  const final = icaicView(m, m.steps.length);
  assert.deepEqual(names(final), ['Y', 'X', 'Z', 'W']);
});

test('medals follow contest rules 3.1: 4 gold, 4 silver, 4 bronze by place, ties at a boundary share the higher medal', () => {
  assert.deepEqual([1, 4, 5, 8, 9, 12, 13].map((p) => medalForPlace(p)?.key ?? null), ['gold', 'gold', 'silver', 'silver', 'bronze', 'bronze', null]);

  // 14 teams with distinct scores, except that the 4th and 5th are exactly tied (score and time),
  // and the last one never flags a submission.
  const scores = [0.90, 0.89, 0.88, 0.87, 0.87, 0.85, 0.84, 0.83, 0.82, 0.81, 0.80, 0.79, 0.78];
  const participants = Array.from({ length: 14 }, (_, i) => ({ id: i + 1, login: `t${i + 1}`, name: `T${String(i + 1).padStart(2, '0')}` }));
  const m = buildModel(icaicContest([
    ...scores.map((x, i) => sub(i + 1, 'A', 10, x, x, true)),
    sub(14, 'A', 10, 0.95, 0.95),
  ], { participants, problems: [{ alias: 'A' }] }), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95' });
  const final = icaicView(m, m.steps.length);
  assert.equal(final.medals, true);
  assert.deepEqual(final.rows.map((r) => [formatPlace(r), r.medal?.key ?? null]), [
    ['1', 'gold'], ['2', 'gold'], ['3', 'gold'], ['4', 'gold'], ['4', 'gold'], // five golds: the tie at the boundary
    ['6', 'silver'], ['7', 'silver'], ['8', 'silver'],
    ['9', 'bronze'], ['10', 'bronze'], ['11', 'bronze'], ['12', 'bronze'],
    ['13', null],
    ['14', null], // no flagged submission: unranked, no medal
  ]);
  // Medals are only on screen after the last step.
  assert.equal(icaicView(m, m.steps.length - 1).medals, false);
});

test('virtual participants are excluded by default, name overrides apply, unknown-verdict and late runs are ignored', () => {
  const data = icaicContest([
    sub(1, 'A', 20, 0.8, 0.8, true),
    sub(2, 'A', 10, 0.9, 0.9, true),
    sub(1, 'A', 30, 0.99, 0.99, true, { verdict: 'Running' }),  // still being judged
    sub(1, 'A', 400, 0.99, 0.99, true),                         // after the contest end
  ], {
    participants: [{ id: 1, login: 'real', name: 'Real Team' }, { id: 2, login: 'virt', name: 'Virtual Team', virtual: true }],
    problems: [{ alias: 'A' }],
  });
  const m = buildModel(data, { freezeMinutes: HOUR4, nameOverrides: 'REAL = Renamed' });
  assert.deepEqual(m.teams.map((t) => t.name), ['Renamed']);
  assert.equal(m.teams[0].icaic.flagged.A.length, 1);
  assert.deepEqual(buildModel(data, { freezeMinutes: HOUR4, includeVirtual: true }).teams.map((t) => t.name), ['Real Team', 'Virtual Team']);
  assert.equal(buildModel(data, { freezeMinutes: HOUR4, includeAfterEnd: true }).teams[0].icaic.flagged.A.length, 2);
});

test('demo data walks every step to consistent final standings', () => {
  const m = buildModel(generateDemo(), { freezeMinutes: HOUR4 });
  const r = new StagedResolver(m);
  const kinds = [];
  for (let a = r.next(); a.type !== 'done'; a = r.next()) kinds.push(a.type);
  assert.equal(kinds.filter((k) => k === 'val').length, m.problems.length + 1);
  assert.equal(kinds.filter((k) => k === 'promote').length, 1);
  assert.equal(kinds.filter((k) => k === 'best').length, m.problems.length);
  assert.ok(kinds.filter((k) => k === 'reveal').length > 10);
  assert.equal(kinds[kinds.length - 1], 'medals');
  // order of step kinds never goes backwards
  const rankOf = { val: 0, promote: 1, reveal: 2, best: 3, medals: 4 };
  assert.deepEqual(kinds, [...kinds].sort((a, b) => rankOf[a] - rankOf[b]));
  const reveals = m.steps.filter((s) => s.type === 'reveal');
  assert.ok(reveals.every((s, i) => i === 0 || reveals[i - 1].timeMs <= s.timeMs), 'reveals are chronological');
  assert.ok(reveals.every((s) => s.timeMs >= m.freezeMs));
  const ranked = r.view().rows.filter((x) => x.promoted);
  assert.ok(ranked.every((x, i) => i === 0 || ranked[i - 1].totals.score >= x.totals.score));
  assert.deepEqual(ranked.slice(0, 12).map((x) => x.medal.key), [...Array(4).fill('gold'), ...Array(4).fill('silver'), ...Array(4).fill('bronze')]);
});

test('contestHeadings defaults to "ICAIC <year>" and "<Type> Contest", with optional overrides', () => {
  const now = new Date(2026, 5, 1);
  assert.deepEqual(
    (({ title, subtitle }) => [title, subtitle])(contestHeadings({ contestType: 'individual' }, now)),
    ['ICAIC 2026', 'Individual Contest']);
  assert.deepEqual(
    (({ title, subtitle }) => [title, subtitle])(contestHeadings({ contestType: 'team', year: '2027' }, now)),
    ['ICAIC 2027', 'Team Contest']);
  const h = contestHeadings({ contestType: 'team', titleOverride: 'Grand Final', subtitleOverride: '  ' }, now);
  assert.deepEqual([h.title, h.subtitle, h.defaultTitle], ['Grand Final', 'Team Contest', 'ICAIC 2026']);
});

test('Scicomm reference scores normalize the validation and the test stages separately', () => {
  const referenceScores = [
    { alias: 'a', name: 'Accuracy', direction: 'higher', valMin: 0.60, valSc: 0.95, testMin: 0.50, testSc: 0.90 },
    { alias: 'B', name: 'RMSE', direction: 'lower', valMin: 5, valSc: 2, testMin: 6, testSc: 3 },
  ];
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.85, 0.80, true),
    sub(2, 'A', 20, 0.90, 0.95, true),
    sub(1, 'B', 30, 3, 4, true),
    sub(2, 'B', 40, 2.5, 3.5, true),
    sub(1, 'C', 50, 42, 43, true),
  ]), { freezeMinutes: HOUR4, referenceScores });

  assert.deepEqual(m.problems.map((p) => p.name), ['Accuracy', 'RMSE', 'C']);
  // Validation: the rules' worked examples (Max_Score is the reference score in both).
  near(m.icaic.A.val.maxScore, 0.915);
  near(m.icaic.B.val.maxScore, -2.3);
  const x = m.teams.find((t) => t.id === 1).icaic;
  const y = m.teams.find((t) => t.id === 2).icaic;
  near(x.val.A.norm, (100 * (0.85 - 0.60)) / (0.915 - 0.60));
  near(x.val.B.norm, (100 * (-3 + 5)) / (-2.3 + 5));
  // Test: its own Min and SC scores. On A the best submission (0.95) exceeds the reference 0.86.
  near(m.icaic.A.test.referenceScore, 0.86);
  assert.equal(m.icaic.A.test.maxScore, 0.95);
  near(x.flagged.A[0].score, (100 * (0.80 - 0.50)) / (0.95 - 0.50));
  near(y.flagged.A[0].score, 100);
  near(m.icaic.B.test.maxScore, -3.3);
  near(x.flagged.B[0].score, (100 * (-4 + 6)) / (-3.3 + 6));
  near(y.flagged.B[0].score, (100 * (-3.5 + 6)) / (-3.3 + 6));
  // No reference scores for C: the raw value is used as points.
  assert.equal(m.icaic.C.test.hasNorm, false);
  assert.equal(x.flagged.C[0].score, 43);
});

test('ICAIC task result: the highest test score among the flagged submissions, those after the freeze included', () => {
  const m = buildModel(icaicContest([
    // X: the earlier flagged submission before the freeze has the lower valScore and the higher test score
    sub(1, 'A', 10, 0.70, 0.90, true),
    sub(1, 'A', 20, 0.80, 0.70, true),
    sub(1, 'A', 30, 0.99, 0.99),          // not flagged: never counts
    sub(1, 'B', 60, 3.0, 3.2, true),      // lower is better on B
    // Y: same test score twice, the earlier one stays
    sub(2, 'A', 15, 0.75, 0.80, true),
    sub(2, 'A', 25, 0.78, 0.80, true),
    // Z: no valScore at all, the test score alone decides
    sub(3, 'A', 40, null, 0.70, true),
    sub(3, 'A', 50, null, 0.85, true),
    // after the freeze
    sub(1, 'A', 250, 0.85, 0.65, true),   // lower test score than X's 0.90: skipped, whatever its valScore
    sub(2, 'A', 255, 0.70, 0.91, true),   // higher test score: replaces Y's 0.80, whatever its valScore
    sub(3, 'A', 260, 0.60, 0.85, true),   // same test score as Z's 0.85: skipped
    sub(1, 'B', 265, 3.5, 2.8, true),     // lower metric on B is the higher score: replaces X's 3.2
    sub(1, 'A', 270, 0.82, 0.93, true),   // higher test score: replaces X's 0.90
    sub(1, 'B', 275, 2.5, 3.0, true),     // worse than X's 2.8 on B: skipped
    sub(3, 'A', 280, 0.70, null, true, { verdict: 'RE' }), // failed run: 0 points, skipped
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95\nB: lower 5 2\nC: higher 0.60 0.95' });
  const r = new StagedResolver(m);
  const cell = (name, alias = 'A') => r.view().rows.find((x) => x.team.name === name).cells[alias];
  while (r.next().type !== 'promote');
  assert.deepEqual([cell('X').raw, cell('Y').raw, cell('Z').raw, cell('X', 'B').raw], [0.90, 0.80, 0.85, 3.2]);

  const reveals = m.steps.filter((s) => s.type === 'reveal');
  assert.deepEqual(reveals.map((s) => [s.teamId, s.alias, s.timeMs]),
    [[2, 'A', min(255)], [1, 'B', min(265)], [1, 'A', min(270)]]);
  // A result never goes down.
  for (const s of reveals) assert.ok(s.after.score > s.before.score);
  r.next();
  assert.equal(cell('Y').raw, 0.91);
  r.next();
  assert.equal(cell('X', 'B').raw, 2.8);
  r.next();
  assert.equal(cell('X').raw, 0.93);

  r.setPos(m.steps.length);
  const final = r.view();
  assert.deepEqual(final.rows.map((x) => [x.team.name, x.cells.A.raw]), [['X', 0.93], ['Y', 0.91], ['Z', 0.85]]);
  // The best flagged test score is the one the task is normalized over.
  assert.equal(final.rows[0].cells.A.score, 100);
  // The time of the submission that counts is the one summed.
  assert.deepEqual(final.rows.map((x) => x.totals.totalTimeMs), [min(270) + min(265), min(255), min(50)]);
});

test('ICAIC task result: two flagged submissions with the same valScore, the higher test score counts', () => {
  const m = buildModel(icaicContest([
    // X: both before the freeze, the later one has the higher test score
    sub(1, 'A', 10, 0.80, 0.70, true),
    sub(1, 'A', 20, 0.80, 0.85, true),
    // Y: both before the freeze, the earlier one has the higher test score
    sub(2, 'A', 15, 0.75, 0.82, true),
    sub(2, 'A', 25, 0.75, 0.60, true),
    // Z: one on each side of the freeze, the later one has the higher test score
    sub(3, 'A', 30, 0.70, 0.65, true),
    sub(3, 'A', 250, 0.70, 0.90, true),
    // W: lower is better on B, same valScore, the later one has the lower metric
    sub(4, 'B', 40, 3.0, 3.4, true),
    sub(4, 'B', 260, 3.0, 2.9, true),
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95\nB: lower 5 2\nC: higher 0.60 0.95' });
  const r = new StagedResolver(m);
  const raws = () => Object.fromEntries(r.view().rows.map((x) => [x.team.name, x.cells[x.team.name === 'W' ? 'B' : 'A'].raw]));
  while (r.next().type !== 'promote');
  assert.deepEqual(raws(), { X: 0.85, Y: 0.82, Z: 0.65, W: 3.4 });
  assert.deepEqual(m.steps.filter((s) => s.type === 'reveal').map((s) => [s.teamId, s.alias]), [[3, 'A'], [4, 'B']]);
  r.setPos(m.steps.length);
  assert.deepEqual(raws(), { X: 0.85, Y: 0.82, Z: 0.90, W: 2.9 });
});

test('ICAIC task result: between flagged submissions with the same score, the best raw metric is the one shown', () => {
  // Task C, test Min 9.6 and SC 73.465: both of X's flagged submissions are below the baseline.
  const m = buildModel(icaicContest([
    sub(1, 'C', 254, 13.1893, 5.9069, true),
    sub(1, 'C', 258, 13.1893, 6.3764, true),
    // Y: the same, one on each side of the freeze; Z: across two reveals; W: lower is better on B
    sub(2, 'C', 100, 12, 5.5, true),
    sub(2, 'C', 250, 12, 7.5, true),
    sub(3, 'C', 252, 11, 4, true),
    sub(3, 'C', 256, 11, 8, true),
    sub(3, 'C', 257, 11, 6, true),
    sub(4, 'B', 110, 3, 7.5, true),
    sub(4, 'B', 120, 3, 6.5, true),
    sub(4, 'B', 130, 3, null, true, { verdict: 'RE' }),
  ]), {
    freezeMinutes: HOUR4,
    referenceScores: [
      { alias: 'B', direction: 'lower', valMin: 5, valSc: 2, testMin: 6, testSc: 3 },
      { alias: 'C', direction: 'higher', valMin: 10.6, valSc: 74.79, testMin: 9.6, testSc: 73.465 },
    ],
  });
  // Nothing but each team's first result after the freeze is a step.
  assert.deepEqual(m.steps.filter((s) => s.type === 'reveal').map((s) => [s.teamId, s.timeMs]),
    [[3, min(252)], [1, min(254)]]);
  const r = new StagedResolver(m);
  r.setPos(m.steps.length);
  const cells = Object.fromEntries(r.view().rows.map((x) => [x.team.name, x.cells[x.team.name === 'W' ? 'B' : 'C']]));
  assert.deepEqual(Object.values(cells).map((c) => c.score), [0, 0, 0, 0]);
  assert.deepEqual([cells.X.raw, cells.Y.raw, cells.Z.raw, cells.W.raw], [6.3764, 7.5, 8, 6.5]);
});

test('ICAIC final result: the raw test score held at the end is the best one among the flagged submissions', () => {
  // Deterministic pseudo-random contests: scores on both sides of the baseline, ties, failed runs,
  // submissions on both sides of the freeze, a higher- and a lower-is-better task.
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  for (let round = 0; round < 200; round++) {
    const subs = [];
    for (let i = 0; i < 40; i++) {
      const flagged = rnd() < 0.6;
      subs.push(sub(pick([1, 2, 3, 4]), pick(['A', 'B']), Math.floor(rnd() * 299) + 1, pick([1, 2, 3, 4, 5, 6, 7, 8]),
        flagged ? pick([1, 2, 3, 4, 5, 6, 7, 8]) : null, flagged, rnd() < 0.1 ? { verdict: 'RE' } : {}));
    }
    const m = buildModel(icaicContest(subs), { freezeMinutes: pick(['', 100, 200, 300]), icaicTasks: 'A: higher 4 7\nB: lower 5 2' });
    const r = new StagedResolver(m);
    r.setPos(m.steps.length);
    for (const row of r.view().rows) {
      for (const [alias, best] of [['A', Math.max], ['B', Math.min]]) {
        const raws = subs.filter((x) => x.participantId === row.team.id && x.problem === alias && x.flagged && !x.verdict)
          .map((x) => x.testScore);
        assert.equal(row.cells[alias].raw ?? null, raws.length ? best(...raws) : null, `round ${round}, ${row.team.name} ${alias}`);
      }
    }
  }
});

test('Scicomm reference scores apply only to their own contest type', () => {
  const referenceScores = [
    { alias: 'A', contest: 'team', name: 'Team A', direction: 'higher', valMin: 0.60, valSc: 0.95, testMin: 0.50, testSc: 0.90 },
    { alias: 'A', contest: 'individual', name: 'Solo A', direction: 'lower', valMin: 5, valSc: 2, testMin: 6, testSc: 3 },
  ];
  const data = icaicContest([sub(1, 'A', 10, 0.85, 0.80, true)]);
  const team = buildModel(data, { freezeMinutes: HOUR4, referenceScores, contestType: 'team' });
  const solo = buildModel(data, { freezeMinutes: HOUR4, referenceScores, contestType: 'individual' });
  assert.equal(team.problems[0].name, 'Team A');
  assert.equal(solo.problems[0].name, 'Solo A');
  assert.equal(team.icaic.A.direction, 'higher');
  assert.equal(solo.icaic.A.direction, 'lower');
});

test('contest rules 2.8: higher total test score, then lower total submission time from the contest start; remaining ties share a rank and the next rank is skipped', () => {
  const participants = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, login: `t${i + 1}`, name: `T${i + 1}` }));
  const at = (participantId, problem, minute, score, extra = {}) => sub(participantId, problem, minute, score, score, true, extra);
  const m = buildModel(icaicContest([
    // T1 and T2: the same total; T2 submitted earlier.
    at(1, 'A', 90, 0.80),
    at(2, 'A', 80, 0.80),
    // T3: the time is summed across the tasks that beat the baseline: A and B, 30 minutes. C is
    // below it and adds none, nor does the failed run on C.
    at(3, 'A', 10, 0.70),
    at(3, 'B', 20, 0.75),
    at(3, 'C', 200, 0.50),
    at(3, 'C', 210, null, { verdict: 'RE' }),
    // T4: the same total as T3, a minute later in all.
    at(4, 'A', 10, 0.75),
    at(4, 'B', 21, 0.70),
    // T5: the time of the submission the task score comes from, the earlier of two with that score.
    at(5, 'A', 5, 0.62),
    at(5, 'A', 40, 0.65),
    at(5, 'A', 50, 0.65),
    // T6 and T7: the same total and time share rank 6, whatever their validation scores...
    sub(6, 'A', 60, 0.61, 0.64, true),
    sub(7, 'A', 60, 0.90, 0.64, true),
    // ...and T8 is on rank 8, not 7.
    at(8, 'A', 1, 0.63),
  ], { participants }), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95\nC: higher 0.60 0.95' });
  const final = icaicView(m, m.steps.length);
  assert.deepEqual(final.rows.map((r) => [r.team.name, formatPlace(r), r.totals.timeMs, r.medal?.key ?? null]), [
    ['T3', '1', min(30), 'gold'], ['T4', '2', min(31), 'gold'], ['T2', '3', min(80), 'gold'], ['T1', '4', min(90), 'gold'],
    ['T5', '5', min(40), 'silver'], ['T7', '6', min(60), 'silver'], ['T6', '6', min(60), 'silver'], ['T8', '8', min(1), 'silver'],
  ]);
  assert.equal(final.rows[0].totals.score, final.rows[1].totals.score);
  assert.equal(final.rows[2].totals.score, final.rows[3].totals.score);
});

test('the submission time of a result revealed after the freeze is its time from the contest start, the reveals stay in contest order', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.80, 0.80, true),
    sub(2, 'A', HOUR4 + 20, 0.80, 0.80, true),
    sub(3, 'A', HOUR4 + 10, 0.80, 0.80, true),
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95' });
  const reveals = m.steps.filter((s) => s.type === 'reveal');
  assert.deepEqual(reveals.map((s) => [s.teamId, s.timeMs, s.after.ms]), [[3, min(HOUR4 + 10), min(HOUR4 + 10)], [2, min(HOUR4 + 20), min(HOUR4 + 20)]]);
  const final = icaicView(m, m.steps.length);
  assert.deepEqual(final.rows.map((r) => [r.team.name, formatPlace(r)]), [['X', '1'], ['Z', '2'], ['Y', '3']]);
});

test('a total of 0 has no time: everyone on 0 shares a rank, whatever the time of the submissions behind it', () => {
  const participants = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, login: `t${i + 1}`, name: `T${i + 1}` }));
  const zero = (participantId, problem, minute, extra = {}) => sub(participantId, problem, minute, 0.50, 0.50, true, extra);
  const m = buildModel(icaicContest([
    // T1: above 0, and its B on 0 adds no time to its total.
    sub(1, 'A', 10, 0.80, 0.80, true),
    zero(1, 'B', 200),
    // T2 to T5: all on 0 with different times, over one task or two, a failed run included: no
    // time counts, so they all tie, listed in validation order.
    zero(2, 'A', 10),
    zero(3, 'A', 10),
    zero(3, 'B', 20),
    zero(4, 'A', 5, { testScore: null, valScore: null, verdict: 'RE' }),
    zero(4, 'A', 20),
    zero(5, 'C', 11),
    // T6: no chosen submission, unranked.
    sub(6, 'A', 10, 0.90, 0.90),
  ], { participants }), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95\nC: higher 0.60 0.95' });
  const final = icaicView(m, m.steps.length);
  assert.deepEqual(final.rows.map((r) => [r.team.name, formatPlace(r), r.totals?.timeMs ?? null]), [
    ['T1', '1', min(10)], ['T2', '2', 0], ['T3', '2', 0], ['T5', '2', 0], ['T4', '2', 0], ['T6', '6', null],
  ]);
});

test('the submission time decides before the validation score; those without a result go by their validation score and share a rank when it is the same', () => {
  const participants = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, login: `t${i + 1}`, name: `T${i + 1}` }));
  const m = buildModel(icaicContest([
    // The same test score: the better validation score of T1 does not put it before T2, which
    // submitted earlier.
    sub(1, 'A', 30, 0.90, 0.80, true),
    sub(2, 'A', 20, 0.70, 0.80, true),
    sub(3, 'A', HOUR4 + 5, 0.65, 0.80, true),
    // The same score and time: one rank, whatever the validation scores.
    sub(4, 'A', 20, 0.95, 0.80, true),
    // No chosen submission: no result, and no validation score of a chosen submission either.
    sub(5, 'A', 10, 0.99, 0.99),
    sub(6, 'A', 10, 0.61, 0.99),
  ], { participants }), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95' });
  const places = (pos) => icaicView(m, pos).rows.map((r) => [r.team.name, formatPlace(r)]);
  const promoteIdx = m.steps.findIndex((s) => s.type === 'promote');
  // While T3's result is still to be revealed, those without one wait in the validation order of their chosen submissions.
  assert.deepEqual(places(promoteIdx + 1), [['T4', '1'], ['T2', '1'], ['T1', '3'], ['T3', '4'], ['T5', '5'], ['T6', '5']]);
  assert.deepEqual(places(m.steps.length), [['T4', '1'], ['T2', '1'], ['T1', '3'], ['T3', '4'], ['T5', '5'], ['T6', '5']]);
});

test('participants are ranked by the total submission time of their results, also while some are still to be shown', () => {
  const m = buildModel(icaicContest([
    // X: both results before the freeze, complete from the start: 330 minutes.
    sub(1, 'A', 100, 0.80, 0.80, true),
    sub(1, 'B', 230, 0.80, 0.70, true),
    // Y: the same score. Its B comes after the freeze: A alone gives 60, and once B is shown 310.
    sub(2, 'A', 60, 0.70, 0.70, true),
    sub(2, 'B', HOUR4 + 10, 0.70, 0.80, true),
    // Z: a result before the freeze that a later one replaces: 70 until then.
    sub(3, 'A', 70, 0.65, 0.70, true),
    sub(3, 'A', HOUR4 + 20, 0.66, 0.80, true),
    // W: nothing chosen before the freeze, waits in validation order.
    sub(4, 'A', HOUR4 + 30, 0.90, 0.65, true),
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95\nB: higher 0.60 0.95\nC: higher 0.60 0.95' });
  const promoteIdx = m.steps.findIndex((s) => s.type === 'promote');
  const board = (pos) => icaicView(m, pos).rows.map((r) => [r.team.name, formatPlace(r), r.totals?.done ?? null, r.totals?.timeMs ?? null]);
  assert.deepEqual(board(promoteIdx + 1), [['X', '1', true, min(330)], ['Y', '2', false, min(60)], ['Z', '3', false, min(70)], ['W', '4', null, null]]);
  // Y's B is shown: Y is complete, on the same score as X with a lower total time.
  assert.deepEqual(board(promoteIdx + 2), [['Y', '1', true, min(310)], ['X', '2', true, min(330)], ['Z', '3', false, min(70)], ['W', '4', null, null]]);
  // Z's A is replaced, W's shown: everyone complete, still by the total time.
  const final = icaicView(m, m.steps.length);
  assert.ok(final.rows.every((r) => r.totals.done));
  assert.deepEqual(final.rows.map((r) => [r.team.name, formatPlace(r), r.totals.timeMs, r.totals.totalTimeMs]),
    [['Y', '1', min(310), min(310)], ['X', '2', min(330), min(330)], ['Z', '3', min(HOUR4 + 20), min(HOUR4 + 20)], ['W', '4', min(HOUR4 + 30), min(HOUR4 + 30)]]);
});

test('a failed run keeps its validation score, as on the public standings; only an accepted run scores on the test (rules 2.7)', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.70, 0.80, true),
    sub(2, 'A', 10, 0.90, 0.99, true, { verdict: 'RE' }), // Y: the best validation, a failed run
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95' });
  assert.deepEqual(icaicView(m, 1).rows.map((r) => [r.team.name, r.cells.A.raw]).slice(0, 2), [['Y', 0.90], ['X', 0.70]]);
  const final = icaicView(m, m.steps.length);
  assert.equal(final.rows[0].team.name, 'X');
  assert.equal(final.rows.find((r) => r.team.name === 'Y').totals.score, 0);
});

test('a verdict that is not Yandex Contest\'s is a failed run', () => {
  assert.equal(isKnownVerdict('OK'), true);
  assert.equal(isKnownVerdict(' re '), true);
  assert.equal(isKnownVerdict('ACCEPTED-ISH'), false);
  const m = buildModel(icaicContest([
    sub(1, 'A', 10, 0.70, 0.80, true, { verdict: 'ACCEPTED-ISH' }),
    sub(2, 'A', 10, 0.70, 0.70, true),
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95' });
  const final = icaicView(m, m.steps.length);
  assert.equal(final.rows[0].team.name, 'Y');
  assert.equal(final.rows.find((r) => r.team.name === 'X').totals.score, 0);
});

test('a submission at the end of the contest itself is too late (rules 2.7: before the deadline)', () => {
  const m = buildModel(icaicContest([
    sub(1, 'A', 299, 0.70, 0.70, true),
    sub(2, 'A', 300, 0.90, 0.90, true),
  ]), { freezeMinutes: HOUR4, icaicTasks: 'A: higher 0.60 0.95' });
  const final = icaicView(m, m.steps.length);
  assert.equal(final.rows[0].team.name, 'X');
  assert.ok(!final.rows.find((r) => r.team.name === 'Y')?.totals?.score);
});
