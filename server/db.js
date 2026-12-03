import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { WEEKLY_SCHEDULE } from '../shared/programData.js';
import { getProfile } from './profile.js';
import { getLanguage } from './language.js';
import {
  ensurePlanSchema,
  seedPlanIfEmpty,
  syncCatalogMedia,
  getPlanForDate,
  getWeek,
  getContextForDate,
  getPendingChange,
  weekdayOf,
} from './plan.js';
import { GcsConflictError, GcsSqliteSync, assertValidSqliteBuffer } from './gcsSync.js';

const REQUIRED_TABLES = [
  'workout_sessions',
  'exercise_logs',
  'nutrition_logs',
  'daily_metrics',
];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workout_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    program_type TEXT NOT NULL,
    warmup_completed BOOLEAN DEFAULT 0,
    notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_workout_sessions_date ON workout_sessions(date);

CREATE TABLE IF NOT EXISTS exercise_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    exercise_name TEXT NOT NULL,
    set_number INTEGER NOT NULL,
    weight_kg REAL,
    reps INTEGER,
    duration_sec INTEGER,
    completed BOOLEAN DEFAULT 1,
    FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_exercise_logs_session ON exercise_logs(session_id);
CREATE INDEX IF NOT EXISTS idx_exercise_logs_name ON exercise_logs(exercise_name);

CREATE TABLE IF NOT EXISTS nutrition_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    meal_name TEXT NOT NULL,
    calories INTEGER NOT NULL,
    protein_g REAL NOT NULL,
    carbs_g REAL DEFAULT 0,
    fat_g REAL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_nutrition_logs_date ON nutrition_logs(date);

CREATE TABLE IF NOT EXISTS daily_metrics (
    date TEXT PRIMARY KEY,
    weight_kg REAL,
    water_liters REAL DEFAULT 0,
    steps INTEGER DEFAULT 0,
    waist_cm REAL
);

