// Pure helpers for the guided workout ("Antrenman modu"). No React, no DOM: unit-tested in tests/workoutFlow.test.js.

import { YOUTUBE_TUTORIALS } from '../../shared/programData.js';

/** First exercise/set that is not done yet, or null when the whole session is done. */
export function findResumePoint(exercises, setsMap) {
  for (let exIndex = 0; exIndex < exercises.length; exIndex++) {
    const rows = setsMap[exercises[exIndex].name] || [];
    const setIndex = rows.findIndex((r) => !r.completed);
    if (setIndex !== -1) return { exIndex, setIndex };
  }
  return null;
}

/** Rest only makes sense when another set is still to come; the last set of the session ends it. */
export function restAfterSet(exercises, setsMap) {
  return findResumePoint(exercises, setsMap) !== null;
}

/** Whole seconds since the session started; frozen at endMs once the workout is finished. */
export function sessionElapsedSec(startMs, endMs, nowMs) {
  return Math.max(0, Math.floor(((endMs ?? nowMs) - startMs) / 1000));
}

/** First open set inside one exercise (or the last set when all are done). */
export function openSetIndex(rows) {
  const i = rows.findIndex((r) => !r.completed);
  return i === -1 ? Math.max(0, rows.length - 1) : i;
}

/** Next open point after a set is completed, preferring the same exercise. */
export function nextPointAfter(exercises, setsMap, exIndex) {
  const rows = setsMap[exercises[exIndex]?.name] || [];
  const same = rows.findIndex((r) => !r.completed);
  if (same !== -1) return { exIndex, setIndex: same, newExercise: false };
  for (let i = 1; i <= exercises.length; i++) {
    const j = (exIndex + i) % exercises.length;
    const r = setsMap[exercises[j].name] || [];
    const k = r.findIndex((x) => !x.completed);
    if (k !== -1) return { exIndex: j, setIndex: k, newExercise: true };
  }
  return null;
}

export function sessionSummary(exercises, setsMap) {
  let setsDone = 0;
  let setsTotal = 0;
  let volumeKg = 0;
  let exercisesDone = 0;
  for (const ex of exercises) {
    const rows = setsMap[ex.name] || [];
    setsTotal += rows.length;
    const done = rows.filter((r) => r.completed);
    setsDone += done.length;
    if (rows.length && done.length === rows.length) exercisesDone += 1;
    if (ex.mode === 'weight_reps') {
      for (const r of done) volumeKg += (Number(r.weight_kg) || 0) * (Number(r.reps) || 0);
    }
  }
  return { setsDone, setsTotal, volumeKg: Math.round(volumeKg), exercisesDone, exercisesTotal: exercises.length };
}

/** Rough session length in minutes: ~40 s per rep set or the hold time, plus rest between sets. */
export function estimateMinutes(plan) {
  const exercises = plan?.exercises || [];
  let sec = plan?.hasWarmup ? 8 * 60 : 0;
  for (const ex of exercises) {
    const sets = Number(ex.sets) || 0;
    const work = ex.mode === 'duration_sec' ? Number(ex.defaultDurationSec) || 30 : 40;
    const sides = ex.executionType === 'unilateral' ? 2 : 1;
    const rest = Number(ex.restSec || plan?.restSecondsDefault || 75);
    sec += sets * work * sides + Math.max(0, sets - 1) * rest + 60; // +1 min to set up each exercise
  }
  return Math.round(sec / 60);
}

/** Weight stepper increment: fine steps for light dumbbells, plate steps above. */
export function weightStep(ex, currentKg) {
  if (ex?.weightStep) return ex.weightStep;
  return (Number(currentKg) || 0) < 20 ? 1 : 2.5;
}

export function formatKg(n) {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : v.toFixed(1).replace(/\.0$/, '');
}

export function formatClock(totalSec) {
  const s = Math.max(0, Math.round(totalSec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

/** True when every planned set of the day has a completed log (server bundle shape). */
export function isWorkoutComplete(bundle) {
  const exercises = bundle?.plan?.exercises || [];
  const total = exercises.reduce((n, e) => n + (Number(e.sets) || 0), 0);
  if (!total) return false;
  const names = new Set(exercises.map((e) => e.name));
  const done = (bundle.exerciseLogs || []).filter((l) => Boolean(l.completed) && names.has(l.exercise_name)).length;
  return done >= total;
}

/**
 * Turn a warm-up prescription ("2 set × 30 sn (her bacak)", "2 set × 10 tekrar")
 * into guided steps. Unilateral moves get a left and a right step per set.
 */
export function warmupPlan(w) {
  const m = /(\d+)\s*sets?\s*[×x]\s*(\d+)\s*(sn|saniye|tekrar|sec|s|reps?)\b/i.exec(w?.prescription || '');
  const sets = m ? Number(m[1]) : 1;
  const amount = m ? Number(m[2]) : 0;
  const timed = m ? /^s/i.test(m[3]) : false;
  const sides = w?.executionType === 'unilateral' ? ['Sol', 'Sağ'] : [null];
  const steps = [];
  for (let s = 1; s <= sets; s++) for (const side of sides) steps.push({ set: s, side });
  return { sets, sec: timed ? amount : null, reps: timed ? null : amount || null, steps };
}

/**
 * What follows a finished warm-up step: 'switch' to the other side of the same set,
 * 'rest' before the next set, or 'nextMove' after the last step.
 */
export function warmupAfterStep(plan, idx) {
  const cur = plan.steps[idx];
  const next = plan.steps[idx + 1];
  if (!next) return 'nextMove';
  return next.set === cur.set ? 'switch' : 'rest';
}

/** Tutorial video for an exercise: the curated one, the move's own link, else a YouTube search by name. */
export function videoUrlFor(item) {
  if (!item) return null;
  if (YOUTUBE_TUTORIALS[item.slug]) return YOUTUBE_TUTORIALS[item.slug];
  if (item.youtube) return item.youtube;
  const name = item.englishName || item.name;
  if (!name) return null;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(`${name} exercise form`)}`;
}
