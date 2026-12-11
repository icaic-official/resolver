// How long the resolver's steps take (shared by the presentation screen, the admin page's
// estimate and the tests). A reveal is paced by how exciting it is: one that changes little is
// over quickly, one that jumps far or lands near the top takes its time.
import { icaicView, MEDALS } from './model.js';
import { jumpTension } from './music.js';

const lerp = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t));

/** Rows of the board on one screen (the twelve medals fit). */
export const ROWS_ON_SCREEN = 12;
const MEDAL_PLACES = Math.max(...MEDALS.map((m) => m.to));

/**
 * How exciting a reveal is, 0–1, for a participant going from row `from` to row `to` (0 is the top)
 * on a board of `n` rows with its score changing by `delta` points: the greatest of
 *  - the jump: rows climbed, as the music counts them (logarithmic, full over 60% of the board);
 *  - the top: landing on a medal place after overtaking someone, from 0.35 on the last of them to
 *    1 on the first;
 *  - the score: half the size of its pop (a full task, 100 points, is 0.5).
 * A reveal that overtakes nobody is never above 0.3.
 */
export function revealExcitement({ from, to, n, delta = 0 }) {
  const rows = Math.abs(from - to);
  const score = 0.5 * Math.min(1, Math.sqrt(Math.abs(delta) / 100));
  if (!rows) return Math.min(0.3, score);
  const top = to < MEDAL_PLACES ? 0.35 + 0.65 * (1 - to / Math.max(1, MEDAL_PLACES - 1)) : 0;
  return Math.max(jumpTension(rows, n), top, score);
}

/** What a reveal step does to the board, from the views before and after it. */
export function revealInfo(step, prev, cur) {
  const from = prev.rows.findIndex((r) => r.team.id === step.teamId);
  const to = cur.rows.findIndex((r) => r.team.id === step.teamId);
  const delta = (step.after?.score ?? 0) - (step.before?.score ?? 0);
  const n = cur.rows.length;
  return { from, to, rows: Math.abs(to - from), up: to < from, n, delta, e: revealExcitement({ from, to, n, delta }) };
}

/**
 * Scale of every reveal's timings, set so that the longest run planned, 103 reveals, finishes
 * comfortably in seven minutes: about a minute of reveals and a little over another of going to
 * the participants, which leaves the two presses of a reveal well over two seconds between them.
 * 1 is the unhurried pace.
 */
export const PACE = 0.4;

/**
 * Timings of a reveal, in ms, from its excitement `e`, the rows it climbs and whether anyone's
 * place number gets worse (`dropped`):
 *  suspenseMs – the cell goes on pulsing after the second press, before the score pops out
 *  scoreMs  – the new score on its own, before anything moves
 *  placesMs – the overtaken rows' new place numbers, before they slide down
 *  moveMs   – the row's climb, longer the further it goes
 *  settleMs – after the row has landed (or after the score, when nothing moves)
 *  gapMs    – autoplay's pause before the next step
 * The reveal starts on the second press (autoplay waits `autoplayMs` on the participant first).
 * They grow with the square of the excitement, so that only the reveals that matter take long;
 * at full excitement they are the slowest, and `autoplayMs` is autoplay's pause at that pace.
 * All of them are then scaled by PACE.
 */
export function revealPace({ e, rows }, dropped = rows > 0, autoplayMs = 1200) {
  const t = e * e;
  const ms = (x) => Math.round(x * PACE);
  const moveMs = rows
    ? Math.min(4000, Math.max(lerp(350, 1000, t), lerp(350, 650, t) + rows * lerp(40, 135, t)))
    : 0;
  return {
    e,
    suspenseMs: ms(lerp(0, 2200, t * e)), // the cube: long only for the biggest
    scoreMs: rows ? ms(lerp(140, 550, t)) : 0,
    placesMs: rows && dropped ? ms(lerp(120, 650, t)) : 0,
    moveMs: ms(moveMs),
    settleMs: ms(rows ? lerp(80, 150, t) : lerp(240, 350, e / 0.3)),
    gapMs: ms(autoplayMs * lerp(0.15, 1, t)),
  };
}