CREATE TABLE IF NOT EXISTS posture_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    view_type TEXT NOT NULL DEFAULT 'side', -- 'side' | 'front' | 'back'
    mime_type TEXT NOT NULL,
    data BLOB NOT NULL,
    ai_summary TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exercise_media (
    exercise_slug TEXT PRIMARY KEY,
    mime_type TEXT NOT NULL,
    data BLOB NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS coach_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model TEXT,
    actions_json TEXT,
    has_image BOOLEAN DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
`;

function shiftDays(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function todayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export class DbManager {
  constructor(dbPath, { gcsSync } = {}) {
    this.persistentPath = path.resolve(dbPath || process.env.DB_PATH || './data/fitness.sqlite');
    fs.mkdirSync(path.dirname(this.persistentPath), { recursive: true });

    this.gcsSync =
      gcsSync !== undefined
        ? gcsSync
        : process.env.GCS_BUCKET
          ? new GcsSqliteSync({
              bucket: process.env.GCS_BUCKET,
              objectName: process.env.GCS_OBJECT_NAME || 'fitness.sqlite',
            })
          : null;

    // Use ultra-fast RAM (/tmp) working copy when GCS sync or /tmp cache is active
    const useTmpCache =
      Boolean(this.gcsSync) ||
      process.env.USE_TMP_SQLITE_CACHE === 'true' ||
      (process.env.USE_TMP_SQLITE_CACHE !== 'false' && this.persistentPath.startsWith('/data/'));

    if (useTmpCache && !this.persistentPath.startsWith(os.tmpdir())) {
      const hash = crypto.createHash('md5').update(this.persistentPath).digest('hex').slice(0, 8);
      this.workingPath = path.join(os.tmpdir(), `zek-live-${hash}.sqlite`);
      if (
        !this.gcsSync &&
        fs.existsSync(this.persistentPath) &&
        fs.statSync(this.persistentPath).size >= 4096
      ) {
        fs.writeFileSync(this.workingPath, fs.readFileSync(this.persistentPath));
      }
    } else {
      this.workingPath = this.persistentPath;
    }

    this.dbPath = this.gcsSync
      ? `gs://${this.gcsSync.bucket}/${this.gcsSync.objectName} (local: ${this.workingPath})`
      : this.persistentPath;
    this.db = null;
    this.syncTimer = null;
    this.persistChain = Promise.resolve();
    this.dirty = false;
    this.initialized = false;

    // Open immediately only when not awaiting remote GCS bootstrap
    if (!this.gcsSync) {
      this.open();
      this.initialized = true;
    }
  }

  async init() {
    if (this.initialized) return;
    if (this.gcsSync) {
      const dl = await this.gcsSync.downloadToFile(this.workingPath);
      const seededNew = !dl.found;
      this.open();
      this.initialized = true;
      if (seededNew) {
        this.dirty = true;
        await this.persist();
      }
      return;
    }
    this.open();
    this.initialized = true;
  }

  open() {
    this.db = new DatabaseSync(this.workingPath);
    const journalMode =
      this.gcsSync || this.workingPath !== this.persistentPath
        ? 'WAL'
        : process.env.SQLITE_JOURNAL_MODE || 'DELETE';
    this.db.exec(`
      PRAGMA journal_mode = ${journalMode};
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
    this.db.exec(SCHEMA_SQL);

    // Safe column migration for existing DBs
    const cols = this.db
      .prepare('PRAGMA table_info(daily_metrics)')
      .all()
      .map((c) => c.name);
    if (!cols.includes('waist_cm')) {
      this.db.exec('ALTER TABLE daily_metrics ADD COLUMN waist_cm REAL');
    }
    // Edit timestamps (client ms) so stale workout snapshots can never undo newer work
    this.addColumnIfMissing('exercise_logs', 'updated_at_ms', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('workout_sessions', 'warmup_updated_at', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('workout_sessions', 'notes_updated_at', 'INTEGER NOT NULL DEFAULT 0');
    // Client-generated id per meal so a replayed request cannot add the same meal twice
    this.addColumnIfMissing('nutrition_logs', 'client_id', 'TEXT');
    this.addColumnIfMissing('coach_messages', 'image_count', 'INTEGER NOT NULL DEFAULT 0');
    // Adaptive plan (catalog, templates, day plans, context, change log)
    ensurePlanSchema(this.db);
    seedPlanIfEmpty(this.db);
    syncCatalogMedia(this.db);
    this.db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_nutrition_logs_client_id ON nutrition_logs(client_id) WHERE client_id IS NOT NULL'
    );
    for (const f of ['weight', 'water', 'steps', 'waist']) {
      this.addColumnIfMissing('daily_metrics', `${f}_updated_at`, 'INTEGER NOT NULL DEFAULT 0');
    }

    this.seedIfEmpty();
  }

  scheduleSync() {
    this.dirty = true;
    if (!this.gcsSync && this.workingPath === this.persistentPath) {
      this.dirty = false;
      return;
    }
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.persist().catch((err) => {
        console.error('[pocket-coach] Background SQLite sync warning:', err.message);
      });
    }, 350);
  }

  persist() {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.persistChain = this.persistChain
      .catch(() => {})
      .then(async () => {
        if (!this.dirty || !this.db) return;
        if (!this.gcsSync && this.workingPath === this.persistentPath) {
          this.dirty = false;
          return;
        }

        // Capture dirty flag before snapshot so any concurrent mutation during upload triggers a follow-up flush
        this.dirty = false;
        try {
          const snapBuffer = this.createAtomicBackupBuffer();
          assertValidSqliteBuffer(snapBuffer, 4096);

          if (this.gcsSync) {
            await this.gcsSync.uploadBuffer(snapBuffer);
          }

          if (this.workingPath !== this.persistentPath) {
            fs.mkdirSync(path.dirname(this.persistentPath), { recursive: true });
            fs.writeFileSync(this.persistentPath, snapBuffer);
          }
        } catch (err) {
          if (err instanceof GcsConflictError) {
            // Another instance (e.g. the old revision during a deploy) wrote newer
            // data. Drop our outdated copy and load theirs; the failed request
            // returns 500, the phone queues it and replays it, and edit
            // timestamps / meal ids make that replay safe.
            console.error('[pocket-coach] GCS conflict, reloading latest DB:', err.message);
            await this.reloadFromRemote();
            throw err;
          }
          this.dirty = true;
          console.error('[pocket-coach] SQLite persist error:', err.message);
          throw err;
        }
      });
    return this.persistChain;
  }

  async reloadFromRemote() {
    if (!this.gcsSync) return;
    try {
      this.db?.close();
    } catch {
      // already closed
    }
    this.db = null;
    await this.gcsSync.downloadToFile(this.workingPath);
    this.open();
    this.dirty = false;
  }

  async close() {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    try {
      await this.persist();
    } catch {
      // logged in persist()
    }
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // already closed
      }
      this.db = null;
    }
  }

  // A fresh database starts empty (the plan tables are seeded by ensurePlanSchema);
  // no personal baseline data ships with the code.
  seedIfEmpty() {
    this.db.prepare('INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)').run('seeded_v1', new Date().toISOString());
  }

  getPlan(dateStr) {
    return getPlanForDate(this.db, dateStr);
  }

  getDayBundle(dateStr, { today } = {}) {
    // One workout session per date; it may have been logged under an older plan title.
    let session = this.db
      .prepare('SELECT * FROM workout_sessions WHERE date = ? ORDER BY id DESC LIMIT 1')
      .get(dateStr);
    const plan = getPlanForDate(this.db, dateStr, { loggedTitle: session?.program_type });
    const scheduledProgram = { ...WEEKLY_SCHEDULE[weekdayOf(dateStr)], programType: plan.title };
    const activeProgramType = plan.title;

    let exerciseLogs = [];
    if (session) {
      exerciseLogs = this.db
        .prepare('SELECT * FROM exercise_logs WHERE session_id = ? ORDER BY id ASC')
        .all(session.id);
    } else {
      session = null;
    }

    // Progressive overload: get most recent completed logs before (or other than) current session
    const prevRows = this.db
      .prepare(
        `
        SELECT ws.id as session_id, ws.date, el.exercise_name, el.set_number, el.weight_kg, el.reps, el.duration_sec
        FROM exercise_logs el
        JOIN workout_sessions ws ON ws.id = el.session_id
        WHERE el.completed = 1 AND ws.date < ?
        ORDER BY ws.date DESC, ws.id DESC, el.set_number ASC
      `
      )
      .all(dateStr);

    const previousExercises = {};
    for (const row of prevRows) {
      if (!previousExercises[row.exercise_name]) {
        previousExercises[row.exercise_name] = {
          date: row.date,
          sessionId: row.session_id,
          sets: [row],
        };
      } else if (previousExercises[row.exercise_name].sessionId === row.session_id) {
        previousExercises[row.exercise_name].sets.push(row);
      }
    }

    const nutritionLogs = this.db
      .prepare('SELECT * FROM nutrition_logs WHERE date = ? ORDER BY id ASC')
      .all(dateStr);

    const metrics = this.db
      .prepare('SELECT * FROM daily_metrics WHERE date = ?')
      .get(dateStr) || {
      date: dateStr,
      weight_kg: null,
      water_liters: 0,
      steps: 0,
      waist_cm: null,
    };

    const weightHistory = this.db
      .prepare(
        'SELECT date, weight_kg, waist_cm, water_liters, steps FROM daily_metrics WHERE weight_kg IS NOT NULL OR waist_cm IS NOT NULL ORDER BY date ASC LIMIT 90'
      )
      .all();

    const posturePhotos = this.db
      .prepare(
        'SELECT id, date, view_type, ai_summary, created_at FROM posture_photos ORDER BY date DESC, id DESC LIMIT 30'
      )
      .all()
      .map((p) => ({
        ...p,
        imageUrl: `/api/posture/${p.id}/image`,
      }));

    const customMediaRows = this.db
      .prepare('SELECT exercise_slug, updated_at FROM exercise_media')
      .all();
    const customMedia = {};
    for (const r of customMediaRows) {
      customMedia[r.exercise_slug] = `/api/exercises/${encodeURIComponent(r.exercise_slug)}/media?v=${encodeURIComponent(r.updated_at)}`;
    }

    // Exercises logged that day but no longer in the plan stay visible as extra cards.
    const planNames = new Set(plan.exercises.map((e) => e.name));
    const extraNames = [...new Set(exerciseLogs.map((l) => l.exercise_name))].filter((n) => !planNames.has(n));
    if (extraNames.length) {
      const byName = new Map(
        this.db
          .prepare('SELECT name, data FROM exercise_catalog')
          .all()
          .map((r) => [r.name, JSON.parse(r.data)])
      );
      for (const name of extraNames) {
        const logs = exerciseLogs.filter((l) => l.exercise_name === name);
        const base = byName.get(name) || {
          slug: `extra-${crypto.createHash('sha1').update(name).digest('hex').slice(0, 8)}`,
          name,
          mode: logs.some((l) => l.duration_sec) ? 'duration_sec' : 'weight_reps',
          executionType: 'bilateral',
        };
        plan.exercises.push({ ...base, sets: logs.length, targetText: `${logs.length} set (kayıtlı)`, extra: true });
      }
    }

    const weekFrom = today && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : dateStr;

    return {
      date: dateStr,
      profile: getProfile(),
      language: getLanguage(this.db),
      plan,
      week: getWeek(this.db, weekFrom, 7),
      context: getContextForDate(this.db, dateStr),
      pendingChange: getPendingChange(this.db),
      scheduledProgram,
      activeProgramType,
      session: session
        ? {
            ...session,
            warmup_completed: Boolean(session.warmup_completed),
          }
        : null,
      exerciseLogs: exerciseLogs.map((l) => ({
        ...l,
        completed: Boolean(l.completed),
      })),
      previousExercises,
      nutritionLogs,
      metrics,
      weightHistory,
      posturePhotos,
      customMedia,
    };
  }

  addColumnIfMissing(table, column, decl) {
    const existing = this.db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c) => c.name);
    if (!existing.includes(column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
    }
  }

  /**
   * Save a workout snapshot from the phone.
   *
   * Snapshots can arrive late or out of order (offline-queue replays, retries,
   * an old cached app), so a write may only change what it is NEWER than:
   *  - exercise_updated_at {name: ms}: an exercise's rows are replaced only when
   *    that timestamp is newer than the stored one; exercises absent from the map
   *    (never touched on this client) are left alone.
   *  - warmup_updated_at / notes_updated_at gate those session fields the same way.
   *  - Legacy payloads (no exercise_updated_at) may only ADD completions; they can
   *    never un-complete or delete a set, nor clear the warmup.
   * On 2026-11-30 a queued 50-minute-old snapshot replayed on app start wiped
   * 5 completed sets; this is what prevents that.
   */
  saveWorkout(payload) {
    const { date, program_type, warmup_completed, notes, sets } = payload;
    const isLegacy = !payload.exercise_updated_at || typeof payload.exercise_updated_at !== 'object';
    const rows = Array.isArray(sets) ? sets : [];
    this.db.exec('BEGIN');
    try {
      let session = this.db
        .prepare('SELECT * FROM workout_sessions WHERE date = ? ORDER BY id DESC LIMIT 1')
        .get(date);
      if (!session) {
        const res = this.db
          .prepare(
            'INSERT INTO workout_sessions (date, program_type, warmup_completed, notes) VALUES (?, ?, 0, ?)'
          )
          .run(date, program_type, '');
        session = { id: res.lastInsertRowid, warmup_completed: 0, notes: '', warmup_updated_at: 0, notes_updated_at: 0 };
      }
      const sessionId = Number(session.id);

      // --- session fields ---
      if (isLegacy) {
        if (warmup_completed && !session.warmup_completed) {
          this.db.prepare('UPDATE workout_sessions SET warmup_completed = 1 WHERE id = ?').run(sessionId);
        }
        if (notes && !session.notes) {
          this.db.prepare('UPDATE workout_sessions SET notes = ? WHERE id = ?').run(notes, sessionId);
        }
      } else {
        const wTs = Number(payload.warmup_updated_at) || 0;
        if (wTs > Number(session.warmup_updated_at || 0)) {
          this.db
            .prepare('UPDATE workout_sessions SET warmup_completed = ?, warmup_updated_at = ? WHERE id = ?')
            .run(warmup_completed ? 1 : 0, wTs, sessionId);
        }
        const nTs = Number(payload.notes_updated_at) || 0;
        if (nTs > Number(session.notes_updated_at || 0)) {
          this.db
            .prepare('UPDATE workout_sessions SET notes = ?, notes_updated_at = ? WHERE id = ?')
            .run(notes ?? '', nTs, sessionId);
        }
      }

      const insertSet = this.db.prepare(`
        INSERT INTO exercise_logs
          (session_id, exercise_name, set_number, weight_kg, reps, duration_sec, completed, updated_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      if (isLegacy) {
        const findRow = this.db.prepare(
          'SELECT id, completed FROM exercise_logs WHERE session_id = ? AND exercise_name = ? AND set_number = ?'
        );
        const completeRow = this.db.prepare(
          'UPDATE exercise_logs SET completed = 1, weight_kg = ?, reps = ?, duration_sec = ? WHERE id = ?'
        );
        for (const s of rows) {
          const existing = findRow.get(sessionId, s.exercise_name, s.set_number);
          if (!existing) {
            insertSet.run(sessionId, s.exercise_name, s.set_number, s.weight_kg ?? null, s.reps ?? null,
              s.duration_sec ?? null, s.completed ? 1 : 0, 0);
          } else if (s.completed && !existing.completed) {
            completeRow.run(s.weight_kg ?? null, s.reps ?? null, s.duration_sec ?? null, existing.id);
          }
        }
      } else {
        const storedTs = this.db.prepare(
          'SELECT MAX(updated_at_ms) AS ts, COUNT(*) AS n FROM exercise_logs WHERE session_id = ? AND exercise_name = ?'
        );
        const deleteExercise = this.db.prepare(
          'DELETE FROM exercise_logs WHERE session_id = ? AND exercise_name = ?'
        );
        for (const [exerciseName, rawTs] of Object.entries(payload.exercise_updated_at)) {
          const ts = Number(rawTs) || 0;
          const stored = storedTs.get(sessionId, exerciseName);
          if (ts <= Number(stored?.ts || 0)) continue; // stale or untouched: keep what is stored
          deleteExercise.run(sessionId, exerciseName);
          for (const s of rows.filter((r) => r.exercise_name === exerciseName)) {
            insertSet.run(sessionId, exerciseName, s.set_number, s.weight_kg ?? null, s.reps ?? null,
              s.duration_sec ?? null, s.completed ? 1 : 0, ts);
          }
        }
      }

      this.db.exec('COMMIT');
      this.scheduleSync();
      return { sessionId };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  addNutrition({ date, meal_name, calories, protein_g, carbs_g = 0, fat_g = 0, client_id }) {
    const clientId = typeof client_id === 'string' && client_id.length > 0 ? client_id.slice(0, 80) : null;
    if (clientId) {
      // Same meal sent again (offline-queue replay after a lost response): no duplicate
      const existing = this.db
        .prepare('SELECT id FROM nutrition_logs WHERE client_id = ?')
        .get(clientId);
      if (existing) return { id: Number(existing.id), duplicate: true };
    }
    const res = this.db
      .prepare(
        `INSERT INTO nutrition_logs (date, meal_name, calories, protein_g, carbs_g, fat_g, client_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(date, meal_name, Math.round(Number(calories) || 0), Number(protein_g) || 0, Number(carbs_g) || 0, Number(fat_g) || 0, clientId);
    this.scheduleSync();
    return { id: Number(res.lastInsertRowid) };
  }

  deleteNutrition(id) {
    this.db.prepare('DELETE FROM nutrition_logs WHERE id = ?').run(Number(id));
    this.scheduleSync();
  }

  /**
   * Update daily metrics. Each field carries its own last-edit time, and a write
   * with `updated_at` (ms) only changes a field it is newer than, so a replayed
   * offline-queue item cannot roll water (sent as a day total) back.
   * Legacy writes without `updated_at` may raise water or reset it to 0, never lower it.
   */
  upsertMetrics({ date, weight_kg, water_liters, steps, waist_cm, updated_at }) {
    const current = this.db.prepare('SELECT * FROM daily_metrics WHERE date = ?').get(date);
    const ts = Number(updated_at) || 0;
    const isLegacy = ts === 0;
    const accept = (provided, field) =>
      provided !== undefined && (isLegacy || ts > Number(current?.[`${field}_updated_at`] || 0));
    const toNullableNumber = (v) => (v === null || v === '' ? null : Number(v));

    const takeWeight = accept(weight_kg, 'weight');
    const takeSteps = accept(steps, 'steps');
    const takeWaist = accept(waist_cm, 'waist');
    let takeWater = accept(water_liters, 'water');
    if (takeWater && isLegacy) {
      const incoming = Number(water_liters) || 0;
      takeWater = incoming === 0 || incoming >= Number(current?.water_liters || 0);
    }

    const nextWeight = takeWeight ? toNullableNumber(weight_kg) : current?.weight_kg ?? null;
    const nextWater = takeWater ? Number(water_liters) || 0 : current?.water_liters ?? 0;
    const nextSteps = takeSteps ? Math.round(Number(steps) || 0) : current?.steps ?? 0;
    const nextWaist = takeWaist ? toNullableNumber(waist_cm) : current?.waist_cm ?? null;
    const stamp = (taken, field) => (taken && ts ? ts : Number(current?.[`${field}_updated_at`] || 0));

    this.db
      .prepare(
        `INSERT INTO daily_metrics
           (date, weight_kg, water_liters, steps, waist_cm,
            weight_updated_at, water_updated_at, steps_updated_at, waist_updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(date) DO UPDATE SET
           weight_kg = excluded.weight_kg,
           water_liters = excluded.water_liters,
           steps = excluded.steps,
           waist_cm = excluded.waist_cm,
           weight_updated_at = excluded.weight_updated_at,
           water_updated_at = excluded.water_updated_at,
           steps_updated_at = excluded.steps_updated_at,
           waist_updated_at = excluded.waist_updated_at`
      )
      .run(date, nextWeight, nextWater, nextSteps, nextWaist,
        stamp(takeWeight, 'weight'), stamp(takeWater, 'water'), stamp(takeSteps, 'steps'), stamp(takeWaist, 'waist'));

    this.scheduleSync();
    return {
      date,
      weight_kg: nextWeight,
      water_liters: nextWater,
      steps: nextSteps,
      waist_cm: nextWaist,
    };
  }

  getLatestWeightUpTo(dateStr) {
    const row = this.db
      .prepare(
        'SELECT weight_kg, date FROM daily_metrics WHERE weight_kg IS NOT NULL AND date <= ? ORDER BY date DESC LIMIT 1'
      )
      .get(dateStr);
    return row || null;
  }

  saveExerciseMedia(slug, mimeType, buffer) {
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO exercise_media (exercise_slug, mime_type, data, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(exercise_slug) DO UPDATE SET
           mime_type = excluded.mime_type,
           data = excluded.data,
           updated_at = excluded.updated_at`
      )
      .run(slug, mimeType, buffer, updatedAt);
    this.scheduleSync();
    return { slug, updatedAt };
  }

  deleteExerciseMedia(slug) {
    this.db.prepare('DELETE FROM exercise_media WHERE exercise_slug = ?').run(slug);
    this.scheduleSync();
  }

  savePosturePhoto({ date, view_type = 'side', mime_type, data, ai_summary = null }) {
    const createdAt = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO posture_photos (date, view_type, mime_type, data, ai_summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(date, view_type, mime_type, data, ai_summary, createdAt);
    this.scheduleSync();
    return { id: Number(res.lastInsertRowid), date, view_type, createdAt };
  }

  updatePosturePhotoSummary(id, ai_summary) {
    this.db
      .prepare('UPDATE posture_photos SET ai_summary = ? WHERE id = ?')
      .run(ai_summary, Number(id));
    this.scheduleSync();
  }

  getPosturePhoto(id) {
    return this.db
      .prepare('SELECT id, date, view_type, mime_type, data, ai_summary, created_at FROM posture_photos WHERE id = ?')
      .get(Number(id));
  }

  deletePosturePhoto(id) {
    this.db.prepare('DELETE FROM posture_photos WHERE id = ?').run(Number(id));
    this.scheduleSync();
  }

  getExerciseMedia(slug) {
    return this.db
      .prepare('SELECT mime_type, data, updated_at FROM exercise_media WHERE exercise_slug = ?')
      .get(slug);
  }

  upsertExerciseSetsForDay({ date, program_type, warmup_completed, notes_append, exercise_name, sets }) {
    const resolvedProgram = program_type || getPlanForDate(this.db, date).title;
    this.db.exec('BEGIN');
    try {
      let existing = this.db
        .prepare('SELECT * FROM workout_sessions WHERE date = ? ORDER BY id DESC LIMIT 1')
        .get(date);

      let sessionId;
      if (existing) {
        sessionId = Number(existing.id);
        const nextWarmup =
          warmup_completed !== undefined ? (warmup_completed ? 1 : 0) : existing.warmup_completed;
        const nextNotes = notes_append
          ? [existing.notes, notes_append].filter(Boolean).join(' | ')
          : existing.notes ?? '';
        const nowMs = Date.now();
        this.db
          .prepare(
            `UPDATE workout_sessions SET warmup_completed = ?, notes = ?,
               warmup_updated_at = CASE WHEN ? THEN ? ELSE warmup_updated_at END,
               notes_updated_at = CASE WHEN ? THEN ? ELSE notes_updated_at END
             WHERE id = ?`
          )
          .run(nextWarmup, nextNotes, warmup_completed !== undefined ? 1 : 0, nowMs,
            notes_append ? 1 : 0, nowMs, sessionId);
      } else {
        const res = this.db
          .prepare(
            'INSERT INTO workout_sessions (date, program_type, warmup_completed, notes) VALUES (?, ?, ?, ?)'
          )
          .run(date, resolvedProgram, warmup_completed ? 1 : 0, notes_append || '');
        sessionId = Number(res.lastInsertRowid);
      }

      if (exercise_name && Array.isArray(sets) && sets.length > 0) {
        this.db
          .prepare('DELETE FROM exercise_logs WHERE session_id = ? AND exercise_name = ?')
          .run(sessionId, exercise_name);

        const insertSet = this.db.prepare(`
          INSERT INTO exercise_logs
            (session_id, exercise_name, set_number, weight_kg, reps, duration_sec, completed, updated_at_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        // Stamp AI-coach writes so an older phone snapshot cannot overwrite them
        const nowMs = Date.now();
        sets.forEach((s, idx) => {
          insertSet.run(
            sessionId,
            exercise_name,
            idx + 1,
            s.weight_kg ?? null,
            s.reps ?? null,
            s.duration_sec ?? null,
            s.completed === false ? 0 : 1,
            nowMs
          );
        });
      }

      this.db.exec('COMMIT');
      this.scheduleSync();
      return { sessionId, program_type: resolvedProgram };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  queryWorkoutHistory({ days = 14, exercise_name } = {}) {
    const startDate = shiftDays(todayIso(), -Math.max(1, Math.min(90, Number(days) || 14)));
    if (exercise_name) {
      return this.db
        .prepare(
          `SELECT ws.date, ws.program_type, ws.notes, el.exercise_name, el.set_number, el.weight_kg, el.reps, el.duration_sec
           FROM exercise_logs el
           JOIN workout_sessions ws ON ws.id = el.session_id
           WHERE el.completed = 1 AND ws.date >= ? AND LOWER(el.exercise_name) LIKE LOWER(?)
           ORDER BY ws.date DESC, el.set_number ASC LIMIT 60`
        )
        .all(startDate, `%${exercise_name}%`);
    }
    return this.db
      .prepare(
        `SELECT ws.date, ws.program_type, ws.warmup_completed, ws.notes,
                el.exercise_name, el.set_number, el.weight_kg, el.reps, el.duration_sec
         FROM workout_sessions ws
         LEFT JOIN exercise_logs el ON el.session_id = ws.id AND el.completed = 1
         WHERE ws.date >= ?
         ORDER BY ws.date DESC, el.id ASC LIMIT 120`
      )
      .all(startDate);
  }

  getCoachMessages(limit = 40) {
    const rows = this.db
      .prepare(
        `SELECT id, role, content, model, actions_json, has_image, image_count, created_at
         FROM (SELECT * FROM coach_messages ORDER BY id DESC LIMIT ?)
         ORDER BY id ASC`
      )
      .all(Number(limit) || 40);
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      model: r.model,
      actions: r.actions_json ? JSON.parse(r.actions_json) : [],
      hasImage: Boolean(r.has_image),
      imageCount: Number(r.image_count) || (r.has_image ? 1 : 0),
      createdAt: r.created_at,
    }));
  }

  addCoachMessage({ role, content, model = null, actions = [], hasImage = false, imageCount = 0 }) {
    const createdAt = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO coach_messages (role, content, model, actions_json, has_image, image_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        role,
        content,
        model,
        actions.length ? JSON.stringify(actions) : null,
        hasImage ? 1 : 0,
        Number(imageCount) || 0,
        createdAt
      );
    this.scheduleSync();
    return {
      id: Number(res.lastInsertRowid),
      role,
      content,
      model,
      actions,
      hasImage,
      imageCount: Number(imageCount) || 0,
      createdAt,
    };
  }

  clearCoachMessages() {
    this.db.prepare('DELETE FROM coach_messages').run();
    this.scheduleSync();
  }

  countCoachRequestsSince(isoTimestamp) {
    const row = this.db
      .prepare("SELECT COUNT(*) as cnt FROM coach_messages WHERE role = 'user' AND created_at >= ?")
      .get(isoTimestamp);
    return Number(row?.cnt || 0);
  }

  getStats() {
    const sessions = this.db.prepare('SELECT COUNT(*) as c FROM workout_sessions').get().c;
    const sets = this.db.prepare('SELECT COUNT(*) as c FROM exercise_logs').get().c;
    const meals = this.db.prepare('SELECT COUNT(*) as c FROM nutrition_logs').get().c;
    const metrics = this.db.prepare('SELECT COUNT(*) as c FROM daily_metrics').get().c;
    let fileSizeBytes = 0;
    try {
      fileSizeBytes = fs.statSync(this.workingPath).size;
    } catch {
      fileSizeBytes = 0;
    }
    return {
      sessions,
      sets,
      meals,
      metrics,
      fileSizeBytes,
      dbPath: this.dbPath,
    };
  }

  createAtomicBackupBuffer() {
    const tmpFile = path.join(
      os.tmpdir(),
      `pocket-coach-backup-${crypto.randomUUID()}.sqlite`
    );
    const escaped = tmpFile.replace(/'/g, "''");
    try {
      this.db.exec(`VACUUM INTO '${escaped}'`);
      return fs.readFileSync(tmpFile);
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // ignore
      }
    }
  }

  restoreFromBuffer(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 100) {
      throw new Error('Geçersiz dosya boyutu: SQLite veritabanı dosyası bekleniyor.');
    }
    const header = buffer.subarray(0, 15).toString('utf8');
    if (header !== 'SQLite format 3') {
      throw new Error('Geçersiz dosya formatı: Yüklenen dosya bir SQLite veritabanı değil.');
    }

    const tmpValidate = path.join(
      os.tmpdir(),
      `pocket-coach-restore-${crypto.randomUUID()}.sqlite`
    );
    fs.writeFileSync(tmpValidate, buffer);

    try {
      // Validate schema inside candidate SQLite file
      const testDb = new DatabaseSync(tmpValidate);
      try {
        const tables = testDb
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((r) => r.name);
        for (const reqTable of REQUIRED_TABLES) {
          if (!tables.includes(reqTable)) {
            throw new Error(`Eksik tablo (${reqTable}): Bu yedek uygulamanın şemasına uygun değil.`);
          }
        }
      } finally {
        testDb.close();
      }

      // Close live DB, replace persistent & working DB files using writeFileSync (safe across tmpfs/mounts), and reopen
      this.dirty = false;
      if (this.syncTimer) {
        clearTimeout(this.syncTimer);
        this.syncTimer = null;
      }
      if (this.db) {
        try {
          this.db.close();
        } catch {
          // ignore
        }
        this.db = null;
      }
      const cleanBuf = fs.readFileSync(tmpValidate);
      if (fs.existsSync(this.persistentPath)) {
        try {
          fs.writeFileSync(`${this.persistentPath}.bak`, fs.readFileSync(this.persistentPath));
        } catch {
          // ignore backup sidecar error
        }
      }
      for (const base of new Set([this.persistentPath, this.workingPath])) {
        for (const suffix of ['-wal', '-shm', '-journal']) {
          const f = `${base}${suffix}`;
          if (fs.existsSync(f)) {
            fs.unlinkSync(f);
          }
        }
      }
      fs.writeFileSync(this.workingPath, cleanBuf);
      if (this.workingPath !== this.persistentPath) {
        fs.writeFileSync(this.persistentPath, cleanBuf);
      }
      this.open();
      this.dirty = Boolean(this.gcsSync);
      if (this.gcsSync) {
        this.scheduleSync();
      }
    } finally {
      try {
        fs.unlinkSync(tmpValidate);
      } catch {
        // ignore
      }
    }
  }
}
