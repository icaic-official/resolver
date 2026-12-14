import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseCsv,
  parseTimeMs,
  parseSubmissionsJson, parseReferenceScoresCsv, REFERENCE_SCORES_HEADER,
  SUBMISSIONS_TEMPLATE,
} from '../public/js/import.js';
import { buildModel, icaicView, countReveals } from '../public/js/model.js';
import { generateDemo } from '../public/js/demo.js';

// Builds a submissions JSON file from compact comma-separated lines (first line = field names; blank = absent).
function subsJson(text) {
  const [head, ...lines] = text.trim().split('\n');
  const keys = head.split(',');
  return JSON.stringify(lines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(keys.map((k, i) => [k, cells[i]]).filter(([, v]) => v !== undefined && v !== ''));
  }));
}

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

test('starter submissions template parses cleanly and resolves', () => {
  const data = parseSubmissionsJson(SUBMISSIONS_TEMPLATE, { contestName: 'Template Contest', durationMinutes: 300 });
  assert.equal(data.warnings.length, 0);
  assert.equal(data.problems.length, 2);
  assert.equal(data.participants.length, 2);
  assert.equal(data.submissions.length, 5);
  assert.equal(data.contest.duration, 300 * 60);

  const model = buildModel(data, { freezeMinutes: 240, icaicTasks: 'A: higher 0.60 0.95\nB: lower 5 2' });
  assert.equal(countReveals(model), 2);
  const rows = icaicView(model, model.steps.length).rows;
  assert.deepEqual(rows.map((r) => r.team.login), ['team02', 'team01']);
});

test('parseSubmissionsJson: natural problem order, virtual flag, bad rows and bad numbers are reported', () => {
  const csv = [
    'login,problem,timeFromStart,verdict,privateScore,publicScore,chosen,virtual',
    'u1,P10,120000ms,OK,42.5,40,true,false',
    'u1,P2,00:05:00,OK,100,abc,true,false',
    'u2,P2,10m,OK,80,81,true,true',
    'u3,P2,bad-time,OK,100,100,true,false',
  ].join('\n');

  const data = parseSubmissionsJson(subsJson(csv), { contestName: 'AI Cup' });
  assert.deepEqual(data.problems.map((p) => p.alias), ['P2', 'P10']);
  assert.equal(data.submissions.length, 3);
  assert.equal(data.submissions[1].valScore, null);
  assert.equal(data.participants.find((p) => p.login === 'u2').virtual, true);
  assert.ok(data.warnings.some((w) => w.includes('unrecognized time')));
  assert.ok(data.warnings.some((w) => w.includes('non-numeric')));
  assert.ok(data.warnings.some((w) => w.includes('virtual participation')));
});

test('parseSubmissionsJson rejects missing required fields, invalid JSON and non-arrays', () => {
  assert.throws(() => parseSubmissionsJson('[{"login": "u1",'), /Invalid submissions JSON/);
  assert.throws(() => parseSubmissionsJson('{"login": "u1"}'), /must be an array/);
  assert.throws(() => parseSubmissionsJson('  '), /empty/);
  assert.throws(() => parseSubmissionsJson('[]'), /no valid submissions/);
  assert.throws(() => parseSubmissionsJson(subsJson('login,problem,timeFromStart\nu1,A,00:10:00')), /verdict/);
});

test('parseSubmissionsJson maps privateScore, publicScore and chosen to testScore, valScore and flagged (case-insensitive headers, any column order)', () => {
  const subs = [
    'RUNID,login,problem,PrivateScore,publicscore,chosen,verdict,timeFromStart',
    '1,t1,A,0.85,0.80,true,OK,00:20:00',
    '2,t2,A,0.90,0.91,1,OK,00:30:00',
    '3,t1,B,3,3.2,yes,OK,00:40:00',
    '4,t2,B,2.5,2.4,TRUE,OK,00:50:00',
    '5,t2,B,1.0,2.0,false,OK,00:55:00',
  ].join('\n');

  const data = parseSubmissionsJson(subsJson(subs), { contestName: 'ICAIC Test' });
  assert.deepEqual(data.submissions[0], { id: 1, participantId: 't1', problem: 'A', timeMs: 1200000, verdict: 'OK', testScore: 0.85, valScore: 0.80, flagged: true });
  assert.equal(data.submissions[4].flagged, false);
  const model = buildModel(data, { freezeMinutes: 60, icaicTasks: 'A: higher 0.60 0.95\nB: lower 5 2' });
  const rows = icaicView(model, model.steps.length).rows;
  assert.equal(rows[0].team.login, 't2');
  assert.ok(Math.abs(rows[0].totals.score - 187.8307) < 1e-4);
  assert.equal(rows[1].team.login, 't1');
  assert.ok(Math.abs(rows[1].totals.score - 153.4392) < 1e-4);
});