/** A reveal from the second press to the row at rest. */
export function revealMs(pace) {
  return pace.suspenseMs + pace.scoreMs + pace.placesMs + pace.moveMs + pace.settleMs;
}

/** How long the clock takes to count down to the next submission's time, before the board goes to it. */
export const CLOCK_STEP_MS = 300;

/** How long the rows of a whole-board stage hang lifted before they move. */
export const LIFT_MS = 250;

/**
 * Timings of a whole-board stage (a validation task, or the promotion), in ms, for `n` rows of
 * which `maxScroll` are off screen, and whether any row changes place (`moved`):
 *  pauseMs – between the moves
 *  flyMs   – down over the standings as they are
 *  popMs   – average time between two rows showing their new scores on the way back up
 *  sortMs  – the rows sorting while the board scrolls down
 *  glanceMs – back up over the new rankings
 * When no row changes place there is nothing to sort or to look over, and the stage ends at the
 * top once the scores are shown.
 */
export function batchPace(n, maxScroll, moved = true) {
  const pauseMs = 300;
  const flyMs = maxScroll > 0 ? Math.round(Math.min(700, Math.max(300, maxScroll * 22))) : 0;
  const popMs = Math.min(160, Math.max(45, 2400 / Math.max(1, n)));
  const sortMs = moved ? Math.round(Math.min(2000, Math.max(800, maxScroll * 45))) : 0;
  const glanceMs = moved && maxScroll > 0 ? Math.round(Math.min(5000, Math.max(1500, maxScroll * 130))) : 0;
  const totalMs = pauseMs + (flyMs ? flyMs + pauseMs : 0) + popMs * n + pauseMs
    + (moved ? LIFT_MS + sortMs + pauseMs : 0) + glanceMs;
  return { pauseMs, flyMs, popMs, sortMs, glanceMs, totalMs: Math.round(totalMs) };
}

/**
 * How long the resolver takes on autoplay from the alphabetical order to the last reveal, before
 * the best scores and the medals (which wait for Space): { stagesMs, revealsMs, totalMs, reveals,
 * animMs }, animMs being the animations alone, without autoplay's pauses (what a run by hand takes
 * on top of the presses).
 */
export function estimateRun(model, { visible = ROWS_ON_SCREEN, autoplayMs = 1200 } = {}) {
  const n = model.teams.length;
  const maxScroll = Math.max(0, n - visible);
  let stagesMs = 0, revealsMs = 0, reveals = 0, animMs = 0;
  let prev = icaicView(model, 0);
  let clockMs = model.freezeMs;
  model.steps.forEach((step, i) => {
    const cur = icaicView(model, i + 1);
    if (step.type === 'val' || step.type === 'promote') {
      const moved = cur.rows.some((r, k) => prev.rows[k].team.id !== r.team.id);
      const ms = batchPace(n, maxScroll, moved).totalMs;
      stagesMs += ms + autoplayMs;
      animMs += ms;
    } else if (step.type === 'reveal') {
      const pace = revealPace(revealInfo(step, prev, cur), undefined, autoplayMs);
      revealsMs += autoplayMs + revealMs(pace) + pace.gapMs;
      animMs += revealMs(pace);
      // The clock counts down to the submission's time first, when it shows and the time moves on.
      const ms = Math.max(model.freezeMs, step.timeMs);
      if (Number.isFinite(model.durationMs) && ms !== clockMs) {
        revealsMs += CLOCK_STEP_MS;
        animMs += CLOCK_STEP_MS;
      }
      clockMs = ms;
      reveals++;
    }
    prev = cur;
  });
  return { stagesMs, revealsMs, totalMs: stagesMs + revealsMs, reveals, animMs };
}
