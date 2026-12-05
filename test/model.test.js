import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, rank, Resolver, parseAwards, countPendingCells, countryToFlag } from '../public/js/model.js';
import { generateDemo } from '../lib/demo.js';

const min = (m) => m * 60000;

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
  const m = buildModel(contest([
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
  const m = buildModel(contest([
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
  const m = buildModel(contest([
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
  const m = buildModel(contest([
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
    const m = buildModel(generateDemo(mode), { awards: '1-10: Top' });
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
    const m = buildModel(generateDemo(mode), { awards: '1-3: Top' });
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
  const mDefault = buildModel(data);
  assert.deepEqual(mDefault.teams.map((t) => t.name), ['Real Team']);

  const mIncluded = buildModel(data, { includeVirtual: true });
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
  const m = buildModel(data, { mode: 'score', excluded: 'jury' });
  assert.equal(m.maxScore.A, 60);
  assert.equal(m.teams[0].cells.A.final.full, true);
});

test('Yandex full-name CE and internal error verdicts do not add ICPC penalty', () => {
  const m = buildModel(contest([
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
  const m = buildModel(data, { nameOverrides: 'TeamABC = New Name' });
  assert.equal(m.teams[0].name, 'New Name');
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
  const m = buildModel(data);
  assert.equal(m.teams.find((t) => t.id === 1).flag, '🇸🇬');
  assert.equal(m.teams.find((t) => t.id === 1).country, 'SG');
  assert.equal(m.teams.find((t) => t.id === 2).flag, '');
});