test('old column names (id, time, testScore, valScore, flagged) are no longer read', () => {
  const data = parseSubmissionsJson(subsJson('id,login,problem,timeFromStart,verdict,testScore,valScore,flagged\n7,u1,A,00:05:00,OK,0.7,0.8,true\n'));
  assert.throws(() => parseSubmissionsJson(subsJson('login,problem,time,verdict\nu1,A,00:05:00,OK\n')), /timeFromStart/);
  assert.deepEqual(data.submissions[0], { id: 1, participantId: 'u1', problem: 'A', timeMs: 300000, verdict: 'OK', testScore: null, valScore: null, flagged: false });
});

test('example submissions JSON in ./data parses cleanly and has submissions to reveal', () => {
  const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  const data = parseSubmissionsJson(fs.readFileSync(path.join(dataDir, 'icaic-demo-submissions.json'), 'utf8'), { contestName: 'demo' });
  assert.equal(data.warnings.length, 0);
  const model = buildModel(data, { freezeMinutes: '04:00:00' });
  assert.ok(countReveals(model) > 0);
});

test('demo generator produces flagged submissions before and after a 4h freeze', () => {
  const data = generateDemo();
  assert.ok(data.submissions.some((s) => s.flagged && s.timeMs < 240 * 60000));
  assert.ok(countReveals(buildModel(data, { freezeMinutes: 240 })) > 0);
});


test('parseReferenceScoresCsv reads per-stage Min and SC scores as raw metrics', () => {
  const { references, warnings } = parseReferenceScoresCsv([
    REFERENCE_SCORES_HEADER,
    'A,team,Image Classification,higher,0.60,0.95,0.55,0.90',
    'B,Team,"Tabular, Regression",Lower,5,2,6,3',
    'C,team,Converted,lower,-5,-2,-6,-3',
    'A,individual,Solo Task,higher,0.1,0.2,0.3,0.4',
    'P,Practice,Warm-up,sideways,,,,',
  ].join('\n'));
  assert.deepEqual(references, [
    { alias: 'A', contest: 'team', name: 'Image Classification', direction: 'higher', valMin: 0.60, valSc: 0.95, testMin: 0.55, testSc: 0.90 },
    { alias: 'B', contest: 'team', name: 'Tabular, Regression', direction: 'lower', valMin: 5, valSc: 2, testMin: 6, testSc: 3 },
    { alias: 'C', contest: 'team', name: 'Converted', direction: 'lower', valMin: 5, valSc: 2, testMin: 6, testSc: 3 },
    { alias: 'A', contest: 'individual', name: 'Solo Task', direction: 'higher', valMin: 0.1, valSc: 0.2, testMin: 0.3, testSc: 0.4 },
  ]);
  assert.equal(warnings.length, 3);
  assert.equal(warnings[2], '1 practice task ignored');
});

test('parseReferenceScoresCsv rejects missing columns, bad values and an SC score that does not beat Min', () => {
  assert.throws(() => parseReferenceScoresCsv('ps_letter,contest,ps_name,direction (better),Min_Score (validation),SC_Score (validation)\nA,team,x,higher,1,2'),
    /missing required column\(s\): Min_Score \(test\), SC_Score \(test\)/);
  assert.throws(() => parseReferenceScoresCsv('ps_letter,ps_name,direction (better),Min_Score (validation),SC_Score (validation),Min_Score (test),SC_Score (test)\nA,x,higher,1,2,1,2'),
    /missing required column\(s\): contest/);
  assert.throws(() => parseReferenceScoresCsv(`${REFERENCE_SCORES_HEADER}\nA,mixed,x,higher,1,2,1,2`), /unrecognized contest "mixed"/);
  assert.throws(() => parseReferenceScoresCsv(`${REFERENCE_SCORES_HEADER}\nA,team,x,sideways,1,2,1,2`), /unrecognized direction/);
  assert.throws(() => parseReferenceScoresCsv(`${REFERENCE_SCORES_HEADER}\nA,team,x,higher,1,,1,2`), /SC_Score \(validation\) for task A is missing/);
  assert.throws(() => parseReferenceScoresCsv(`${REFERENCE_SCORES_HEADER}\nA,team,x,higher,1,2,2,1`), /test SC score for task A \(1\) must be higher/);
  assert.throws(() => parseReferenceScoresCsv(`${REFERENCE_SCORES_HEADER}\nA,team,x,lower,2,5,5,2`), /validation SC score for task A \(5\) must be lower/);
  assert.throws(() => parseReferenceScoresCsv(`${REFERENCE_SCORES_HEADER}\nA,team,x,higher,1,2,1,2\na,team,y,higher,1,2,1,2`), /more than once for the team contest/);
  assert.throws(() => parseReferenceScoresCsv(REFERENCE_SCORES_HEADER), /no task rows/);
  assert.throws(() => parseReferenceScoresCsv(`${REFERENCE_SCORES_HEADER}\nP,practice,x,higher,1,2,1,2`), /only practice tasks/);
});

