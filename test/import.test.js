import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseCsv,
  parseTimeMs,
  parseSubmissionsCsv,
  parseLeaderboardCsv,
  buildUploadedContest,
  SUBMISSIONS_TEMPLATE,
  LEADERBOARD_TEMPLATE,
} from '../lib/import.js';
import { buildModel, checkParity, countPendingCells } from '../public/js/model.js';
import { generateDemo } from '../lib/demo.js';

test('parseCsv handles UTF-8 BOM, CRLF, quoted commas, escaped quotes, and TSV', () => {
  const csv = '\uFEFFlogin,name,problem\r\nteam01,"Alpha, ""The"" Team",A\r\n\r\nteam02,Beta,B\r\n';
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed.headers, ['login', 'name', 'problem']);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0].cells, ['team01', 'Alpha, "The" Team', 'A']);
  assert.deepEqual(parsed.rows[1].cells, ['team02', 'Beta', 'B']);

  const tsv = 'login\tproblem\ttime\tverdict\nteam01\tA\t00:10:00\tOK\n';
  const parsedTsv = parseCsv(tsv);
  assert.equal(parsedTsv.delimiter, '\t');
  assert.deepEqual(parsedTsv.rows[0].cells, ['team01', 'A', '00:10:00', 'OK']);
});

test('parseTimeMs parses HH:MM:SS, units, and plain seconds', () => {
  assert.equal(parseTimeMs('00:00:00'), 0);
  assert.equal(parseTimeMs('01:23:45'), ((3600 + 23 * 60 + 45) * 1000));
  assert.equal(parseTimeMs('4:05:10.5'), ((4 * 3600 + 5 * 60 + 10.5) * 1000));
  assert.equal(parseTimeMs('5025000ms'), 5025000);
  assert.equal(parseTimeMs('120s'), 120000);
  assert.equal(parseTimeMs('45.5m'), 45.5 * 60000);
  assert.equal(parseTimeMs('300'), 300000);
  assert.equal(parseTimeMs('not-a-time'), null);
  assert.equal(parseTimeMs(''), null);
});

test('starter templates parse cleanly and pass parity check', () => {
  const data = buildUploadedContest(SUBMISSIONS_TEMPLATE, LEADERBOARD_TEMPLATE, {
    contestName: 'Template Contest',
    durationMinutes: 300,
  });
  assert.equal(data.problems.length, 2);
  assert.equal(data.participants.length, 2);
  assert.equal(data.submissions.length, 5);
  assert.equal(data.expectedStandings.length, 2);

  const model = buildModel(data, { freezeMinutes: 240 });
  const parity = checkParity(model, data.expectedStandings);
  assert.equal(parity.ok, true);
  assert.equal(parity.matched, 2);
  assert.equal(parity.mismatched, 0);
  assert.equal(parity.missing, 0);
  assert.equal(parity.extra, 0);
});

test('parseSubmissionsCsv infers scoring mode, natural problem order, and virtual flag', () => {
  const csv = [
    'login,problem,time,verdict,score,virtual',
    'u1,P10,120000ms,PT,42.5,false',
    'u1,P2,00:05:00,OK,100,false',
    'u2,P2,10m,PT,80,true',
    'u3,P2,bad-time,OK,100,false',
  ].join('\n');

  const data = parseSubmissionsCsv(csv, { contestName: 'AI Cup' });
  assert.equal(data.contest.standingsPlugin, 'scoring');
  assert.deepEqual(data.problems.map((p) => p.alias), ['P2', 'P10']);
  assert.equal(data.submissions.length, 3);
  assert.equal(data.participants.find((p) => p.login === 'u2').virtual, true);
  assert.ok(data.warnings.some((w) => w.includes('unrecognized time')));
  assert.ok(data.warnings.some((w) => w.includes('virtual participation')));
});

test('parseSubmissionsCsv and parseLeaderboardCsv reject missing required columns', () => {
  assert.throws(() => parseSubmissionsCsv('login,problem,time\nu1,A,00:10:00'), /verdict/);
  assert.throws(() => parseLeaderboardCsv('place,name\n1,Team A'), /login/);
});

test('checkParity detects mismatches, extra teams, missing teams, and tie ranges', () => {
  const subs = [
    'login,name,problem,time,verdict',
    'alice,Alice,A,00:10:00,CE',
    'alice,Alice,A,00:20:00,OK',
    'bob,Bob,A,00:20:00,OK',
    'jury,Jury Test,A,00:05:00,OK',
  ].join('\n');

  // Expected leaderboard assumes CE counts as +20 penalty, jury is excluded, and charlie is missing
  const lb = [
    'rank,login,name,solved,penalty',
    '1,bob,Bob,1,20',
    '2,alice,Alice,1,40',
    '3,charlie,Charlie,0,0',
  ].join('\n');

  const data = buildUploadedContest(subs, lb);
  const modelDefault = buildModel(data, { mode: 'icpc' });
  const p1 = checkParity(modelDefault, data.expectedStandings);
  assert.equal(p1.ok, false);
  assert.equal(p1.extra, 1); // jury
  assert.equal(p1.missing, 1); // charlie
  assert.equal(p1.mismatched, 2); // alice & bob places/penalty differ due to jury + countCE=false

  // Fixing settings (exclude jury, enable countCE) fixes alice & bob; only charlie remains missing
  const modelFixed = buildModel(data, { mode: 'icpc', countCE: true, excluded: 'jury' });
  const p2 = checkParity(modelFixed, data.expectedStandings);
  assert.equal(p2.matched, 2);
  assert.equal(p2.mismatched, 0);
  assert.equal(p2.extra, 0);
  assert.equal(p2.missing, 1);
  assert.equal(p2.missingRows[0].login, 'charlie');
});

