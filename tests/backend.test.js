import test from 'node:test';
import assert from 'node:assert/strict';
// Tests use the neutral default profile even if a developer has data/profile.json.
process.env.USER_PROFILE_FILE = '/nonexistent/profile.json';
delete process.env.USER_PROFILE_JSON;
import { DEFAULT_PROFILE, resolveProfile, suggestablePresets } from '../shared/profile.js';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { GcsSqliteSync } from '../server/gcsSync.js';

function makeTempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zek-fitness-test-'));
  return path.join(dir, 'test.sqlite');
}

async function startTestServer(dbPath, { gcsSync } = {}) {
  const { app, dbManager } = createApp({ dbPath, gcsSync });
  await dbManager.init();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    dbManager,
    close: () =>
      new Promise((resolve) => {
        server.close(async () => {
          await dbManager.close();
          resolve();
        });
      }),
  };
}

test('a fresh database starts empty and the day bundle carries the neutral default profile', async () => {
  const dbPath = makeTempDbPath();
  const ctx = await startTestServer(dbPath);
  try {
    const res = await fetch(`${ctx.baseUrl}/api/day?date=2026-11-29`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.scheduledProgram.programType, 'Full Body A');
    assert.equal(data.weightHistory.length, 0);
    assert.deepEqual(data.previousExercises, {});
    assert.equal(data.profile.heightCm, DEFAULT_PROFILE.heightCm);
    assert.ok(data.profile.mealPresets.length > 0);
  } finally {
    await ctx.close();
  }
});

test('resolveProfile merges a partial profile and suggestablePresets honours excludeFoods', () => {
  const p = resolveProfile({
    heightCm: 190,
    targets: { proteinTarget: 170 },
    excludeFoods: ['pork'],
    mealPresets: [
      { id: 'a', name: 'Pork bowl', calories: 1, protein_g: 1, carbs_g: 0, fat_g: 0 },
      { id: 'b', name: 'Chicken bowl', calories: 1, protein_g: 1, carbs_g: 0, fat_g: 0 },
    ],
  });
  assert.equal(p.heightCm, 190);
  assert.equal(p.targets.proteinTarget, 170);
  assert.equal(p.targets.caloriesTarget, DEFAULT_PROFILE.targets.caloriesTarget);
  assert.deepEqual(suggestablePresets(p).map((m) => m.id), ['b']);
  assert.equal(resolveProfile('not an object').heightCm, DEFAULT_PROFILE.heightCm);
});

test('saves workout sets, nutrition logs, daily metrics and generates exact [FITNESS_COACH_SYNC] export', async () => {
  const dbPath = makeTempDbPath();
  const ctx = await startTestServer(dbPath);
  try {
    const date = '2026-11-29';

    // 1. Save workout session & set logs
    const saveWorkoutRes = await fetch(`${ctx.baseUrl}/api/workout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        program_type: 'Full Body A',
        warmup_completed: true,
        notes: 'Hip thrust 20kg rahat çıktı, belde ağrı yok.',
        sets: [
          { exercise_name: 'Smith Machine Hip Thrust', set_number: 1, weight_kg: 20, reps: 12, completed: true },
          { exercise_name: 'Smith Machine Hip Thrust', set_number: 2, weight_kg: 22.5, reps: 12, completed: true },
          { exercise_name: 'Plank', set_number: 1, duration_sec: 45, completed: true },
        ],
      }),
    });
    assert.equal(saveWorkoutRes.status, 200);

    // 2. Add preset meals
    await fetch(`${ctx.baseUrl}/api/nutrition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        meal_name: 'Şekersiz protein sütü',
        calories: 180,
        protein_g: 30,
        carbs_g: 10,
        fat_g: 2,
      }),
    });
    await fetch(`${ctx.baseUrl}/api/nutrition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        meal_name: 'Tavuklu pilav',
        calories: 550,
        protein_g: 35,
        carbs_g: 55,
        fat_g: 18,
      }),
    });

    // 3. Save daily metrics
    await fetch(`${ctx.baseUrl}/api/metrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        weight_kg: 83.4,
        water_liters: 3.25,
        steps: 9400,
      }),
    });

    // 4. Fetch Gemini Coach Export
    // the owner's install is Turkish (a fresh one follows the profile language)
    await fetch(`${ctx.baseUrl}/api/settings/language`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'tr' }),
    });
    const exportRes = await fetch(`${ctx.baseUrl}/api/export/coach?date=${date}&range=day`);
    assert.equal(exportRes.status, 200);
    const exportData = await exportRes.json();
    const text = exportData.markdown;

    assert.match(text, /\[FITNESS_COACH_SYNC\]/);
    assert.match(text, /Tarih: 2026-11-29 \| Kilo: 83\.4 kg \| Su: 3\.25L \| Adım: 9400/);
    assert.match(text, /Program: Full Body A \| Isınma: Evet/);
    assert.match(text, /- Smith Machine Hip Thrust: 20x12, 22\.5x12/);
    assert.match(text, /- Plank: 45sn/);
    assert.ok(text.includes(`# BESLENME (Hedef: ${DEFAULT_PROFILE.targets.caloriesTarget} kcal | ${DEFAULT_PROFILE.targets.proteinTarget}g P)`));
    assert.match(text, /- Toplam: 730 kcal \| P: 65g \| K: 65g \| Y: 20g/);
    assert.match(text, /- Öğünler: Şekersiz protein sütü, Tavuklu pilav/);
    assert.match(text, /- Hip thrust 20kg rahat çıktı, belde ağrı yok\./);
    assert.match(text, /\[\/FITNESS_COACH_SYNC\]/);
  } finally {
    await ctx.close();
  }
});

