// How long the resolver's steps take (shared by the presentation screen, the admin page's
// estimate and the tests). Every reveal pops its score in the same time and its row climbs at the
// same speed, so a long jump takes longer than a short one.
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
 * Timings of a reveal, in ms. Every reveal takes the same time to pop its score, and its row
 * climbs at the same steady speed, so that only the climb's length tells a long jump from a
 * short one:
 *  suspenseMs – the cell goes on pulsing after the second press, before the score pops out
 *  scoreMs  – the new score on its own, before anything moves
 *  placesMs – the overtaken rows' new place numbers, before they slide down
 *  settleMs – after the row has landed (or after the score, when nothing moves)
 * They are set so that the longest run planned, 103 reveals, finishes comfortably in seven
 * minutes: under a minute of pops and climbs and a little over another of going to the
 * participants, which leaves the two presses of a reveal over a second each.
 */
export const REVEAL_MS = { suspenseMs: 180, scoreMs: 220, placesMs: 110, settleMs: 70, stillMs: 130 };
/** Time a climbing row takes to pass one row, whatever the jump. */
export const ROW_MS = 32;
/** The shortest climb, so that a jump of a place or two is still seen to move. */
export const MIN_MOVE_MS = 160;

/**
 * Timings of a reveal, in ms, from the rows it climbs and whether anyone's place number gets
 * worse (`dropped`): REVEAL_MS's, with
 *  moveMs – the row's climb, ROW_MS a row
 *  gapMs  – autoplay's pause before the next step, which grows with the square of the
 *           excitement `e`: 6% of `autoplayMs` after a dull reveal, 40% after the biggest
 * The reveal starts on the second press (autoplay waits `autoplayMs` on the participant first).
 */
export function revealPace({ e, rows }, dropped = rows > 0, autoplayMs = 1200) {
  return {
    e,
    suspenseMs: REVEAL_MS.suspenseMs,
    scoreMs: rows ? REVEAL_MS.scoreMs : 0,
    placesMs: rows && dropped ? REVEAL_MS.placesMs : 0,
    moveMs: rows ? Math.max(MIN_MOVE_MS, rows * ROW_MS) : 0,
    settleMs: rows ? REVEAL_MS.settleMs : REVEAL_MS.stillMs,
    gapMs: Math.round(autoplayMs * lerp(0.15, 1, e * e) * 0.4),
  };
}

/** A reveal from the second press to the row at rest. */
export function revealMs(pace) {
  return pace.suspenseMs + pace.scoreMs + pace.placesMs + pace.moveMs + pace.settleMs;
}

/** How long the board takes to scroll to the next submission's participant, on the first press of a reveal. */
export const FOCUS_SCROLL_MS = 400;

/** How long the clock takes to count down to the next submission's time, before the board goes to it. */
export const CLOCK_STEP_MS = 300;

/** How long a best score's light takes to run down its column to the best scorer, `row` rows from the top. */
export const bestScanMs = (row) => Math.min(5000, Math.max(1500, row * 130));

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
 * How long the resolver takes on autoplay from the alphabetical order to the medals:
 * { stagesMs, revealsMs, bestMs, totalMs, reveals, animMs }, animMs being the animations alone, without autoplay's pauses (what a run by hand takes
 * on top of the presses).
 */
export function estimateRun(model, { visible = ROWS_ON_SCREEN, autoplayMs = 1200 } = {}) {
  const n = model.teams.length;
  const maxScroll = Math.max(0, n - visible);
  let stagesMs = 0, revealsMs = 0, bestMs = 0, reveals = 0, animMs = 0;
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
      // The board scrolls to the participant first, when it is taller than the screen.
      if (maxScroll > 0) {
        revealsMs += FOCUS_SCROLL_MS;
        animMs += FOCUS_SCROLL_MS;
      }
      reveals++;
    } else if (step.type === 'best') {
      // A pause on the highlighted column, the scan down it to the best scorer, and a pause after.
      const scan = bestScanMs(Math.min(...step.teamIds.map((id) => cur.rows.findIndex((r) => r.team.id === id))));
      bestMs += 2 * autoplayMs + scan;
      animMs += scan;
    }
    prev = cur;
  });
  return { stagesMs, revealsMs, bestMs, totalMs: stagesMs + revealsMs + bestMs, reveals, animMs };
}
