import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseCsv,
  parseTimeMs,
  parseSubmissionsCsv,
  SUBMISSIONS_TEMPLATE,
} from '../public/js/import.js';
import { buildModel, icaicView, countReveals } from '../public/js/model.js';
import { generateDemo } from '../public/js/demo.js';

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
  const data = parseSubmissionsCsv(SUBMISSIONS_TEMPLATE, { contestName: 'Template Contest', durationMinutes: 300 });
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

test('parseSubmissionsCsv: natural problem order, virtual flag, bad rows and bad numbers are reported', () => {
  const csv = [
    'login,problem,timeFromStart,verdict,privateScore,publicScore,chosen,virtual',
    'u1,P10,120000ms,OK,42.5,40,true,false',
    'u1,P2,00:05:00,OK,100,abc,true,false',
    'u2,P2,10m,OK,80,81,true,true',
    'u3,P2,bad-time,OK,100,100,true,false',
  ].join('\n');

  const data = parseSubmissionsCsv(csv, { contestName: 'AI Cup' });
  assert.deepEqual(data.problems.map((p) => p.alias), ['P2', 'P10']);
  assert.equal(data.submissions.length, 3);
  assert.equal(data.submissions[1].valScore, null);
  assert.equal(data.participants.find((p) => p.login === 'u2').virtual, true);
  assert.ok(data.warnings.some((w) => w.includes('unrecognized time')));
  assert.ok(data.warnings.some((w) => w.includes('non-numeric')));
  assert.ok(data.warnings.some((w) => w.includes('virtual participation')));
});

test('parseSubmissionsCsv rejects missing required columns', () => {
  assert.throws(() => parseSubmissionsCsv('login,problem,timeFromStart\nu1,A,00:10:00'), /verdict/);
});

test('parseSubmissionsCsv maps privateScore, publicScore and chosen to testScore, valScore and flagged (case-insensitive headers, any column order)', () => {
  const subs = [
    'RUNID,login,problem,PrivateScore,publicscore,chosen,verdict,timeFromStart',
    '1,t1,A,0.85,0.80,true,OK,00:20:00',
    '2,t2,A,0.90,0.91,1,OK,00:30:00',
    '3,t1,B,3,3.2,yes,OK,00:40:00',
    '4,t2,B,2.5,2.4,TRUE,OK,00:50:00',
    '5,t2,B,1.0,2.0,false,OK,00:55:00',
  ].join('\n');

  const data = parseSubmissionsCsv(subs, { contestName: 'ICAIC Test' });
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
  const data = parseSubmissionsCsv('id,login,problem,timeFromStart,verdict,testScore,valScore,flagged\n7,u1,A,00:05:00,OK,0.7,0.8,true\n');
  assert.throws(() => parseSubmissionsCsv('login,problem,time,verdict\nu1,A,00:05:00,OK\n'), /timeFromStart/);
  assert.deepEqual(data.submissions[0], { id: 1, participantId: 'u1', problem: 'A', timeMs: 300000, verdict: 'OK', testScore: null, valScore: null, flagged: false });
});

test('example submissions CSV in ./data parses cleanly and has submissions to reveal', () => {
  const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  const data = parseSubmissionsCsv(fs.readFileSync(path.join(dataDir, 'icaic-demo-submissions.csv'), 'utf8'), { contestName: 'demo' });
  assert.equal(data.warnings.length, 0);
  const model = buildModel(data, { freezeMinutes: '04:00:00' });
  assert.ok(countReveals(model) > 0);
  assert.ok(model.teams.every((t) => t.country && t.flag));
});

test('demo generator produces flagged submissions before and after a 4h freeze', () => {
  const data = generateDemo();
  assert.ok(data.submissions.some((s) => s.flagged && s.timeMs < 240 * 60000));
  assert.ok(countReveals(buildModel(data, { freezeMinutes: 240 })) > 0);
});

test('optional country/flag column parses from submissions', () => {
  const subs = [
    'login,name,flag,problem,timeFromStart,verdict',
    't1,Team SG,sg,A,00:10:00,OK',
    't2,Team NoFlag,,A,00:15:00,OK',
    't3,Team Emoji,🇯🇵,A,00:20:00,OK',
  ].join('\n');

  const data = parseSubmissionsCsv(subs);
  const model = buildModel(data);
  assert.equal(model.teams.find((t) => t.login === 't1').flag, '🇸🇬');
  assert.equal(model.teams.find((t) => t.login === 't2').flag, '');
  assert.equal(model.teams.find((t) => t.login === 't3').flag, '🇯🇵');
  assert.equal(data.participants.find((p) => p.login === 't2').country, undefined);
});