test('downloads valid SQLite backup file and safely restores from SQLite backup', async () => {
  const dbPath1 = makeTempDbPath();
  const ctx1 = await startTestServer(dbPath1);
  let backupBuffer;
  try {
    // Log unique metric in DB 1
    await fetch(`${ctx1.baseUrl}/api/metrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2026-11-29',
        weight_kg: 81.2,
        water_liters: 3.5,
        steps: 11200,
      }),
    });

    // Download SQLite binary backup
    const dlRes = await fetch(`${ctx1.baseUrl}/api/backup/sqlite`);
    assert.equal(dlRes.status, 200);
    assert.match(dlRes.headers.get('content-disposition') || '', /\.sqlite/);
    backupBuffer = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(backupBuffer.subarray(0, 15).toString('utf8'), 'SQLite format 3');
  } finally {
    await ctx1.close();
  }

  // Start second fresh server and restore backup into it
  const dbPath2 = makeTempDbPath();
  const ctx2 = await startTestServer(dbPath2);
  try {
    // Reject invalid file first
    const badRes = await fetch(`${ctx2.baseUrl}/api/backup/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('not a sqlite file at all'),
    });
    assert.equal(badRes.status, 400);

    // Restore valid SQLite buffer
    const restoreRes = await fetch(`${ctx2.baseUrl}/api/backup/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: backupBuffer,
    });
    assert.equal(restoreRes.status, 200);

    // Confirm restored data is live
    const dayRes = await fetch(`${ctx2.baseUrl}/api/day?date=2026-11-29`);
    const dayData = await dayRes.json();
    assert.equal(dayData.metrics.weight_kg, 81.2);
    assert.equal(dayData.metrics.steps, 11200);
  } finally {
    await ctx2.close();
  }
});

test('protects API routes with APP_PIN cookie auth and merges AI Coach exercise sets without wiping other exercises', async () => {
  process.env.APP_PIN = '2468';
  const dbPath = makeTempDbPath();
  const ctx = await startTestServer(dbPath);
  try {
    // Unauthenticated API access blocked
    const blocked = await fetch(`${ctx.baseUrl}/api/day?date=2026-11-29`);
    assert.equal(blocked.status, 401);

    // Health endpoint stays open for Cloud Run probes
    const health = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(health.status, 200);

    // Wrong PIN rejected
    const badLogin = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '0000' }),
    });
    assert.equal(badLogin.status, 401);

    // Correct PIN sets session cookie
    const okLogin = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '2468' }),
    });
    assert.equal(okLogin.status, 200);
    const cookie = okLogin.headers.get('set-cookie').split(';')[0];

    // Authenticated access succeeds
    const authed = await fetch(`${ctx.baseUrl}/api/day?date=2026-11-29`, {
      headers: { Cookie: cookie },
    });
    assert.equal(authed.status, 200);

    // Test AI Coach non-destructive exercise set merge
    ctx.dbManager.upsertExerciseSetsForDay({
      date: '2026-11-29',
      program_type: 'Full Body A',
      exercise_name: 'Smith Machine Hip Thrust',
      sets: [{ weight_kg: 22.5, reps: 12 }],
    });
    ctx.dbManager.upsertExerciseSetsForDay({
      date: '2026-11-29',
      program_type: 'Full Body A',
      exercise_name: 'Göğüs Destekli Dambıl Row',
      sets: [{ weight_kg: 7.5, reps: 12 }],
    });
    const merged = ctx.dbManager.getDayBundle('2026-11-29', 'Full Body A');
    assert.equal(merged.exerciseLogs.length, 2);
  } finally {
    delete process.env.APP_PIN;
    await ctx.close();
  }
});

async function badLoginFrom(baseUrl, xff) {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff },
    body: JSON.stringify({ pin: '0000' }),
  });
}

test('login brute-force lock cannot be bypassed by spoofing X-Forwarded-For', async () => {
  process.env.APP_PIN = '2468';
  const ctx = await startTestServer(makeTempDbPath());
  try {
    // Cloud Run appends the real client IP as the LAST X-Forwarded-For entry;
    // the attacker controls everything before it.
    for (let i = 0; i < 5; i++) {
      const res = await badLoginFrom(ctx.baseUrl, `10.0.0.${i}, 203.0.113.7`);
      assert.equal(res.status, 401);
    }
    const blocked = await badLoginFrom(ctx.baseUrl, '10.0.0.99, 203.0.113.7');
    assert.equal(blocked.status, 429);

    // Even the correct PIN is refused while that client is locked
    const okWhileLocked = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '1.1.1.1, 203.0.113.7' },
      body: JSON.stringify({ pin: '2468' }),
    });
    assert.equal(okWhileLocked.status, 429);
  } finally {
    delete process.env.APP_PIN;
    await ctx.close();
  }
});

test('login has a global failure cap so rotating real IPs cannot brute-force the PIN', async () => {
  process.env.APP_PIN = '2468';
  const ctx = await startTestServer(makeTempDbPath());
  try {
    // Every attempt comes from a different real IP (4 per IP stays under the per-IP cap)
    let lastStatus = 0;
    let attempts = 0;
    for (let ipN = 0; ipN < 10 && lastStatus !== 429; ipN++) {
      for (let k = 0; k < 4 && lastStatus !== 429; k++) {
        lastStatus = (await badLoginFrom(ctx.baseUrl, `198.51.100.${ipN}`)).status;
        attempts++;
      }
    }
    assert.equal(lastStatus, 429);
    assert.ok(attempts <= 21, `global cap should trigger by ~20 failures, took ${attempts}`);
  } finally {
    delete process.env.APP_PIN;
    await ctx.close();
  }
});

test('syncs in-memory /tmp SQLite cache back to persistent path and stores waist_cm + posture photos', async () => {
  process.env.USE_TMP_SQLITE_CACHE = 'true';
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-persist-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const ctx1 = await startTestServer(dbPath);
  try {
    assert.notEqual(ctx1.dbManager.workingPath, ctx1.dbManager.persistentPath);

    // Save waist_cm and posture photo
    await fetch(`${ctx1.baseUrl}/api/metrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: '2026-11-29', weight_kg: 82.8, waist_cm: 86.5, steps: 9200 }),
    });

    const tinyJpeg =
      'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';
    const pRes = await fetch(`${ctx1.baseUrl}/api/posture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: '2026-11-29', view_type: 'side', imageDataUrl: tinyJpeg }),
    });
    assert.equal(pRes.status, 200);
  } finally {
    await ctx1.close();
    delete process.env.USE_TMP_SQLITE_CACHE;
  }

  // Reopen directly from persistent dbPath without tmp cache and verify flushed data persisted!
  const ctx2 = await startTestServer(dbPath);
  try {
    const res = await fetch(`${ctx2.baseUrl}/api/day?date=2026-11-29`);
    const data = await res.json();
    assert.equal(data.metrics.waist_cm, 86.5);
    assert.equal(data.posturePhotos.length, 1);
    assert.equal(data.posturePhotos[0].view_type, 'side');
  } finally {
    await ctx2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('atomically syncs SQLite with GCS REST API across container restarts and refuses to overwrite on transient error', async () => {
  let storedGcsObject = null;
  let forceDownload500 = false;
  let uploadCount = 0;

  const mockGcsServer = await new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url.startsWith('/storage/v1/b/test-bucket/o/')) {
        if (forceDownload500) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('Transient GCS unavailable');
          return;
        }
        if (!storedGcsObject) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 404 } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.sqlite3' });
        res.end(storedGcsObject);
        return;
      }

      if (req.method === 'POST' && req.url.startsWith('/upload/storage/v1/b/test-bucket/o')) {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          assert.ok(body.length >= 4096, 'Uploaded SQLite snapshot must never be 0 bytes');
          assert.equal(body.subarray(0, 15).toString('utf8'), 'SQLite format 3');
          storedGcsObject = body;
          uploadCount += 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: 'fitness.sqlite', size: String(body.length) }));
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const apiBase = `http://127.0.0.1:${mockGcsServer.address().port}`;
  const makeSync = () =>
    new GcsSqliteSync({
      bucket: 'test-bucket',
      objectName: 'fitness.sqlite',
      apiBase,
      tokenProvider: async () => 'mock-token',
    });

  try {
    // 1. Container 1 boots on empty GCS (404), seeds DB, logs meal + workout, uploads atomically before 200 OK
    const ctx1 = await startTestServer(makeTempDbPath(), { gcsSync: makeSync() });
    try {
      const nutRes = await fetch(`${ctx1.baseUrl}/api/nutrition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: '2026-11-29',
          meal_name: 'Öğle Catering Kutusu',
          calories: 500,
          protein_g: 59,
          carbs_g: 18,
          fat_g: 22,
        }),
      });
      assert.equal(nutRes.status, 200);
      assert.ok(storedGcsObject && storedGcsObject.length >= 4096);
      assert.ok(uploadCount >= 2);
    } finally {
      await ctx1.close();
    }

    // 2. Container 2 boots on brand-new /tmp path and downloads full state from GCS
    const ctx2 = await startTestServer(makeTempDbPath(), { gcsSync: makeSync() });
    try {
      const dayRes = await fetch(`${ctx2.baseUrl}/api/day?date=2026-11-29`);
      const dayData = await dayRes.json();
      assert.equal(dayData.nutritionLogs.length, 1);
      assert.equal(dayData.nutritionLogs[0].meal_name, 'Öğle Catering Kutusu');
      assert.equal(dayData.nutritionLogs[0].protein_g, 59);
    } finally {
      await ctx2.close();
    }

    // 3. Transient GCS 503 on startup MUST fail fast instead of seeding empty DB and clobbering GCS
    const savedSnapshotBeforeError = Buffer.from(storedGcsObject);
    forceDownload500 = true;
    await assert.rejects(
      () => startTestServer(makeTempDbPath(), { gcsSync: makeSync() }),
      /Failed to download/
    );
    assert.deepEqual(storedGcsObject, savedSnapshotBeforeError);
  } finally {
    await new Promise((r) => mockGcsServer.close(r));
  }
});

// ---- Workout write ordering: a stale snapshot (offline-queue replay) must never undo newer work ----
const W_DATE = '2026-11-30';
const W_PROG = 'Kardiyo + Mobilite';

function doneSet(ctx) {
  const b = ctx.dbManager.getDayBundle(W_DATE, W_PROG);
  return b.exerciseLogs
    .filter((l) => l.completed)
    .map((l) => `${l.exercise_name}#${l.set_number}`)
    .sort();
}

test('stale queued workout snapshot replayed later does not undo newer completed sets (2026-11-30 incident)', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    // 03:42 offline tap: snapshot with only Duvar #1 done (queued, never reached server)
    const stale = {
      date: W_DATE,
      program_type: W_PROG,
      warmup_completed: false,
      warmup_updated_at: 0,
      notes: '',
      notes_updated_at: 0,
      exercise_updated_at: { 'Duvar Kaydırma': 1000 },
      sets: [
        { exercise_name: 'Duvar Kaydırma', set_number: 1, completed: true },
        { exercise_name: 'Duvar Kaydırma', set_number: 2, completed: false },
        { exercise_name: 'Göğüs Esnetme', set_number: 1, completed: false },
      ],
    };
    // 03:53 online: everything done
    const fresh = {
      ...stale,
      exercise_updated_at: { 'Duvar Kaydırma': 2000, 'Göğüs Esnetme': 2100 },
      sets: [
        { exercise_name: 'Duvar Kaydırma', set_number: 1, completed: true },
        { exercise_name: 'Duvar Kaydırma', set_number: 2, completed: true },
        { exercise_name: 'Göğüs Esnetme', set_number: 1, completed: true },
      ],
    };
    ctx.dbManager.saveWorkout(fresh);
    // 04:33 queue flush replays the stale snapshot
    ctx.dbManager.saveWorkout(stale);
    assert.deepEqual(doneSet(ctx), ['Duvar Kaydırma#1', 'Duvar Kaydırma#2', 'Göğüs Esnetme#1']);
  } finally {
    await ctx.close();
  }
});

test('a newer edit still wins, and exercises the client did not touch are left alone', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    ctx.dbManager.saveWorkout({
      date: W_DATE,
      program_type: W_PROG,
      exercise_updated_at: { A: 1000, B: 1000 },
      sets: [
        { exercise_name: 'A', set_number: 1, completed: true },
        { exercise_name: 'B', set_number: 1, completed: true },
      ],
    });
    // User un-ticks A later; B is sent with its old (loaded) timestamp and stale content
    ctx.dbManager.saveWorkout({
      date: W_DATE,
      program_type: W_PROG,
      exercise_updated_at: { A: 3000, B: 1000 },
      sets: [
        { exercise_name: 'A', set_number: 1, completed: false },
        { exercise_name: 'B', set_number: 1, completed: false },
      ],
    });
    assert.deepEqual(doneSet(ctx), ['B#1']);
    // Timestamps come back to the client so the next snapshot carries them
    const logs = ctx.dbManager.getDayBundle(W_DATE, W_PROG).exerciseLogs;
    assert.equal(logs.find((l) => l.exercise_name === 'A').updated_at_ms, 3000);
  } finally {
    await ctx.close();
  }
});

