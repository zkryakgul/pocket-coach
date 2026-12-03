import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { PROGRAMS, WEEKLY_SCHEDULE } from '../shared/programData.js';
import {
  ensurePlanSchema,
  seedPlanIfEmpty,
  getPlanForDate,
  getWeek,
  getCatalog,
  applyPlanChange,
  undoPlanChange,
  getPendingChange,
  markChangeSeen,
  setTrainingContext,
  getContextForDate,
  PlanError,
  syncCatalogMedia,
} from '../server/plan.js';
import { HOME_EXERCISES } from '../shared/exerciseCatalog.js';

const TODAY = '2026-12-06'; // Sunday

function freshDb() {
  const db = new DatabaseSync(':memory:');
  ensurePlanSchema(db);
  seedPlanIfEmpty(db);
  return db;
}
const slugs = (db, date) => getPlanForDate(db, date).exercises.map((e) => e.slug);

test('fresh plan equals the old static program for every weekday', () => {
  const db = freshDb();
  for (let i = 0; i < 7; i++) {
    const date = `2026-12-${String(6 + i).padStart(2, '0')}`;
    const plan = getPlanForDate(db, date);
    const prog = PROGRAMS[WEEKLY_SCHEDULE[i].programType];
    assert.equal(plan.title, WEEKLY_SCHEDULE[i].programType, date);
    assert.equal(plan.hasWarmup, Boolean(prog.hasWarmup));
    assert.equal(plan.restSecondsDefault, prog.restSecondsDefault);
    assert.deepEqual(plan.exercises, prog.exercises, date);
  }
});

test('seed is idempotent and the catalog includes home exercises', () => {
  const db = freshDb();
  seedPlanIfEmpty(db);
  const cat = getCatalog(db);
  assert.equal(cat.length, 30); // 17 program + glute-bridge + 12 home
  assert.ok(cat.find((c) => c.slug === 'push-up'));
});

test('getWeek returns 7 days starting at fromDate', () => {
  const week = getWeek(freshDb(), TODAY);
  assert.equal(week.length, 7);
  assert.equal(week[0].date, TODAY);
  assert.equal(week[0].title, 'Full Body A');
  assert.equal(week[6].date, '2026-12-12');
});

test('applyPlanChange refuses past dates and unknown exercises', () => {
  const db = freshDb();
  assert.throws(
    () => applyPlanChange(db, { actor: 'coach', summary: 'x', today: TODAY, dayPlans: [{ date: '2026-12-05', templateId: 'full-body-b' }] }),
    PlanError
  );
  assert.throws(
    () =>
      applyPlanChange(db, {
        actor: 'coach',
        summary: 'x',
        today: TODAY,
        dayPlans: [{ date: TODAY, title: 'T', kind: 'strength', items: [{ slug: 'no-such-move', sets: 3 }] }],
      }),
    PlanError
  );
});

test('a custom day plan lets the same exercise use different sets/reps', () => {
  const db = freshDb();
  applyPlanChange(db, {
    actor: 'coach',
    summary: 'Pazartesi hafif bacak',
    today: TODAY,
    dayPlans: [
      {
        date: '2026-12-07',
        title: 'Hafif Bacak',
        kind: 'strength',
        items: [{ slug: 'dumbbell-step-up', sets: 4, targetText: '4 set × 8 tekrar', defaultReps: 8 }],
      },
    ],
  });
  const ex = getPlanForDate(db, '2026-12-07').exercises[0];
  assert.equal(ex.sets, 4);
  assert.equal(ex.defaultReps, 8);
  assert.equal(ex.name, 'Dambıl Step-Up');
  // the template day still has the original prescription
  assert.equal(getPlanForDate(db, TODAY).exercises.find((e) => e.slug === 'dumbbell-step-up').sets, 3);
});

test('undo restores the template plan and is recorded', () => {
  const db = freshDb();
  const { changeId } = applyPlanChange(db, {
    actor: 'coach',
    summary: 'Yarın B',
    today: TODAY,
    dayPlans: [{ date: '2026-12-07', templateId: 'full-body-b' }],
  });
  assert.equal(getPlanForDate(db, '2026-12-07').title, 'Full Body B');
  assert.equal(getPendingChange(db).id, changeId);
  undoPlanChange(db, changeId, { today: TODAY });
  assert.equal(getPlanForDate(db, '2026-12-07').title, 'Kardiyo + Mobilite');
  assert.equal(getPendingChange(db), null);
});

test('undo after a second change restores the first change\'s before snapshot', () => {
  const db = freshDb();
  const first = applyPlanChange(db, { actor: 'coach', summary: '1', today: TODAY, dayPlans: [{ date: '2026-12-07', templateId: 'full-body-b' }] });
  applyPlanChange(db, { actor: 'coach', summary: '2', today: TODAY, dayPlans: [{ date: '2026-12-07', templateId: 'full-rest' }] });
  undoPlanChange(db, first.changeId, { today: TODAY });
  assert.equal(getPlanForDate(db, '2026-12-07').title, 'Kardiyo + Mobilite');
});

