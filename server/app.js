import { getLanguage, setLanguage } from './language.js';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { DbManager } from './db.js';
import { formatSingleDayBlock, formatWeekCoachExport } from './exportFormatter.js';
import { createAuthHandlers } from './auth.js';
import {
  PlanError,
  applyPlanChange,
  listTemplates,
  markChangeSeen,
  setTrainingContext,
  undoPlanChange,
} from './plan.js';
import {
  ALLOWED_COACH_MODELS,
  analyzePosturePhoto,
  runPlannerTurn,
  runWeeklyCheckin,
  runCoachTurn,
  runCoachTurnStream,
} from './coachAgent.js';
import { runWorkoutReview } from './workoutReview.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function todayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// The phone's local date (the server runs in UTC, the phone may be ahead or behind). Accepted
// only within a day of the server's date so a bad clock can't edit old plans.
function clientToday(req) {
  const t = req.query?.today || req.body?.today;
  const server = todayIso();
  if (typeof t !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return server;
  const diff = Math.abs(Date.parse(`${t}T00:00:00Z`) - Date.parse(`${server}T00:00:00Z`));
  return diff <= 86400000 ? t : server;
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

export function renameHtml(html, appName) {
  if (!appName) return html;
  const safe = escapeHtml(appName);
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${safe}</title>`)
    .replace(/(<meta name="apple-mobile-web-app-title" content=")[^"]*(")/, `$1${safe}$2`);
}

export function injectLang(html, lang) {
  return html.replace(/<html[^>]*>/, `<html lang="${lang}" data-lang="${lang}">`);
}

export function createApp({ dbPath, gcsSync } = {}) {
  const dbManager = new DbManager(dbPath, { gcsSync });
  const auth = createAuthHandlers();
  const app = express();

  app.set('trust proxy', 1);
  app.use(auth.securityHeaders);
  app.use(express.json({ limit: '14mb' })); // up to 4 coach photos per message

  // Prevent stale mobile browser / PWA HTTP caching on dynamic JSON API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Minimal Cloud Run readiness & healthcheck endpoint (no internal paths exposed)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  // Auth / PIN Lock routes
  app.get('/api/auth/status', auth.statusHandler);
  app.post('/api/auth/login', auth.loginHandler);
  app.post('/api/auth/logout', auth.logoutHandler);

  // Protect all remaining /api/* routes when APP_PIN is configured
  app.use('/api', auth.middleware);

  // Main day bundle (workout, progressive overload, nutrition, metrics)
  app.post('/api/settings/language', async (req, res) => {
    try {
      const language = setLanguage(dbManager.db, req.body?.language);
      await dbManager.persist();
      res.json({ ok: true, language });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/day', (req, res) => {
    try {
      const date = String(req.query.date || todayIso());
      const bundle = dbManager.getDayBundle(date, { today: clientToday(req) });
      res.json(bundle);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Adaptive plan ----
  const planError = (res, err) =>
    res.status(err instanceof PlanError ? 400 : 500).json({ error: err.message });

  app.get('/api/plan/templates', (_req, res) => {
    res.json({ templates: listTemplates(dbManager.db) });
  });

  // Manual pick: use another template for one day (or template_id null = back to the weekly default)
  app.post('/api/plan/day', async (req, res) => {
    try {
      const { date, template_id, op_id } = req.body || {};
      const today = clientToday(req);
      const tpl = template_id ? listTemplates(dbManager.db).find((t) => t.id === template_id) : null;
      if (template_id && !tpl) throw new PlanError('Bilinmeyen şablon.');
      applyPlanChange(dbManager.db, {
        actor: 'user',
        summary: tpl ? `${date}: ${tpl.title} seçildi` : `${date}: haftalık plana dönüldü`,
        opId: op_id,
        today,
        dayPlans: [tpl ? { date, templateId: tpl.id } : { date, items: null }],
      });
      dbManager.scheduleSync();
      await dbManager.persist();
      res.json({ ok: true, bundle: dbManager.getDayBundle(date, { today }) });
    } catch (err) {
      planError(res, err);
    }
  });

  app.post('/api/plan/context', async (req, res) => {
    try {
      const { start_date, end_date, location, equipment, note, op_id, date } = req.body || {};
      const today = clientToday(req);
      const result = setTrainingContext(dbManager.db, {
        start_date: start_date || today,
        end_date: end_date || null,
        location,
        equipment: Array.isArray(equipment) ? equipment : [],
        note,
        opId: op_id,
        today,
      });
      dbManager.scheduleSync();
      await dbManager.persist();
      res.json({ ok: true, rebuiltDays: result.rebuiltDays || [], bundle: dbManager.getDayBundle(date || today, { today }) });
    } catch (err) {
      planError(res, err);
    }
  });

  app.post('/api/plan/changes/:id/undo', async (req, res) => {
    try {
      const today = clientToday(req);
      undoPlanChange(dbManager.db, req.params.id, { today, opId: req.body?.op_id });
      dbManager.scheduleSync();
      await dbManager.persist();
      res.json({ ok: true, bundle: dbManager.getDayBundle(req.body?.date || today, { today }) });
    } catch (err) {
      planError(res, err);
    }
  });

  // Once per ISO week the planner reviews last week and adjusts the coming days.
  app.post('/api/plan/weekly-checkin', async (req, res) => {
    try {
      const today = clientToday(req);
      const out = await runWeeklyCheckin({ dbManager, today });
      if (out.ran) {
        dbManager.scheduleSync();
        await dbManager.persist();
      }
      res.json({ ok: true, ...out });
    } catch (err) {
      await dbManager.persist().catch(() => {});
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // After a workout: write the weights actually used back into the plan, then let the planner adjust the rest.
  app.post('/api/workout/:date/review', async (req, res) => {
    try {
      const today = clientToday(req);
      const date = String(req.params.date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ ok: false, error: 'bad date' });
      const out = await runWorkoutReview({
        dbManager,
        date,
        today,
        runPlanner: (task) => runPlannerTurn({ dbManager, task, activeDate: today, today }),
      });
      if (out.ran) {
        dbManager.scheduleSync();
        await dbManager.persist();
      }
      res.json({ ok: true, ...out });
    } catch (err) {
      await dbManager.persist().catch(() => {});
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/plan/changes/:id/seen', async (req, res) => {
    try {
      const today = clientToday(req);
      markChangeSeen(dbManager.db, req.params.id);
      dbManager.scheduleSync();
      await dbManager.persist();
      res.json({ ok: true, bundle: dbManager.getDayBundle(req.body?.date || today, { today }) });
    } catch (err) {
      planError(res, err);
    }
  });

  // Save workout session + sets (returns fresh bundle in 1 round-trip after durable persist)
  app.post('/api/workout', async (req, res) => {
    try {
      const body = req.body || {};
      const { date, program_type } = body;
      if (!date || !program_type) {
        return res.status(400).json({ error: 'date ve program_type zorunludur.' });
      }
      // Pass the edit timestamps through: saveWorkout uses them to ignore stale snapshots
      const result = dbManager.saveWorkout({
        date,
        program_type,
        warmup_completed: body.warmup_completed,
        warmup_updated_at: body.warmup_updated_at,
        notes: body.notes,
        notes_updated_at: body.notes_updated_at,
        exercise_updated_at: body.exercise_updated_at,
        sets: body.sets,
      });
      await dbManager.persist();
      const bundle = dbManager.getDayBundle(date, { today: clientToday(req) });
      res.json({ ok: true, ...result, bundle });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Add meal log (returns fresh bundle in 1 round-trip after durable persist)
  app.post('/api/nutrition', async (req, res) => {
    try {
      const { date, meal_name, calories, protein_g, carbs_g, fat_g, program, client_id } = req.body || {};
      if (!date || !meal_name) {
        return res.status(400).json({ error: 'date ve meal_name zorunludur.' });
      }
      const result = dbManager.addNutrition({
        date,
        meal_name,
        calories,
        protein_g,
        carbs_g,
        fat_g,
        client_id,
      });
      await dbManager.persist();
      const bundle = dbManager.getDayBundle(date, { today: clientToday(req) });
      res.json({ ok: true, ...result, bundle });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Delete meal log
  app.delete('/api/nutrition/:id', async (req, res) => {
    try {
      dbManager.deleteNutrition(req.params.id);
      await dbManager.persist();
      const date = req.query.date ? String(req.query.date) : undefined;
      const program = req.query.program ? String(req.query.program) : undefined;
      const bundle = date ? dbManager.getDayBundle(date, { today: clientToday(req) }) : undefined;
      res.json({ ok: true, bundle });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Upsert daily metrics (weight, water, steps, waist_cm)
  app.post('/api/metrics', async (req, res) => {
    try {
      const { date, weight_kg, water_liters, steps, waist_cm, program } = req.body || {};
      if (!date) {
        return res.status(400).json({ error: 'date zorunludur.' });
      }
      const metrics = dbManager.upsertMetrics({
        date,
        weight_kg,
        water_liters,
        steps,
        waist_cm,
        updated_at: req.body?.updated_at, // edit time on the phone; stale replays are ignored
      });
      await dbManager.persist();
      const bundle = dbManager.getDayBundle(date, { today: clientToday(req) });
      res.json({ ok: true, metrics, bundle });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Posture Photo Check-ins & Gemini 4 Neon Posture Comparison
  app.post('/api/posture', async (req, res) => {
    try {
      const { date, view_type = 'side', imageDataUrl, program } = req.body || {};
      if (!date || !imageDataUrl) {
        return res.status(400).json({ error: 'date ve imageDataUrl zorunludur.' });
      }
      const match = String(imageDataUrl).match(/^data:([^;]+);base64,(.+)$/);
      if (!match) {
        return res.status(400).json({ error: 'Geçersiz görsel formatı.' });
      }
      const buffer = Buffer.from(match[2], 'base64');
      const saved = dbManager.savePosturePhoto({
        date,
        view_type,
        mime_type: match[1],
        data: buffer,
      });
      await dbManager.persist();
      const bundle = dbManager.getDayBundle(date, { today: clientToday(req) });
      res.json({ ok: true, photo: saved, bundle });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/posture/:id/image', (req, res) => {
    const photo = dbManager.getPosturePhoto(req.params.id);
    if (!photo) return res.status(404).end();
    res.setHeader('Content-Type', photo.mime_type);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(Buffer.from(photo.data));
  });

  app.delete('/api/posture/:id', async (req, res) => {
    try {
      dbManager.deletePosturePhoto(req.params.id);
      await dbManager.persist();
      const date = req.query.date ? String(req.query.date) : undefined;
      const bundle = date ? dbManager.getDayBundle(date, { today: clientToday(req) }) : undefined;
      res.json({ ok: true, bundle });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/posture/:id/analyze', async (req, res) => {
    try {
      const { compareWithId, date } = req.body || {};
      const result = await analyzePosturePhoto({
        dbManager,
        photoId: Number(req.params.id),
        compareWithId: compareWithId ? Number(compareWithId) : undefined,
      });
      await dbManager.persist();
      const bundle = date ? dbManager.getDayBundle(date, { today: clientToday(req) }) : undefined;
      res.json({ ok: true, ...result, bundle });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // AI Coach endpoints (SQLite-backed chat + Gemini tool-calling via Vertex AI, service-account auth only)
  app.get('/api/coach/messages', async (_req, res) => {
    res.json({
      models: ALLOWED_COACH_MODELS,
      messages: dbManager.getCoachMessages(50),
    });
  });

  app.delete('/api/coach/messages', async (_req, res) => {
    try {
      dbManager.clearCoachMessages();
      await dbManager.persist();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/coach/chat', async (req, res) => {
    try {
      const { message, model, date, imageDataUrl, imageDataUrls } = req.body || {};
      const assistantMessage = await runCoachTurn({
        dbManager,
        model,
        message,
        activeDate: date || todayIso(),
        today: clientToday(req),
        imageDataUrl,
        imageDataUrls,
      });
      await dbManager.persist();
      res.json({ ok: true, message: assistantMessage });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Streaming SSE AI Coach endpoint for real-time token & tool updates
  app.post('/api/coach/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (res.flushHeaders) res.flushHeaders();

    const sendEvent = (event, payload) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    // A planner (Neon) turn can be silent for 1-2 minutes; keep the stream alive.
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
    res.on('close', () => clearInterval(heartbeat));

    try {
      const { message, model, date, imageDataUrl, imageDataUrls } = req.body || {};
      await runCoachTurnStream({
        dbManager,
        model,
        message,
        activeDate: date || todayIso(),
        today: clientToday(req),
        imageDataUrl,
        imageDataUrls,
        onEvent: sendEvent,
      });
      await dbManager.persist();
      clearInterval(heartbeat);
      res.end();
    } catch (err) {
      await dbManager.persist().catch(() => {});
      clearInterval(heartbeat);
      sendEvent('error', { error: err.message });
      res.end();
    }
  });

  // Export Option 1: Gemini Web Coach Standard Format ([FITNESS_COACH_SYNC])
  app.get('/api/export/coach', (req, res) => {
    try {
      const date = String(req.query.date || todayIso());
      const range = String(req.query.range || 'day');
      const markdown =
        range === 'week'
          ? formatWeekCoachExport(dbManager, date, getLanguage(dbManager.db))
          : formatSingleDayBlock(dbManager, date, true, getLanguage(dbManager.db));
      res.json({ date, range, markdown });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Export Option 2: Direct SQLite Database File Download (.sqlite)
  app.get('/api/backup/sqlite', (_req, res) => {
    try {
      const buffer = dbManager.createAtomicBackupBuffer();
      const filename = `pocket-coach-backup-${todayIso()}.sqlite`;
      res.setHeader('Content-Type', 'application/vnd.sqlite3');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Backup Stats
  app.get('/api/backup/stats', (_req, res) => {
    res.json(dbManager.getStats());
  });

  // Restore SQLite Database File Upload (.sqlite)
  app.post(
    '/api/backup/restore',
    express.raw({ type: '*/*', limit: '50mb' }),
    async (req, res) => {
      try {
        dbManager.restoreFromBuffer(req.body);
        await dbManager.persist();
        res.json({ ok: true, stats: dbManager.getStats() });
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    }
  );

  // Serve custom exercise GIF/image stored inside SQLite
  app.get('/api/exercises/:slug/media', (req, res) => {
    const media = dbManager.getExerciseMedia(req.params.slug);
    if (!media) {
      return res.status(404).end();
    }
    res.setHeader('Content-Type', media.mime_type);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(media.data));
  });

  // Upload custom exercise GIF/image into SQLite
  app.post(
    '/api/exercises/:slug/media',
    express.raw({ type: ['image/*'], limit: '8mb' }),
    async (req, res) => {
      try {
        const mimeType = req.headers['content-type'] || 'image/gif';
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: 'Görsel verisi boş.' });
        }
        const saved = dbManager.saveExerciseMedia(req.params.slug, mimeType, req.body);
        await dbManager.persist();
        res.json({
          ok: true,
          url: `/api/exercises/${encodeURIComponent(saved.slug)}/media?v=${encodeURIComponent(saved.updatedAt)}`,
        });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  app.delete('/api/exercises/:slug/media', async (req, res) => {
    try {
      dbManager.deleteExerciseMedia(req.params.slug);
      await dbManager.persist();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Serve public static assets (GIFs, icons, manifest)
  const publicDir = path.join(PROJECT_ROOT, 'public');
  // The service worker must never be served from HTTP cache, or app updates stall
  app.get('/sw.js', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache');
    next();
  });
  // APP_NAME (optional) renames the app per install: tab title, lock screen,
  // home-screen name. The defaults in index.html and the manifest are used as-is otherwise.
  const appName = (process.env.APP_NAME || '').trim();
  const manifestFile = path.join(publicDir, 'manifest.webmanifest');
  if (appName && fs.existsSync(manifestFile)) {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    manifest.name = appName;
    manifest.short_name = appName;
    const body = JSON.stringify(manifest, null, 2);
    app.get('/manifest.webmanifest', (_req, res) => {
      res.type('application/manifest+json').setHeader('Cache-Control', 'no-cache');
      res.send(body);
    });
  }
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir, { maxAge: '7d' }));
  }

  // Serve built Vite SPA in production (single container on GCP Cloud Run)
  const distDir = path.join(PROJECT_ROOT, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  if (fs.existsSync(distIndex)) {
    const html = renameHtml(fs.readFileSync(distIndex, 'utf8'), appName);
    const sendIndex = (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(injectLang(html, getLanguage(dbManager.db)));
    };
    app.get('/', sendIndex);
    app.use(express.static(distDir, { index: false }));
    app.get(/^(?!\/api\/).*/, sendIndex);
  }

  return { app, dbManager };
}
