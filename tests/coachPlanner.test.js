import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DbManager } from '../server/db.js';
import { setLanguage } from '../server/language.js';
import {
  setCoachTestHooks,
  runPlannerTurn,
  runWeeklyCheckin,
  runCoachTurnStream,
  MAX_PLANNER_CALLS_PER_DAY,
} from '../server/coachAgent.js';
import { getPendingChange } from '../server/plan.js';

const TODAY = '2026-12-07'; // Monday

async function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zek-planner-'));
  const db = new DbManager(path.join(dir, 't.sqlite'));
  await db.init();
  setLanguage(db.db, 'tr'); // these tests pin the owner's Turkish behaviour
  return db;
}

// Mock Vertex: planner (generateContent) answers with scripted turns.
function mockVertex(script) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const next = script.shift() || { parts: [{ text: 'bitti' }] };
    if (url.includes(':streamGenerateContent')) {
      const sse = `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: next.parts } }] })}\n\n`;
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: next.parts } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  setCoachTestHooks({ fetch: fetchImpl, token: async () => 'test-token' });
  return calls;
}

test.afterEach(() => setCoachTestHooks());

test('planner set_day_plan writes a recorded, undoable coach change on the large model', async () => {
  const db = await freshDb();
  const calls = mockVertex([
    {
      parts: [
        {
          functionCall: {
            name: 'set_day_plan',
            args: {
              date: '2026-12-08',
              title: 'Ağır Alt Vücut',
              kind: 'strength',
              items: [{ slug: 'dumbbell-romanian-deadlift', sets: 4, target_text: '4 set × 6–8 tekrar', reps: 8, weight_kg: 12.5 }],
              reason: 'RDL üst tekrar sınırına ulaştı',
            },
          },
        },
      ],
    },
    { parts: [{ text: '• Salı RDL ağırlaştırıldı' }] },
  ]);
  const out = await runPlannerTurn({ dbManager: db, task: 'Salıyı ağırlaştır', today: TODAY });
  assert.equal(out.changeIds.length, 1);
  assert.match(out.summary, /RDL/);
  assert.ok(calls[0].url.includes('gemini-4-neon'));
  const plan = db.getPlan('2026-12-08');
  assert.equal(plan.title, 'Ağır Alt Vücut');
  assert.equal(plan.exercises[0].sets, 4);
  assert.equal(plan.exercises[0].defaultWeight, 12.5);
  assert.equal(getPendingChange(db.db).id, out.changeIds[0]);
  await db.close();
});

test('planner cannot touch past days and reports the error back to the model', async () => {
  const db = await freshDb();
  const calls = mockVertex([
    { parts: [{ functionCall: { name: 'set_day_plan', args: { date: '2026-12-01', template_id: 'full-body-b', reason: 'x' } } }] },
    { parts: [{ text: 'tamam' }] },
  ]);
  const out = await runPlannerTurn({ dbManager: db, task: 'x', today: TODAY });
  assert.equal(out.changeIds.length, 0);
  const fnResp = calls[1].body.contents.at(-1).parts[0].functionResponse.response;
  assert.equal(fnResp.ok, false);
  await db.close();
});

test(`planner cap stops call number ${MAX_PLANNER_CALLS_PER_DAY + 1} on the same day`, async () => {
  const db = await freshDb();
  mockVertex([]);
  for (let i = 0; i < MAX_PLANNER_CALLS_PER_DAY; i++) await runPlannerTurn({ dbManager: db, task: 'x', today: TODAY });
  await assert.rejects(() => runPlannerTurn({ dbManager: db, task: 'x', today: TODAY }), /Planlama limiti/);
  await db.close();
});

test('weekly check-in runs once per week and only with last-week data', async () => {
  const db = await freshDb();
  mockVertex([]);
  // DbManager seeds a 2026-11-25 session; nothing logged in the week before 2026-12-07
  assert.deepEqual((await runWeeklyCheckin({ dbManager: db, today: TODAY })).ran, false);
  db.upsertExerciseSetsForDay({ date: '2026-12-02', exercise_name: 'Plank', sets: [{ duration_sec: 40, completed: true }] });
  const first = await runWeeklyCheckin({ dbManager: db, today: TODAY });
  assert.equal(first.ran, true);
  const second = await runWeeklyCheckin({ dbManager: db, today: '2026-12-09' });
  assert.equal(second.ran, false);
  assert.ok(db.getCoachMessages(5).some((m) => /Haftalık değerlendirme/.test(m.content)));
  await db.close();
});

test('the chat router (Flash) hands planning to consult_planner and labels both models', async () => {
  const db = await freshDb();
  const calls = mockVertex([
    { parts: [{ functionCall: { name: 'consult_planner', args: { task: 'Bu hafta otelde, sadece vücut ağırlığı' } } }] },
    { parts: [{ functionCall: { name: 'set_day_plan', args: { date: TODAY, template_id: 'active-rest', reason: 'Otel günü' } } }] },
    { parts: [{ text: 'Bugünü hafif yaptım' }] },
    { parts: [{ text: 'Planı güncelledim, Antrenman sekmesine bak.' }] },
  ]);
  const msg = await runCoachTurnStream({ dbManager: db, message: 'Bu hafta oteldeyim', activeDate: TODAY, today: TODAY, model: 'gemini-4-carbon' });
  assert.ok(calls[0].url.includes('gemini-3.8-flash'), 'router ignores the requested model');
  assert.ok(calls[1].url.includes('gemini-4-neon'));
  assert.equal(msg.model, 'gemini-3.8-flash + gemini-4-neon');
  assert.equal(db.getPlan(TODAY).title, 'Aktif Dinlenme');
  await db.close();
});