test('legacy snapshot without timestamps (old cached app) can add completions but never undo or delete', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    ctx.dbManager.saveWorkout({
      date: W_DATE,
      program_type: W_PROG,
      warmup_completed: true,
      warmup_updated_at: 1000,
      exercise_updated_at: { A: 1000 },
      sets: [
        { exercise_name: 'A', set_number: 1, completed: true },
        { exercise_name: 'A', set_number: 2, completed: true },
      ],
    });
    ctx.dbManager.saveWorkout({
      date: W_DATE,
      program_type: W_PROG,
      warmup_completed: false,
      notes: '',
      sets: [
        { exercise_name: 'A', set_number: 1, completed: false },
        { exercise_name: 'B', set_number: 1, completed: true },
      ],
    });
    assert.deepEqual(doneSet(ctx), ['A#1', 'A#2', 'B#1']);
    assert.equal(Boolean(ctx.dbManager.getDayBundle(W_DATE, W_PROG).session.warmup_completed), true);
  } finally {
    await ctx.close();
  }
});

test('warmup and notes only change when the edit is newer', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    const base = { date: W_DATE, program_type: W_PROG, exercise_updated_at: {}, sets: [] };
    ctx.dbManager.saveWorkout({ ...base, warmup_completed: true, warmup_updated_at: 2000, notes: 'yeni', notes_updated_at: 2000 });
    ctx.dbManager.saveWorkout({ ...base, warmup_completed: false, warmup_updated_at: 1000, notes: 'eski', notes_updated_at: 1000 });
    const s = ctx.dbManager.getDayBundle(W_DATE, W_PROG).session;
    assert.equal(Boolean(s.warmup_completed), true);
    assert.equal(s.notes, 'yeni');
    assert.equal(s.warmup_updated_at, 2000);
  } finally {
    await ctx.close();
  }
});

