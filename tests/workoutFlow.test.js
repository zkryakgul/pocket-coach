import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isWorkoutComplete,
  warmupPlan,
  findResumePoint,
  nextPointAfter,
  sessionSummary,
  estimateMinutes,
  weightStep,
  formatKg,
  formatClock,
  openSetIndex,
  restAfterSet,
  sessionElapsedSec,
  warmupAfterStep,
  videoUrlFor,
} from '../src/workout/flow.js';

const ex = (name, mode = 'weight_reps', extra = {}) => ({ name, mode, sets: 3, ...extra });
const rows = (...done) => done.map((d) => ({ completed: d, weight_kg: 20, reps: 10 }));

test('resume point is the first open set, null when everything is done', () => {
  const exercises = [ex('A'), ex('B')];
  assert.deepEqual(findResumePoint(exercises, { A: rows(true, true), B: rows(true, false) }), { exIndex: 1, setIndex: 1 });
  assert.equal(findResumePoint(exercises, { A: rows(true), B: rows(true) }), null);
});

test('next point stays on the exercise until its sets are done, then moves on and wraps to skipped ones', () => {
  const exercises = [ex('A'), ex('B'), ex('C')];
  assert.deepEqual(nextPointAfter(exercises, { A: rows(true, false), B: rows(false), C: rows(false) }, 0), { exIndex: 0, setIndex: 1, newExercise: false });
  assert.deepEqual(nextPointAfter(exercises, { A: rows(true, true), B: rows(false), C: rows(false) }, 0), { exIndex: 1, setIndex: 0, newExercise: true });
  // finishing C while A was skipped goes back to A
  assert.deepEqual(nextPointAfter(exercises, { A: rows(false), B: rows(true), C: rows(true) }, 2), { exIndex: 0, setIndex: 0, newExercise: true });
  assert.equal(nextPointAfter(exercises, { A: rows(true), B: rows(true), C: rows(true) }, 2), null);
});

test('summary counts done sets and weight volume only', () => {
  const exercises = [ex('A'), ex('Plank', 'duration_sec')];
  const s = sessionSummary(exercises, { A: rows(true, true, false), Plank: [{ completed: true, duration_sec: 30 }] });
  assert.deepEqual(s, { setsDone: 3, setsTotal: 4, volumeKg: 400, exercisesDone: 1, exercisesTotal: 2 });
});

test('estimate, steps and formatting', () => {
  assert.equal(estimateMinutes({ restSecondsDefault: 60, exercises: [ex('A')] }), Math.round((3 * 40 + 2 * 60 + 60) / 60));
  assert.equal(weightStep({}, 12), 1);
  assert.equal(weightStep({}, 40), 2.5);
  assert.equal(weightStep({ weightStep: 5 }, 40), 5);
  assert.equal(formatKg(22.5), '22.5');
  assert.equal(formatKg(20), '20');
  assert.equal(formatClock(75), '1:15');
  assert.equal(openSetIndex(rows(true, true)), 1);
  assert.equal(openSetIndex(rows(true, false)), 1);
});

test('isWorkoutComplete counts completed logs against planned sets', () => {
  const plan = { exercises: [{ name: 'A', sets: 2 }, { name: 'B', sets: 1 }] };
  const log = (n, c = 1) => ({ exercise_name: n, completed: c });
  assert.equal(isWorkoutComplete({ plan, exerciseLogs: [log('A'), log('A')] }), false);
  assert.equal(isWorkoutComplete({ plan, exerciseLogs: [log('A'), log('A'), log('B', 0)] }), false);
  assert.equal(isWorkoutComplete({ plan, exerciseLogs: [log('A'), log('A'), log('B')] }), true);
  assert.equal(isWorkoutComplete({ plan: { exercises: [] }, exerciseLogs: [] }), false);
});

test('warmupPlan parses timed unilateral and rep-based warm-ups', () => {
  const t = warmupPlan({ prescription: '2 set × 30 sn (her bacak)', executionType: 'unilateral' });
  assert.equal(t.sec, 30);
  assert.equal(t.reps, null);
  assert.deepEqual(t.steps, [
    { set: 1, side: 'Sol' },
    { set: 1, side: 'Sağ' },
    { set: 2, side: 'Sol' },
    { set: 2, side: 'Sağ' },
  ]);
  const r = warmupPlan({ prescription: '2 set × 12 tekrar', executionType: 'bilateral' });
  assert.equal(r.reps, 12);
  assert.equal(r.sec, null);
  assert.equal(r.steps.length, 2);
});

test('warmupPlan reads English prescriptions the same as Turkish ones', () => {
  const w = { executionType: 'unilateral' };
  assert.deepEqual(warmupPlan({ ...w, prescription: '2 sets × 30 sec (each leg)' }), warmupPlan({ ...w, prescription: '2 set × 30 sn (her bacak)' }));
  assert.deepEqual(warmupPlan({ prescription: '2 sets × 10 reps' }), warmupPlan({ prescription: '2 set × 10 tekrar' }));
});

test('no rest after the last open set of the session', () => {
  const exercises = [ex('A'), ex('B')];
  assert.equal(restAfterSet(exercises, { A: rows(true, true), B: rows(true, false) }), true);
  assert.equal(restAfterSet(exercises, { A: rows(true, true), B: rows(true, true) }), false);
  assert.equal(restAfterSet([], {}), false);
});

test('session clock stops at the finish time', () => {
  assert.equal(sessionElapsedSec(1_000, null, 61_000), 60);
  // finished at 31s: later ticks do not move it
  assert.equal(sessionElapsedSec(1_000, 31_000, 500_000), 30);
  assert.equal(sessionElapsedSec(10_000, null, 5_000), 0);
});

test('warm-up: switch side inside a set, rest between sets, next move after the last step', () => {
  const uni = warmupPlan({ prescription: '2 set × 30 sn (her bacak)', executionType: 'unilateral' });
  assert.equal(warmupAfterStep(uni, 0), 'switch'); // 1·Sol -> 1·Sağ
  assert.equal(warmupAfterStep(uni, 1), 'rest'); // 1·Sağ -> 2·Sol
  assert.equal(warmupAfterStep(uni, 2), 'switch');
  assert.equal(warmupAfterStep(uni, 3), 'nextMove');
  const reps = warmupPlan({ prescription: '2 set × 10 tekrar', executionType: 'bilateral' });
  assert.equal(warmupAfterStep(reps, 0), 'rest');
  assert.equal(warmupAfterStep(reps, 1), 'nextMove');
});

test('video link: curated tutorial first, YouTube search for anything else', () => {
  assert.equal(videoUrlFor({ slug: 'wall-slide' }), 'https://www.youtube.com/watch?v=9ZBOvVO9JFs');
  const url = videoUrlFor({ slug: 'coach-added-move', englishName: 'Goblet Squat', name: 'Kadeh Squat' });
  assert.equal(url, 'https://www.youtube.com/results?search_query=Goblet%20Squat%20exercise%20form');
  assert.match(videoUrlFor({ slug: 'x', name: 'Kadeh Squat' }), /search_query=Kadeh%20Squat/);
  // home moves carry their own link
  assert.equal(videoUrlFor({ slug: 'push-up', name: 'Şınav', youtube: 'https://www.youtube.com/results?search_query=push%20up%20proper%20form' }), 'https://www.youtube.com/results?search_query=push%20up%20proper%20form');
  assert.equal(videoUrlFor(null), null);
});
