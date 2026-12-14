// Checks of a contest's settings and reference scores, shared by the admin page and the headless
// video render (scripts/record-video.js), so that both accept the same input and say the same
// thing about it.
import { CONTEST_TYPES, parseFreezeMs, referencesForContest } from './model.js';

const lower = (x) => String(x ?? '').trim().toLowerCase();
export const taskList = (aliases) => `${aliases.length === 1 ? 'task' : 'tasks'} ${aliases.join(', ')}`;

/**
 * What is wrong with a freeze time and a contest duration as typed (HH:MM:SS, HH:MM or minutes;
 * blank for none), or null when both can be used.
 */
export function timingError(freezeRaw, durationRaw) {
  const freeze = String(freezeRaw ?? '').trim();
  const duration = String(durationRaw ?? '').trim();
  if (freeze && !Number.isFinite(parseFreezeMs(freeze))) {
    return 'Invalid freeze time. Use HH:MM:SS, HH:MM, or minutes from start (e.g. 04:00:00 or 240).';
  }
  if (duration && !(parseFreezeMs(duration) > 0)) {
    return 'Invalid contest duration. Use HH:MM:SS, HH:MM, or minutes (e.g. 05:00:00 or 300).';
  }
  if (freeze && duration && parseFreezeMs(freeze) > parseFreezeMs(duration)) {
    return 'The freeze time is after the end of the contest.';
  }
  return null;
}

/** The reference scores of one contest type, checked against the tasks of the submissions. */
export function checkReferences(all, type, problems = []) {
  const refs = referencesForContest(all, type);
  const known = new Set(problems.map((p) => lower(p.alias)));
  const covered = new Set(refs.map((r) => lower(r.alias)));
  return {
    refs,
    known,
    missing: problems.filter((p) => !covered.has(lower(p.alias))).map((p) => p.alias),
    unused: problems.length ? refs.filter((r) => !known.has(lower(r.alias))).map((r) => r.alias) : [],
  };
}

/** What is wrong with a set of reference scores for the contest, one line each. */
export function referenceProblems(all, check, type) {
  const label = CONTEST_TYPES[type].label.toLowerCase();
  if (!all.length) return [];
  if (!check.refs.length) return [`The reference scores file has no rows for the ${label} contest: raw scores are used as points`];
  const out = [];
  if (check.missing.length) out.push(`No reference scores for ${taskList(check.missing)} of the submissions: raw scores are used as points`);
  if (check.unused.length) out.push(`Reference scores for ${taskList(check.unused)}, which ${check.unused.length === 1 ? 'has' : 'have'} no submissions`);
  return out;
}
