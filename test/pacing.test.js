import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSubmissionsJson, parseReferenceScoresCsv } from '../public/js/import.js';
import { buildModel, icaicView } from '../public/js/model.js';
import { revealExcitement, revealInfo, revealPace, revealMs, batchPace, estimateRun, REVEAL_MS, ROW_MS, MIN_MOVE_MS, CLOCK_STEP_MS } from '../public/js/pacing.js';

const data = (name) => readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8');

function synthetic(type) {
  const refs = parseReferenceScoresCsv(data('synthetic-reference-scores.csv'));
  return buildModel(parseSubmissionsJson(data(`synthetic-${type}-submissions.json`)), {
    contestType: type, freezeMinutes: '05:00:00', durationMinutes: '06:00:00', referenceScores: refs.references,
  });
}

test('a reveal that overtakes nobody is quick, wherever it stands', () => {
  assert.equal(revealExcitement({ from: 20, to: 20, n: 40, delta: 0 }), 0);
  for (const at of [0, 3, 30]) {
    const e = revealExcitement({ from: at, to: at, n: 40, delta: 100 });
    assert.ok(e <= 0.3);
  }
});

test('excitement grows with the jump and with how near the top the row lands', () => {
  const n = 40;
  const one = revealExcitement({ from: 30, to: 29, n });
  const five = revealExcitement({ from: 30, to: 25, n });
  const far = revealExcitement({ from: 39, to: 14, n });
  assert.ok(one < five && five < far);
  assert.equal(far, 1);
  // The same one-place jump counts for more the higher it lands.
  const bronze = revealExcitement({ from: 12, to: 11, n });
  const gold = revealExcitement({ from: 3, to: 2, n });
  const first = revealExcitement({ from: 1, to: 0, n });
  assert.ok(one < bronze && bronze < gold && gold < first);
  assert.equal(first, 1);
});

test('every reveal pops in the same time and climbs at the same speed', () => {
  const quick = revealPace({ e: 0.1, rows: 5 });
  const big = revealPace({ e: 1, rows: 20 });
  for (const k of ['suspenseMs', 'scoreMs', 'placesMs', 'settleMs']) assert.equal(quick[k], big[k], k);
  assert.deepEqual(quick.suspenseMs, REVEAL_MS.suspenseMs);
  // The climb takes as long as it is far: the same time a row, whatever the excitement.
  assert.equal(quick.moveMs, 5 * ROW_MS);
  assert.equal(big.moveMs, 20 * ROW_MS);
  assert.equal(revealPace({ e: 1, rows: 60 }).moveMs, 60 * ROW_MS);
  assert.equal(revealPace({ e: 0.2, rows: 60 }).moveMs, 60 * ROW_MS);
  // A jump of a place is still long enough to be seen.
  assert.equal(revealPace({ e: 1, rows: 1 }).moveMs, MIN_MOVE_MS);
  // Nothing moves: no wait for the row, and no place numbers when nobody drops.
  const still = revealPace({ e: 0, rows: 0 });
  assert.deepEqual([still.suspenseMs, still.scoreMs, still.placesMs, still.moveMs], [REVEAL_MS.suspenseMs, 0, 0, 0]);
  assert.equal(revealPace({ e: 0.6, rows: 2 }, false).placesMs, 0);
  // Autoplay pauses a fraction of its pause after a dull reveal, more after the biggest.
  assert.equal(revealPace({ e: 0, rows: 0 }, false, 1000).gapMs, 60);
  assert.equal(revealPace({ e: 1, rows: 3 }, true, 1000).gapMs, 400);
});

test('103 reveals fit in seven minutes with over a second for each press', () => {
  const REVEALS = 103, BUDGET_MS = 7 * 60000;
  const FOCUS_MS = 400 + CLOCK_STEP_MS; // going to the participant, then the clock's count
  const perPress = (animMs) => (BUDGET_MS - REVEALS * (FOCUS_MS + animMs)) / (2 * REVEALS);
  // At the synthetic contests' average reveal, and at an average climb of 20 rows.
  for (const type of ['individual', 'team']) {
    const model = synthetic(type);
    let n = 0, ms = 0;
    model.steps.forEach((step, i) => {
      if (step.type !== 'reveal') return;
      n++;
      ms += revealMs(revealPace(revealInfo(step, icaicView(model, i), icaicView(model, i + 1))));
    });
    assert.ok(perPress(ms / n) > 1200, type);
  }
  assert.ok(perPress(revealMs(revealPace({ e: 1, rows: 20 }))) > 1000);
});

test('a whole-board stage without a change of places skips the sort and the glance', () => {
  const moved = batchPace(36, 24, true);
  const still = batchPace(36, 24, false);
  assert.ok(moved.sortMs > 0 && moved.glanceMs > 0);
  assert.deepEqual([still.sortMs, still.glanceMs], [0, 0]);
  assert.ok(still.totalMs < moved.totalMs);
  assert.ok(moved.totalMs < 10000, 'under ten seconds for 36 rows');
  // A board that fits on the screen does not scroll.
  const small = batchPace(10, 0, true);
  assert.deepEqual([small.flyMs, small.glanceMs], [0, 0]);
  assert.ok(batchPace(200, 188, true).totalMs < 20000);
});

test('revealInfo reads the jump off the views before and after the step', () => {
  const model = synthetic('team');
  const i = model.steps.findIndex((s) => s.type === 'reveal');
  const info = revealInfo(model.steps[i], icaicView(model, i), icaicView(model, i + 1));
  assert.equal(info.n, model.teams.length);
  assert.equal(info.rows, info.from - info.to);
  assert.equal(info.up, info.rows > 0);
  assert.equal(info.e, revealExcitement(info));
});

test('the synthetic contests run in a few minutes', () => {
  for (const type of ['individual', 'team']) {
    const model = synthetic(type);
    const run = estimateRun(model);
    const reveals = model.steps.filter((s) => s.type === 'reveal').length;
    assert.equal(run.reveals, reveals);
    assert.ok(run.animMs < run.totalMs);
    assert.equal(run.totalMs, run.stagesMs + run.revealsMs + run.bestMs);
    assert.ok(run.bestMs > 0, `${type}: the best scores are counted`);
    assert.ok(run.revealsMs / reveals < 4500, `${type}: under 4.5 s a reveal on average, the clock's count included`);
    assert.ok(run.stagesMs < 60000, `${type}: the whole-board stages take under a minute`);
  }
});
