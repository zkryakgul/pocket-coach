import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DbManager } from '../server/db.js';
import { getPlanForDate, undoPlanChange, patchExerciseTargets } from '../server/plan.js';
import { computeWeightDiffs, runWorkoutReview } from '../server/workoutReview.js';

const TODAY = '2026-12-01'; // Tuesday = Full Body B

async function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zek-review-'));
  const db = new DbManager(path.join(dir, 't.sqlite'));
  await db.init();
  return db;
}

function logSession(dbm, date, title, rows, notes = '') {
  const id = Number(
    dbm.db.prepare('INSERT INTO workout_sessions (date, program_type, warmup_completed, notes) VALUES (?, ?, 1, ?)').run(date, title, notes)
      .lastInsertRowid
  );
  for (const [name, set, w, r] of rows) {
    dbm.db
      .prepare('INSERT INTO exercise_logs (session_id, exercise_name, set_number, weight_kg, reps, completed) VALUES (?, ?, ?, ?, ?, 1)')
      .run(id, name, set, w, r);
  }
}

const weightOf = (dbm, date, slug) => getPlanForDate(dbm.db, date).exercises.find((e) => e.slug === slug)?.defaultWeight;

test('computeWeightDiffs uses the last completed set and ignores unchanged weights', async () => {
  const dbm = await freshDb();
  logSession(dbm, TODAY, 'Full Body B', [
    ['Lat Pulldown', 1, 10, 12],
    ['Lat Pulldown', 2, 10, 12],
    ['Kablo Pallof Press', 1, 20, 12],
    ['Kablo Pallof Press', 2, 15, 12],
    ['Dambıl Romanian Deadlift (RDL)', 1, 10, 12],
  ]);
  const { diffs } = computeWeightDiffs(dbm.db, TODAY);
  const bySlug = Object.fromEntries(diffs.map((d) => [d.slug, d]));
  assert.deepEqual(Object.keys(bySlug).sort(), ['cable-pallof-press', 'wide-grip-lat-pulldown']);
  assert.equal(bySlug['wide-grip-lat-pulldown'].planned, 30);
  assert.equal(bySlug['wide-grip-lat-pulldown'].actual, 10);
  assert.equal(bySlug['cable-pallof-press'].actual, 15);
});

test('review writes real weights into the template, posts a message, and runs once', async () => {
  const dbm = await freshDb();
  logSession(dbm, TODAY, 'Full Body B', [['Lat Pulldown', 1, 10, 12]], 'ağırdı');
  const tasks = [];
  const out = await runWorkoutReview({
    dbManager: dbm,
    date: TODAY,
    today: TODAY,
    runPlanner: async (task) => {
      tasks.push(task);
      return { summary: 'Full Body A ağırlıklarını da düşürdüm.', changeIds: [] };
    },
  });
  assert.equal(out.ran, true);
  assert.equal(tasks.length, 1);
  assert.match(tasks[0], /Lat Pulldown/);
  assert.match(tasks[0], /ağırdı/);
  // next Full Body B (a week later) starts at the weight actually used
  assert.equal(weightOf(dbm, '2026-12-08', 'wide-grip-lat-pulldown'), 10);
  const last = dbm.db.prepare('SELECT content FROM coach_messages ORDER BY id DESC LIMIT 1').get();
  assert.match(last.content, /Lat Pulldown: 30 → 10 kg/);
  const again = await runWorkoutReview({ dbManager: dbm, date: TODAY, today: TODAY, runPlanner: async () => assert.fail('no rerun') });
  assert.equal(again.ran, false);
});

test('review never replays old sessions', async () => {
  const dbm = await freshDb();
  logSession(dbm, '2026-11-24', 'Full Body B', [['Lat Pulldown', 1, 40, 12]]);
  const out = await runWorkoutReview({ dbManager: dbm, date: '2026-11-24', today: TODAY, runPlanner: null });
  assert.equal(out.ran, false);
  assert.equal(weightOf(dbm, '2026-12-08', 'wide-grip-lat-pulldown'), 30);
});

test('patchExerciseTargets updates future day plans and undo restores templates', async () => {
  const dbm = await freshDb();
  const r = patchExerciseTargets(dbm.db, {
    actor: 'coach',
    summary: 'test',
    today: TODAY,
    patches: [{ slug: 'wide-grip-lat-pulldown', weight_kg: 12.5, note: 'Sonraki Hedef: 15 kg' }],
  });
  assert.ok(r.changeId);
  const ex = getPlanForDate(dbm.db, '2026-12-08').exercises.find((e) => e.slug === 'wide-grip-lat-pulldown');
  assert.equal(ex.defaultWeight, 12.5);
  assert.equal(ex.nextGoal, 'Sonraki Hedef: 15 kg');
  undoPlanChange(dbm.db, r.changeId, { today: TODAY });
  assert.equal(weightOf(dbm, '2026-12-08', 'wide-grip-lat-pulldown'), 30);
});

test('the review message follows the app language', async () => {
  const { setLanguage } = await import('../server/language.js');
  for (const [lang, head, name] of [['tr', '🏋️ **Antrenman sonrası ayar**', 'Tek Kol Dambıl Row'], ['en', '🏋️ **Post-workout adjustment**', 'Single-Arm Dumbbell Row']]) {
    const dbm = await freshDb();
    setLanguage(dbm.db, lang);
    logSession(dbm, TODAY, 'Full Body B', [['Tek Kol Dambıl Row', 1, 5, 12]]);
    await runWorkoutReview({ dbManager: dbm, date: TODAY, today: TODAY });
    const last = dbm.db.prepare('SELECT content FROM coach_messages ORDER BY id DESC LIMIT 1').get();
    assert.ok(last.content.startsWith(head), last.content);
    assert.match(last.content, new RegExp(`${name}: 10 → 5 kg`));
  }
});

test('the export uses the app language', async () => {
  const { setLanguage } = await import('../server/language.js');
  const { formatSingleDayBlock } = await import('../server/exportFormatter.js');
  const dbm = await freshDb();
  assert.match(formatSingleDayBlock(dbm, TODAY, true), /# BESLENME/);
  setLanguage(dbm.db, 'en');
  const en = formatSingleDayBlock(dbm, TODAY, true, 'en');
  assert.match(en, /# NUTRITION/);
  assert.match(en, /# WORKOUT/);
  assert.doesNotMatch(en, /Tarih|Kilo|Öğünler/);
});
