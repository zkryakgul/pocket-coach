// Pins the Turkish coach and planner system prompts byte for byte, so adding the
// English option can never change what the owner's (Turkish) coach is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DbManager } from '../server/db.js';
import { setLanguage } from '../server/language.js';
import { setCoachTestHooks, runCoachTurn, runPlannerTurn } from '../server/coachAgent.js';
import { resetProfileCache } from '../server/profile.js';

const TODAY = '2026-12-07';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function freshDb() {
  process.env.USER_PROFILE_FILE = '/nonexistent/profile.json';
  delete process.env.USER_PROFILE_JSON;
  resetProfileCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-prompt-'));
  const db = new DbManager(path.join(dir, 't.sqlite'));
  await db.init();
  setLanguage(db.db, 'tr'); // the owner's install; a fresh one defaults to the profile language
  return db;
}

function captureSystemPrompts() {
  const prompts = [];
  setCoachTestHooks({
    token: async () => 'test-token',
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      prompts.push(body.systemInstruction?.parts?.[0]?.text || '');
      return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'tamam' }] } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  return prompts;
}

test.afterEach(() => setCoachTestHooks());

async function turkishPromptHashes() {
  const db = await freshDb();
  const prompts = captureSystemPrompts();
  await runCoachTurn({ dbManager: db, message: 'merhaba', activeDate: TODAY, today: TODAY });
  const coach = prompts[0];
  prompts.length = 0;
  await runPlannerTurn({ dbManager: db, task: 'x', today: TODAY });
  return { coach: sha(coach), planner: sha(prompts[0]) };
}

test('Turkish coach and planner system prompts are unchanged', async () => {
  const h = await turkishPromptHashes();
  // Recorded on 2026-12-01 before the language option existed.
  assert.equal(h.coach, '04f70d0de98c4ed9bc9e140a20f6c8aa5886614047f1a3ec6368beddbf44e9c8');
  assert.equal(h.planner, 'c965ef8a8a9d83dc269fb21888df015cd527cf01147ac1c8e892ed32e8976e71');
});

test('English mode appends one reply-language line to the unchanged Turkish prompts', async () => {
  const { EN_REPLY_LINE } = await import('../server/i18n.js');
  const db = await freshDb();
  const prompts = captureSystemPrompts();
  await runCoachTurn({ dbManager: db, message: 'merhaba', activeDate: TODAY, today: TODAY });
  await runPlannerTurn({ dbManager: db, task: 'x', today: TODAY });
  const [trCoach, trPlanner] = prompts.splice(0);
  setLanguage(db.db, 'en');
  await runCoachTurn({ dbManager: db, message: 'hello', activeDate: TODAY, today: TODAY });
  await runPlannerTurn({ dbManager: db, task: 'x', today: TODAY });
  const [enCoach, enPlanner] = prompts;
  assert.equal(enCoach, `${trCoach}\n\n${EN_REPLY_LINE}`);
  assert.equal(enPlanner, `${trPlanner}\n\n${EN_REPLY_LINE}`);
});
