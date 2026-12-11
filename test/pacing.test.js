import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSubmissionsJson, parseReferenceScoresCsv } from '../public/js/import.js';
import { buildModel, icaicView } from '../public/js/model.js';
import { revealExcitement, revealInfo, revealPace, revealMs, batchPace, estimateRun, HOLD_AT } from '../public/js/pacing.js';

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
    assert.ok(e <= 0.3 && e < HOLD_AT);
  }
});

test('excitement grows with the jump and with how near the top the row lands', () => {
  const n = 40;
  const one = revealExcitement({ from: 30, to: 29, n });
  const five = revealExcitement({ from: 30, to: 25, n });
  const far = revealExcitement({ from: 39, to: 14, n });
  assert.ok(one < five && five < far);
  assert.ok(one < HOLD_AT, 'one place at the bottom goes on by itself');
  assert.equal(far, 1);
  // The same one-place jump counts for more the higher it lands.
  const bronze = revealExcitement({ from: 12, to: 11, n });
  const gold = revealExcitement({ from: 3, to: 2, n });
  const first = revealExcitement({ from: 1, to: 0, n });
  assert.ok(one < bronze && bronze < gold && gold < first);
  assert.equal(first, 1);
  assert.ok(bronze < HOLD_AT && gold >= HOLD_AT);
});

test('the pace follows the excitement', () => {
  const quick = revealPace({ e: 0.1, rows: 1 });
  const big = revealPace({ e: 1, rows: 20 });
  assert.equal(quick.hold, false);
  assert.equal(big.hold, true);
  assert.ok(quick.selectMs > 0 && big.selectMs === 0);
  for (const k of ['scoreMs', 'placesMs', 'moveMs', 'settleMs', 'gapMs']) assert.ok(quick[k] < big[k], k);
  assert.ok(revealMs(quick) < 2000);
  // Full excitement is the slot-machine climb: longer the further the row goes, 5 s at most.
  assert.equal(revealPace({ e: 1, rows: 1 }).moveMs, 1200);
  assert.equal(big.moveMs, 800 + 20 * 170);
  assert.equal(revealPace({ e: 1, rows: 60 }).moveMs, 5000);
  // Nothing moves: no wait for the row, and no place numbers when nobody drops.
  const still = revealPace({ e: 0, rows: 0 });
  assert.deepEqual([still.scoreMs, still.placesMs, still.moveMs], [0, 0, 0]);
  assert.ok(revealMs(still) < 1000);
  assert.equal(revealPace({ e: 0.6, rows: 2 }, false).placesMs, 0);
  // Autoplay waits its full pause on the most exciting reveal (less on one that only just waits)
  // and a fraction of it after a dull one.
  assert.equal(revealPace({ e: 1, rows: 3 }, true, 1000).holdMs, 1000);
  assert.equal(revealPace({ e: HOLD_AT, rows: 3 }, true, 1000).holdMs, 600);
  assert.equal(revealPace({ e: 0, rows: 0 }, false, 1000).gapMs, 150);
  assert.equal(revealPace({ e: 1, rows: 3 }, true, 1000).gapMs, 1000);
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

test('the synthetic contests run in a few minutes, most reveals in one press', () => {
  for (const type of ['individual', 'team']) {
    const model = synthetic(type);
    const run = estimateRun(model);
    const reveals = model.steps.filter((s) => s.type === 'reveal').length;
    assert.equal(run.quick + run.held, reveals);
    assert.ok(run.held > 0 && run.quick > run.held, `${type}: ${run.quick} quick, ${run.held} held`);
    assert.equal(run.totalMs, run.stagesMs + run.revealsMs);
    assert.ok(run.revealsMs / reveals < 4000, `${type}: under 4 s a reveal on average, the clock's count included`);
    assert.ok(run.stagesMs < 60000, `${type}: the whole-board stages take under a minute`);
  }
});