test('POST /api/workout honours edit timestamps end-to-end (stale replay ignored)', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  const post = (body) =>
    fetch(`${ctx.baseUrl}/api/workout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    const base = { date: W_DATE, program_type: W_PROG };
    assert.equal((await post({ ...base, exercise_updated_at: { A: 2000 }, sets: [{ exercise_name: 'A', set_number: 1, completed: true }] })).status, 200);
    assert.equal((await post({ ...base, exercise_updated_at: { A: 1000 }, sets: [{ exercise_name: 'A', set_number: 1, completed: false }] })).status, 200);
    assert.deepEqual(doneSet(ctx), ['A#1']);
  } finally {
    await ctx.close();
  }
});

test('stale queued metrics (water total) replayed later does not roll water back', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    ctx.dbManager.upsertMetrics({ date: W_DATE, water_liters: 2.33, updated_at: 2000 });
    ctx.dbManager.upsertMetrics({ date: W_DATE, water_liters: 1.5, updated_at: 1000 }); // replay
    assert.equal(ctx.dbManager.getDayBundle(W_DATE, W_PROG).metrics.water_liters, 2.33);
    // a genuinely newer edit (e.g. reset) still applies, other fields untouched
    ctx.dbManager.upsertMetrics({ date: W_DATE, weight_kg: 83.4, updated_at: 2500 });
    ctx.dbManager.upsertMetrics({ date: W_DATE, water_liters: 0, updated_at: 3000 });
    const m = ctx.dbManager.getDayBundle(W_DATE, W_PROG).metrics;
    assert.equal(m.water_liters, 0);
    assert.equal(m.weight_kg, 83.4);
  } finally {
    await ctx.close();
  }
});

test('legacy metrics write (no timestamp) cannot lower water except an explicit reset', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    ctx.dbManager.upsertMetrics({ date: W_DATE, water_liters: 2.0, updated_at: 2000 });
    ctx.dbManager.upsertMetrics({ date: W_DATE, water_liters: 1.0 });
    assert.equal(ctx.dbManager.getDayBundle(W_DATE, W_PROG).metrics.water_liters, 2.0);
    ctx.dbManager.upsertMetrics({ date: W_DATE, water_liters: 2.5 });
    assert.equal(ctx.dbManager.getDayBundle(W_DATE, W_PROG).metrics.water_liters, 2.5);
  } finally {
    await ctx.close();
  }
});

test('replaying the same queued meal (same client_id) does not add it twice', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  const post = (body) =>
    fetch(`${ctx.baseUrl}/api/nutrition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    const meal = { date: W_DATE, meal_name: 'Protein Shake', calories: 190, protein_g: 33, client_id: 'meal-abc-1' };
    assert.equal((await post(meal)).status, 200);
    assert.equal((await post(meal)).status, 200); // replay after a lost response
    const count = ctx.dbManager.getDayBundle(W_DATE).nutritionLogs.filter((m) => m.meal_name === 'Protein Shake').length;
    assert.equal(count, 1);
    // meals without client_id (AI coach, old app) still work
    assert.equal((await post({ ...meal, client_id: undefined })).status, 200);
    assert.equal(ctx.dbManager.getDayBundle(W_DATE).nutritionLogs.filter((m) => m.meal_name === 'Protein Shake').length, 2);
  } finally {
    await ctx.close();
  }
});