test('checkParity works in scoring mode and supports tie ranges', () => {
  const subs = [
    'login,problem,time,verdict,score',
    't1,A,00:10:00,OK,100',
    't2,A,00:20:00,PT,75.5',
    't3,A,00:30:00,PT,75.5',
  ].join('\n');
  const lb = [
    'place,login,score',
    '1,t1,100',
    '2-3,t2,75.5',
    '2-3,t3,75.5',
  ].join('\n');

  const data = buildUploadedContest(subs, lb);
  const model = buildModel(data, { mode: 'score' });
  const parity = checkParity(model, data.expectedStandings);
  assert.equal(parity.ok, true);
  assert.equal(parity.matched, 3);
});

test('demo data passes parity check in ICPC, scoring, and ICAIC modes', () => {
  for (const mode of ['icpc', 'score', 'icaic']) {
    const data = generateDemo(mode);
    const model = buildModel(data, { mode });
    const parity = checkParity(model, data.expectedStandings);
    assert.equal(parity.ok, true, `demo ${mode} should pass parity`);
    assert.equal(parity.matched, model.teams.length);
  }
});

test('parseSubmissionsCsv supports optional ICAIC selected/test_score/test_verdict columns and infers icaic mode', () => {
  const subs = [
    'login,name,problem,time,verdict,score,selected,test_score,test_verdict',
    't1,Team One,A,00:20:00,OK,0.85,true,0.85,OK',
    't2,Team Two,A,00:30:00,OK,0.90,true,0.90,OK',
    't1,Team One,B,00:40:00,OK,3,true,3,OK',
    't2,Team Two,B,00:50:00,OK,2.5,true,2.5,OK',
  ].join('\n');
  const lb = [
    'place,login,score',
    '1,t2,187.8307',
    '2,t1,153.4392',
  ].join('\n');

  const data = buildUploadedContest(subs, lb, { contestName: 'ICAIC Test' });
  assert.equal(data.contest.standingsPlugin, 'icaic');
  const model = buildModel(data, { icaicTasks: 'A: higher 0.60 0.95\nB: lower 5 2' });
  assert.equal(model.mode, 'icaic');
  const parity = checkParity(model, data.expectedStandings);
  assert.equal(parity.ok, true);
  assert.equal(parity.matched, 2);
});

test('example CSV files in ./data parse cleanly, have frozen cells, and pass parity', () => {
  const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  for (const [prefix, expectedMode] of [
    ['yandex-icpc', 'icpc'],
    ['yandex-scoring', 'score'],
    ['icaic-demo', 'icaic'],
  ]) {
    const subs = fs.readFileSync(path.join(dataDir, `${prefix}-submissions.csv`), 'utf8');
    const lb = fs.readFileSync(path.join(dataDir, `${prefix}-leaderboard.csv`), 'utf8');
    const data = buildUploadedContest(subs, lb, { contestName: prefix });
    assert.equal(data.warnings.length, 0, `${prefix} should have no warnings`);
    const model = buildModel(data);
    assert.equal(model.mode, expectedMode);
    assert.ok(countPendingCells(model) > 0, `${prefix} should have frozen cells to resolve`);
    const parity = checkParity(model, data.expectedStandings);
    assert.equal(parity.ok, true, `${prefix} example should pass parity`);
    assert.equal(parity.matched, model.teams.length);
    assert.ok(model.teams.every((t) => t.country && t.flag), `${prefix} example teams should have country flags`);
  }
});

test('optional country/flag column parses from submissions or backfills from leaderboard', () => {
  const subs = [
    'login,name,flag,problem,time,verdict',
    't1,Team SG,sg,A,00:10:00,OK',
    't2,Team NoFlag,,A,00:15:00,OK',
    't3,Team Emoji,🇯🇵,A,00:20:00,OK',
  ].join('\n');
  const lb = [
    'place,login,name,country,solved,penalty',
    '1,t1,Team SG,SG,1,10',
    '2,t2,Team NoFlag,KR,1,15',
    '3,t3,Team Emoji,JP,1,20',
  ].join('\n');

  const data = buildUploadedContest(subs, lb);
  const model = buildModel(data, { mode: 'icpc' });
  assert.equal(model.teams.find((t) => t.login === 't1').flag, '🇸🇬');
  assert.equal(model.teams.find((t) => t.login === 't2').flag, '🇰🇷');
  assert.equal(model.teams.find((t) => t.login === 't3').flag, '🇯🇵');

  // Without leaderboard backfill, blank country stays empty
  const subsOnly = parseSubmissionsCsv(subs);
  assert.equal(subsOnly.participants.find((p) => p.login === 't2').country, undefined);
});