test('same op_id twice records one change', () => {
  const db = freshDb();
  const args = { actor: 'user', summary: 's', today: TODAY, opId: 'op-1', dayPlans: [{ date: '2026-12-07', templateId: 'full-body-b' }] };
  const a = applyPlanChange(db, args);
  const b = applyPlanChange(db, args);
  assert.equal(a.changeId, b.changeId);
  assert.equal(b.duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM plan_changes').get().n, 1);
});

test('dumbbell-only context swaps gym machines for dumbbell or bodyweight moves', () => {
  const db = freshDb();
  const res = setTrainingContext(db, { start_date: TODAY, end_date: '2026-12-12', location: 'home', equipment: ['dumbbell'], today: TODAY });
  assert.ok(res.rebuiltDays.includes(TODAY));
  const a = slugs(db, TODAY); // Full Body A
  assert.ok(!a.includes('smith-machine-hip-thrust'));
  assert.ok(!a.includes('cable-rope-face-pull'));
  assert.ok(a.includes('dumbbell-hip-thrust-floor') || a.includes('glute-bridge') || a.includes('single-leg-glute-bridge'));
  const b = slugs(db, '2026-12-08'); // Full Body B
  assert.ok(!b.includes('wide-grip-lat-pulldown'));
  const cat = new Map(getCatalog(db).map((c) => [c.slug, c]));
  for (const d of ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-11']) {
    for (const s of slugs(db, d)) {
      assert.ok(cat.get(s).equipment.every((e) => ['dumbbell', 'bodyweight'].includes(e)), `${d} ${s}`);
    }
  }
  assert.equal(getContextForDate(db, '2026-12-08').location, 'home');
  assert.equal(getContextForDate(db, '2026-12-13').location, 'gym');
});

test('bodyweight-only travel drops exercises with no match and back-to-gym restores', () => {
  const db = freshDb();
  setTrainingContext(db, { start_date: TODAY, end_date: null, location: 'travel', equipment: [], today: TODAY });
  const cat = new Map(getCatalog(db).map((c) => [c.slug, c]));
  for (const s of slugs(db, TODAY)) assert.deepEqual(cat.get(s).equipment, ['bodyweight'], s);
  setTrainingContext(db, { start_date: TODAY, end_date: null, location: 'gym', equipment: [], today: TODAY });
  assert.deepEqual(getPlanForDate(db, TODAY).exercises, PROGRAMS['Full Body A'].exercises);
});

test('context change does not touch past dates', () => {
  const db = freshDb();
  const res = setTrainingContext(db, { start_date: '2026-12-01', end_date: '2026-12-08', location: 'home', equipment: [], today: TODAY });
  assert.ok(res.rebuiltDays.every((d) => d >= TODAY));
  assert.deepEqual(getPlanForDate(db, '2026-12-03').exercises, PROGRAMS['Full Body A'].exercises);
});

test('seen hides the pending change', () => {
  const db = freshDb();
  const { changeId } = applyPlanChange(db, { actor: 'coach', summary: 's', today: TODAY, dayPlans: [{ date: TODAY, templateId: 'full-body-b' }] });
  markChangeSeen(db, changeId);
  assert.equal(getPendingChange(db), null);
});

test('catalog animations follow the code: fixed GIF paths reach existing databases, custom ones stay', () => {
  const db = freshDb();
  const data = (slug) => JSON.parse(db.prepare('SELECT data FROM exercise_catalog WHERE slug = ?').get(slug).data);
  const put = (slug, d) => db.prepare('UPDATE exercise_catalog SET data = ? WHERE slug = ?').run(JSON.stringify(d), slug);

  // an older database: the old GIF version, a home move seeded without any GIF, a custom one
  put('wide-grip-lat-pulldown', { ...data('wide-grip-lat-pulldown'), defaultGif: '/gifs/wide-grip-lat-pulldown.gif?v=2' });
  const pushUp = data('push-up');
  delete pushUp.defaultGif;
  put('push-up', pushUp);
  put('dead-bug', { ...data('dead-bug'), defaultGif: 'https://example.com/my-dead-bug.gif' });

  syncCatalogMedia(db);

  const pulldown = PROGRAMS['Full Body B'].exercises.find((e) => e.slug === 'wide-grip-lat-pulldown');
  assert.equal(data('wide-grip-lat-pulldown').defaultGif, pulldown.defaultGif);
  assert.notEqual(pulldown.defaultGif, '/gifs/wide-grip-lat-pulldown.gif?v=2');
  assert.equal(data('push-up').defaultGif, HOME_EXERCISES.find((e) => e.slug === 'push-up').defaultGif);
  assert.match(data('push-up').defaultGif, /^\/gifs\/push-up\.gif/);
  assert.equal(data('dead-bug').defaultGif, 'https://example.com/my-dead-bug.gif');
  // the plan sees the new path through the catalog
  const day = getPlanForDate(db, '2026-12-03');
  assert.ok(day.exercises.every((e) => e.slug !== 'push-up' || e.defaultGif));
});