test('deploy overlap: a write from an instance with an outdated DB is rejected, reloaded and safely retried', async () => {
  let stored = null;
  let generation = 0;
  const mock = await new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname.startsWith('/storage/v1/b/b/o/')) {
        if (!stored) {
          res.writeHead(404);
          res.end('{}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.sqlite3', 'x-goog-generation': String(generation) });
        res.end(stored);
        return;
      }
      if (req.method === 'POST' && url.pathname.startsWith('/upload/storage/v1/b/b/o')) {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const want = url.searchParams.get('ifGenerationMatch');
          if (want !== null && Number(want) !== generation) {
            res.writeHead(412, { 'Content-Type': 'application/json' });
            res.end('{"error":{"code":412}}');
            return;
          }
          stored = Buffer.concat(chunks);
          generation += 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ generation: String(generation) }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const apiBase = `http://127.0.0.1:${mock.address().port}`;
  const makeSync = () =>
    new GcsSqliteSync({ bucket: 'b', objectName: 'db.sqlite', apiBase, tokenProvider: async () => 't' });
  const addMeal = (ctx, name) =>
    fetch(`${ctx.baseUrl}/api/nutrition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: W_DATE, meal_name: name, calories: 100, protein_g: 10, client_id: name }),
    });

  const oldRev = await startTestServer(makeTempDbPath(), { gcsSync: makeSync() });
  // new revision boots and downloads the DB while the old one is still serving
  const newRev = await startTestServer(makeTempDbPath(), { gcsSync: makeSync() });
  try {
    assert.equal((await addMeal(oldRev, 'old-instance-meal')).status, 200);
    // new revision's copy is now outdated: its write must NOT clobber the old one's
    const conflicted = await addMeal(newRev, 'new-instance-meal');
    assert.equal(conflicted.status, 500);
    // the phone replays the queued request; the new revision has reloaded the latest DB
    assert.equal((await addMeal(newRev, 'new-instance-meal')).status, 200);
    const names = newRev.dbManager.getDayBundle(W_DATE).nutritionLogs.map((m) => m.meal_name).sort();
    assert.deepEqual(names, ['new-instance-meal', 'old-instance-meal']);
  } finally {
    await oldRev.close().catch(() => {});
    await newRev.close().catch(() => {});
    await new Promise((r) => mock.close(r));
  }
});

// ---- adaptive plan over HTTP ----
const nextDow = (dow) => {
  const d = new Date();
  d.setDate(d.getDate() + ((dow - d.getDay() + 7) % 7 || 7));
  // local calendar date (toISOString would shift it a day east of UTC after midnight)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const postJson = (ctx, url, body) =>
  fetch(`${ctx.baseUrl}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('GET /api/day returns plan and week; a session logged under an old plan title keeps its sets', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    const monday = nextDow(1);
    const save = await postJson(ctx, '/api/workout', {
      date: monday,
      program_type: 'Full Body A',
      warmup_completed: false,
      notes: '',
      sets: [{ exercise_name: 'Plank', set_number: 1, duration_sec: 40, completed: true }],
    });
    assert.equal(save.status, 200);
    const day = await (await fetch(`${ctx.baseUrl}/api/day?date=${monday}&today=${localToday()}`)).json();
    // the day shows the program it was logged with, not the weekly default
    assert.equal(day.plan.title, 'Full Body A');
    assert.equal(day.week.length, 7);
    assert.equal(day.week[0].date, localToday());
    assert.equal(day.session.program_type, 'Full Body A');
    assert.equal(day.exerciseLogs.length, 1);
    // re-planned after logging: the logged exercise stays visible as an extra card
    const r = await (await postJson(ctx, '/api/plan/day', { date: monday, template_id: 'full-body-b', today: localToday() })).json();
    assert.equal(r.bundle.plan.title, 'Full Body B');
    assert.equal(r.bundle.exerciseLogs.length, 1);
    assert.ok(r.bundle.plan.exercises.some((e) => e.name === 'Plank' && e.extra));
  } finally {
    await ctx.close();
  }
});