test('parseSubmissionsJson ignores a university column', () => {
  const csv = [
    'login,name,University,problem,verdict,timeFromStart',
    'team01,Alpha,National University of Singapore,A,OK,00:10:00',
    'team02,Beta,,A,OK,00:15:00',
  ].join('\n');
  const data = parseSubmissionsJson(subsJson(csv));
  assert.deepEqual(data.participants, [{ id: 'team01', login: 'team01', name: 'Alpha' }, { id: 'team02', login: 'team02', name: 'Beta' }]);
  assert.equal(buildModel(data, {}).teams.every((t) => !('university' in t)), true);
});

test('parseSubmissionsJson accepts native JSON numbers, booleans and nulls', () => {
  const data = parseSubmissionsJson(JSON.stringify([
    { runId: 9, login: 'u1', name: 'One', problem: 'A', chosen: true, privateScore: 0.75, publicScore: 0, verdict: 'OK', timeFromStart: 300, usedTimeMillis: 299500 },
    { runId: 10, login: 'u1', problem: 'A', chosen: false, privateScore: null, publicScore: null, verdict: 'RE', timeFromStart: '00:06:00', virtual: false },
  ]));
  assert.equal(data.warnings.length, 0);
  assert.deepEqual(data.submissions, [
    { id: 9, participantId: 'u1', problem: 'A', timeMs: 300000, verdict: 'OK', testScore: 0.75, valScore: 0, flagged: true },
    { id: 10, participantId: 'u1', problem: 'A', timeMs: 360000, verdict: 'RE', testScore: null, valScore: null, flagged: false },
  ]);
  assert.deepEqual(data.participants, [{ id: 'u1', login: 'u1', name: 'One' }]);
});

test('parseSubmissionsJson ignores usedTimeMillis: the submission time of the ranking is timeFromStart (rules 2.8)', () => {
  const row = (extra) => ({ login: 'u1', problem: 'A', chosen: true, privateScore: 0.7, verdict: 'OK', timeFromStart: '00:10:00', ...extra });
  const data = parseSubmissionsJson(JSON.stringify([row({ usedTimeMillis: 123456 }), row({ problem: 'B', usedTimeMillis: 'x' }), row({ problem: 'C' })]));
  assert.deepEqual(data.warnings, []);
  assert.ok(data.submissions.every((s) => !('usedMs' in s) && s.timeMs === 600000));
  assert.equal(buildModel(data, {}).teams[0].icaic.flagged.A[0].timeMs, 600000);
});

test('parseSubmissionsJson refuses more than two chosen submissions for a task (rules 2.7)', () => {
  const row = (extra) => ({ login: 'u1', problem: 'A', chosen: true, privateScore: 0.7, verdict: 'OK', timeFromStart: '00:10:00', ...extra });
  assert.doesNotThrow(() => parseSubmissionsJson(JSON.stringify([row({}), row({}), row({ chosen: false })])));
  assert.throws(() => parseSubmissionsJson(JSON.stringify([row({}), row({}), row({})])), /up to two chosen submissions/);
});

test('parseSubmissionsJson warns of tasks with nothing chosen and of verdicts that are not Yandex Contest\'s', () => {
  const row = (extra) => ({ login: 'u1', problem: 'A', chosen: true, privateScore: 0.7, verdict: 'OK', timeFromStart: '00:10:00', ...extra });
  const data = parseSubmissionsJson(JSON.stringify([row({}), row({ problem: 'B', chosen: false }), row({ verdict: 'Weird' })]));
  assert.ok(data.warnings.some((w) => /none of them chosen/.test(w)), data.warnings.join('\n'));
  assert.ok(data.warnings.some((w) => /"WEIRD"|"Weird"/.test(w) && /failed runs/.test(w)), data.warnings.join('\n'));
});
