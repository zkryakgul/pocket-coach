import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { resetProfileCache } from '../server/profile.js';
import { normalizeLang, LANGS } from '../shared/i18n/lang.js';
import { getLanguage, setLanguage } from '../server/language.js';

function useProfile(obj) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-lang-'));
  const file = path.join(dir, 'profile.json');
  if (obj) fs.writeFileSync(file, JSON.stringify(obj));
  process.env.USER_PROFILE_FILE = obj ? file : path.join(dir, 'missing.json');
  delete process.env.USER_PROFILE_JSON;
  resetProfileCache();
  return dir;
}

async function start(profile) {
  const dir = useProfile(profile);
  const { app, dbManager } = createApp({ dbPath: path.join(dir, 't.sqlite') });
  await dbManager.init();
  const server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  return {
    dbManager,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(async () => { await dbManager.close(); r(); })),
  };
}

test.after(() => {
  delete process.env.USER_PROFILE_FILE;
  resetProfileCache();
});

test('normalizeLang accepts tr/en in any case and falls back otherwise', () => {
  assert.deepEqual(LANGS, ['tr', 'en']);
  assert.equal(normalizeLang('EN'), 'en');
  assert.equal(normalizeLang(' tr '), 'tr');
  assert.equal(normalizeLang('de', 'tr'), 'tr');
  assert.equal(normalizeLang(undefined), 'en');
});

test('language defaults to the profile, then to English', async () => {
  const tr = await start({ language: 'tr' });
  assert.equal(getLanguage(tr.dbManager.db), 'tr');
  await tr.close();
  const none = await start(null);
  assert.equal(getLanguage(none.dbManager.db), 'en');
  await none.close();
});

test('setLanguage is stored and reaches the day bundle', async () => {
  const s = await start({ language: 'tr' });
  assert.equal(setLanguage(s.dbManager.db, 'en'), 'en');
  assert.equal(getLanguage(s.dbManager.db), 'en');
  assert.equal(s.dbManager.getDayBundle('2026-12-01').language, 'en');
  assert.throws(() => setLanguage(s.dbManager.db, 'de'));
  await s.close();
});

test('POST /api/settings/language switches and rejects unsupported values', async () => {
  const s = await start({ language: 'tr' });
  const post = (body) =>
    fetch(`${s.url}/api/settings/language`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const ok = await post({ language: 'en' });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, language: 'en' });
  for (const bad of [{ language: 'de' }, {}, { language: null }]) {
    assert.equal((await post(bad)).status, 400);
  }
  const day = await (await fetch(`${s.url}/api/day?date=2026-12-01`)).json();
  assert.equal(day.language, 'en');
  await s.close();
});