test('POST /api/plan/day switches a future day, undo restores it, replay is idempotent', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    const monday = nextDow(1);
    const body = { date: monday, template_id: 'full-body-b', op_id: 'pick-1', today: localToday() };
    const r1 = await (await postJson(ctx, '/api/plan/day', body)).json();
    assert.equal(r1.bundle.plan.title, 'Full Body B');
    await postJson(ctx, '/api/plan/day', body);
    assert.equal(ctx.dbManager.db.prepare('SELECT COUNT(*) AS n FROM plan_changes').get().n, 1);
    const changeId = ctx.dbManager.db.prepare('SELECT id FROM plan_changes').get().id;
    const r2 = await (await postJson(ctx, `/api/plan/changes/${changeId}/undo`, { date: monday, today: localToday() })).json();
    assert.equal(r2.bundle.plan.title, 'Kardiyo + Mobilite');
    const past = await postJson(ctx, '/api/plan/day', { date: '2020-01-01', template_id: 'full-body-b' });
    assert.equal(past.status, 400);
  } finally {
    await ctx.close();
  }
});

test('POST /api/plan/context rebuilds the next days for the equipment at hand', async () => {
  const ctx = await startTestServer(makeTempDbPath());
  try {
    const r = await (
      await postJson(ctx, '/api/plan/context', { location: 'travel', equipment: [], today: localToday(), date: localToday() })
    ).json();
    assert.ok(r.ok);
    assert.ok(r.rebuiltDays.length >= 2);
    assert.equal(r.bundle.context.location, 'travel');
    const sunday = nextDow(0);
    const day = await (await fetch(`${ctx.baseUrl}/api/day?date=${sunday}`)).json();
    assert.ok(!day.plan.exercises.some((e) => e.slug === 'smith-machine-hip-thrust'));
  } finally {
    await ctx.close();
  }
});
