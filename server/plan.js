// Database-backed training plan: exercise catalog, weekly templates, per-date
// plans, training context (gym/home/travel) and a change log with undo.
// See docs/superpowers/specs/2026-11-30-adaptive-training-plan-design.md
import { PROGRAMS, WARMUP_EXERCISES, WEEKLY_SCHEDULE } from '../shared/programData.js';
import { ALL_EQUIPMENT, EXERCISE_META, HOME_EXERCISES } from '../shared/exerciseCatalog.js';
import { getLanguage } from './language.js';
import { st } from './i18n.js';

// Fields that describe HOW MUCH / HOW on a given day (vary per plan item);
// everything else about an exercise lives once in the catalog.
export const PRESCRIPTION_KEYS = [
  'sets',
  'targetText',
  'defaultWeight',
  'defaultReps',
  'repTargetTop',
  'defaultDurationSec',
  'restSec',
  'nextGoal',
  'executionNote',
  'executionBadge',
  'sideLabels',
  'executionType',
];

export const TEMPLATE_IDS = {
  'Full Body A': { id: 'full-body-a', kind: 'strength' },
  'Full Body B': { id: 'full-body-b', kind: 'strength' },
  'Kardiyo + Mobilite': { id: 'cardio-mobility', kind: 'cardio' },
  'Aktif Dinlenme': { id: 'active-rest', kind: 'mobility' },
  'Tam Dinlenme': { id: 'full-rest', kind: 'rest' },
};

export const LOCATIONS = ['gym', 'home', 'travel'];

export class PlanError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PlanError';
  }
}

const json = (v) => JSON.stringify(v);
const parse = (s, fallback) => {
  if (s === null || s === undefined) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDate(s) {
  return typeof s === 'string' && DATE_RE.test(s);
}
export function weekdayOf(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function ensurePlanSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS exercise_catalog (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    equipment TEXT NOT NULL,
    tags TEXT NOT NULL,
    data TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'seed',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plan_templates (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    has_warmup INTEGER NOT NULL DEFAULT 0,
    rest_seconds_default INTEGER NOT NULL DEFAULT 60,
    items TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS weekly_schedule (
    weekday INTEGER PRIMARY KEY,
    template_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS day_plans (
    date TEXT PRIMARY KEY,
    template_id TEXT,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    has_warmup INTEGER NOT NULL DEFAULT 0,
    rest_seconds_default INTEGER NOT NULL DEFAULT 60,
    items TEXT NOT NULL,
    source TEXT NOT NULL,
    reason TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS training_context (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    start_date TEXT NOT NULL,
    end_date TEXT,
    location TEXT NOT NULL,
    equipment TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS plan_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    actor TEXT NOT NULL,
    model TEXT,
    summary TEXT NOT NULL,
    reason TEXT,
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    op_id TEXT,
    undone_at TEXT,
    seen_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plan_changes_op_id ON plan_changes(op_id) WHERE op_id IS NOT NULL;
`);
}

function stripPrescription(ex) {
  const data = {};
  for (const [k, v] of Object.entries(ex)) {
    if (!PRESCRIPTION_KEYS.includes(k) && k !== 'meta') data[k] = v;
  }
  return data;
}

// Plan item = slug + every field that differs from the catalog entry, so that
// hydrating it gives back exactly the original exercise object.
export function itemFromExercise(ex, catalogData) {
  const item = { slug: ex.slug };
  const omit = [];
  for (const [k, v] of Object.entries(ex)) {
    if (k === 'slug' || k === 'meta') continue;
    if (!same(catalogData[k], v)) item[k] = v;
  }
  for (const k of Object.keys(catalogData)) {
    if (!(k in ex)) omit.push(k);
  }
  if (omit.length) item._omit = omit;
  return item;
}

export function hydrateItem(item, catalogData) {
  const out = { ...catalogData, ...item };
  for (const k of item._omit || []) delete out[k];
  delete out._omit;
  return out;
}

function warmupAsExercise(w) {
  return {
    slug: w.slug,
    name: w.name,
    englishName: w.englishName,
    sets: 2,
    targetText: w.prescription,
    mode: 'weight_reps',
    executionType: w.executionType || 'bilateral',
    defaultWeight: 0,
    defaultReps: 15,
    repTargetTop: 15,
    restSec: 45,
    cue: w.cue,
    postureTag: w.postureTag,
    defaultGif: w.defaultGif,
  };
}

export function seedPlanIfEmpty(db) {
  const have = db.prepare('SELECT COUNT(*) AS n FROM exercise_catalog').get().n;
  const now = new Date().toISOString();
  const insertCat = db.prepare(
    `INSERT OR IGNORE INTO exercise_catalog (slug, name, equipment, tags, data, source, created_at)
     VALUES (?, ?, ?, ?, ?, 'seed', ?)`
  );
  if (have === 0) {
    const catalog = new Map();
    for (const prog of Object.values(PROGRAMS)) {
      for (const ex of prog.exercises) {
        if (!catalog.has(ex.slug)) catalog.set(ex.slug, stripPrescription(ex));
      }
    }
    for (const w of WARMUP_EXERCISES) {
      if (!catalog.has(w.slug)) catalog.set(w.slug, stripPrescription(warmupAsExercise(w)));
    }
    for (const [slug, data] of catalog) {
      const meta = EXERCISE_META[slug] || { equipment: ['bodyweight'], tags: [] };
      insertCat.run(slug, data.name, json(meta.equipment), json(meta.tags), json(data), now);
    }
    for (const ex of HOME_EXERCISES) {
      insertCat.run(ex.slug, ex.name, json(ex.meta.equipment), json(ex.meta.tags), json(stripPrescription(ex)), now);
    }
  }

  const haveTemplates = db.prepare('SELECT COUNT(*) AS n FROM plan_templates').get().n;
  if (haveTemplates === 0) {
    const insertTpl = db.prepare(
      `INSERT INTO plan_templates (id, title, subtitle, kind, has_warmup, rest_seconds_default, items)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const [key, prog] of Object.entries(PROGRAMS)) {
      const meta = TEMPLATE_IDS[key];
      const items = prog.exercises.map((ex) => itemFromExercise(ex, getCatalogData(db, ex.slug)));
      insertTpl.run(
        meta.id,
        key,
        prog.subtitle || '',
        meta.kind,
        prog.hasWarmup ? 1 : 0,
        prog.restSecondsDefault || 60,
        json(items)
      );
    }
  }
  const haveWeekly = db.prepare('SELECT COUNT(*) AS n FROM weekly_schedule').get().n;
  if (haveWeekly === 0) {
    const ins = db.prepare('INSERT INTO weekly_schedule (weekday, template_id) VALUES (?, ?)');
    for (const day of WEEKLY_SCHEDULE) ins.run(day.dayIndex, TEMPLATE_IDS[day.programType].id);
  }
}

/**
 * Built-in animations change over time (a better-matching GIF, a new cache version, a
 * home move that gained one). The catalog is seeded once, so carry the code's defaultGif
 * into existing rows. Only built-in /gifs/ paths are replaced; anything else is left alone.
 */
export function syncCatalogMedia(db) {
  const wanted = new Map();
  for (const prog of Object.values(PROGRAMS)) for (const ex of prog.exercises) if (ex.defaultGif) wanted.set(ex.slug, ex.defaultGif);
  for (const w of WARMUP_EXERCISES) if (w.defaultGif) wanted.set(w.slug, w.defaultGif);
  for (const ex of HOME_EXERCISES) if (ex.defaultGif) wanted.set(ex.slug, ex.defaultGif);
  const update = db.prepare('UPDATE exercise_catalog SET data = ? WHERE slug = ?');
  for (const [slug, gif] of wanted) {
    const data = getCatalogData(db, slug);
    if (!data || data.defaultGif === gif) continue;
    if (data.defaultGif && !String(data.defaultGif).startsWith('/gifs/')) continue;
    update.run(json({ ...data, defaultGif: gif }), slug);
  }
}

function getCatalogData(db, slug) {
  const row = db.prepare('SELECT data FROM exercise_catalog WHERE slug = ?').get(slug);
  return row ? parse(row.data, {}) : null;
}

export function getCatalog(db) {
  return db
    .prepare('SELECT slug, name, equipment, tags, source FROM exercise_catalog ORDER BY slug')
    .all()
    .map((r) => ({ slug: r.slug, name: r.name, equipment: parse(r.equipment, []), tags: parse(r.tags, []), source: r.source }));
}

function catalogMap(db) {
  const map = new Map();
  for (const r of db.prepare('SELECT slug, name, equipment, tags, data FROM exercise_catalog').all()) {
    map.set(r.slug, {
      slug: r.slug,
      name: r.name,
      equipment: parse(r.equipment, []),
      tags: parse(r.tags, []),
      data: parse(r.data, {}),
    });
  }
  return map;
}

export function listTemplates(db) {
  return db
    .prepare('SELECT id, title, subtitle, kind FROM plan_templates ORDER BY rowid')
    .all()
    .map((r) => ({ ...r }));
}

function templateRow(db, id) {
  return db.prepare('SELECT * FROM plan_templates WHERE id = ?').get(id);
}

function rawPlanForDate(db, date) {
  const dp = db.prepare('SELECT * FROM day_plans WHERE date = ?').get(date);
  if (dp) {
    return {
      templateId: dp.template_id,
      title: dp.title,
      subtitle: dp.subtitle,
      kind: dp.kind,
      hasWarmup: Boolean(dp.has_warmup),
      restSecondsDefault: dp.rest_seconds_default,
      items: parse(dp.items, []),
      source: dp.source,
      reason: dp.reason,
    };
  }
  const ws = db.prepare('SELECT template_id FROM weekly_schedule WHERE weekday = ?').get(weekdayOf(date));
  const tpl = ws && templateRow(db, ws.template_id);
  if (!tpl) {
    return { templateId: null, title: 'Dinlenme', subtitle: '', kind: 'rest', hasWarmup: false, restSecondsDefault: 60, items: [], source: 'template' };
  }
  return {
    templateId: tpl.id,
    title: tpl.title,
    subtitle: tpl.subtitle,
    kind: tpl.kind,
    hasWarmup: Boolean(tpl.has_warmup),
    restSecondsDefault: tpl.rest_seconds_default,
    items: parse(tpl.items, []),
    source: 'template',
  };
}

export function getPlanForDate(db, date, { loggedTitle } = {}) {
  let raw = rawPlanForDate(db, date);
  // A day logged under another template (and not re-planned since) shows that template.
  if (loggedTitle && raw.source === 'template' && raw.title !== loggedTitle) {
    const tpl = db.prepare('SELECT * FROM plan_templates WHERE title = ?').get(loggedTitle);
    if (tpl) {
      raw = {
        templateId: tpl.id,
        title: tpl.title,
        subtitle: tpl.subtitle,
        kind: tpl.kind,
        hasWarmup: Boolean(tpl.has_warmup),
        restSecondsDefault: tpl.rest_seconds_default,
        items: parse(tpl.items, []),
        source: 'logged',
      };
    }
  }
  const cat = catalogMap(db);
  const exercises = raw.items
    .filter((it) => cat.has(it.slug))
    .map((it) => hydrateItem(it, cat.get(it.slug).data));
  const day = WEEKLY_SCHEDULE[weekdayOf(date)];
  return {
    date,
    templateId: raw.templateId,
    title: raw.title,
    subtitle: raw.subtitle,
    kind: raw.kind,
    hasWarmup: raw.hasWarmup,
    restSecondsDefault: raw.restSecondsDefault,
    exercises,
    source: raw.source,
    reason: raw.reason || null,
    dayName: day.dayName,
    shortName: day.shortName,
  };
}

export function getWeek(db, fromDate, days = 7) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(fromDate, i);
    const raw = rawPlanForDate(db, date);
    const day = WEEKLY_SCHEDULE[weekdayOf(date)];
    out.push({
      date,
      title: raw.title,
      subtitle: raw.subtitle,
      kind: raw.kind,
      dayName: day.dayName,
      shortName: day.shortName,
      changed: raw.source !== 'template',
    });
  }
  return out;
}

// ---------- training context ----------

export function getContextForDate(db, date) {
  const row = db
    .prepare(
      `SELECT * FROM training_context
       WHERE start_date <= ? AND (end_date IS NULL OR end_date >= ?)
       ORDER BY id DESC LIMIT 1`
    )
    .get(date, date);
  if (!row) return { location: 'gym', equipment: [...ALL_EQUIPMENT], note: null, start_date: null, end_date: null };
  return {
    id: row.id,
    location: row.location,
    equipment: parse(row.equipment, ['bodyweight']),
    note: row.note,
    start_date: row.start_date,
    end_date: row.end_date,
  };
}

function normalizeEquipment(list) {
  const set = new Set((Array.isArray(list) ? list : []).filter((e) => ALL_EQUIPMENT.includes(e)));
  set.add('bodyweight');
  return ALL_EQUIPMENT.filter((e) => set.has(e));
}

// Replace items that need unavailable equipment with the available catalog
// exercise sharing the most tags; keep sets/rest. Drop the item if nothing fits.
export function substituteItems(db, items, equipment) {
  const avail = new Set(normalizeEquipment(equipment));
  const cat = catalogMap(db);
  const fits = (entry) => entry.equipment.every((e) => avail.has(e));
  const used = new Set(items.map((i) => i.slug));
  const out = [];
  for (const item of items) {
    const entry = cat.get(item.slug);
    if (!entry || fits(entry)) {
      out.push(item);
      continue;
    }
    let best = null;
    let bestScore = 0;
    for (const cand of [...cat.values()].sort((a, b) => a.slug.localeCompare(b.slug))) {
      if (!fits(cand) || used.has(cand.slug)) continue;
      const score = cand.tags.filter((t) => entry.tags.includes(t)).length;
      if (score > bestScore) {
        best = cand;
        bestScore = score;
      }
    }
    if (!best) continue;
    used.add(best.slug);
    // Keep the day's volume (sets, rest); take how-to text and defaults from the substitute.
    const sub = { slug: best.slug };
    if (item.sets !== undefined) sub.sets = item.sets;
    if (item.restSec !== undefined) sub.restSec = item.restSec;
    out.push(sub);
  }
  return out;
}

// ---------- changes ----------

function snapshotDay(db, date) {
  const r = db.prepare('SELECT * FROM day_plans WHERE date = ?').get(date);
  return r ? { ...r } : null;
}
function snapshotWeekday(db, weekday) {
  const r = db.prepare('SELECT * FROM weekly_schedule WHERE weekday = ?').get(weekday);
  return r ? { ...r } : null;
}

function writeDayRow(db, date, row) {
  if (row === null) {
    db.prepare('DELETE FROM day_plans WHERE date = ?').run(date);
    return;
  }
  db.prepare(
    `INSERT INTO day_plans (date, template_id, title, subtitle, kind, has_warmup, rest_seconds_default, items, source, reason, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET template_id=excluded.template_id, title=excluded.title, subtitle=excluded.subtitle,
       kind=excluded.kind, has_warmup=excluded.has_warmup, rest_seconds_default=excluded.rest_seconds_default,
       items=excluded.items, source=excluded.source, reason=excluded.reason, updated_at=excluded.updated_at`
  ).run(
    date,
    row.template_id ?? null,
    row.title,
    row.subtitle ?? '',
    row.kind,
    row.has_warmup ? 1 : 0,
    row.rest_seconds_default ?? 60,
    typeof row.items === 'string' ? row.items : json(row.items),
    row.source,
    row.reason ?? null,
    row.updated_at || new Date().toISOString()
  );
}

function validateItems(db, items) {
  if (!Array.isArray(items)) throw new PlanError('items bir liste olmalı.');
  const cat = catalogMap(db);
  for (const it of items) {
    if (!it || typeof it.slug !== 'string' || !cat.has(it.slug)) {
      throw new PlanError(`Bilinmeyen egzersiz: ${it?.slug}`);
    }
  }
}

function buildDayRow(db, spec, actor, reason) {
  if (spec.items === null) return null; // back to the weekly template
  if (spec.templateId) {
    const tpl = templateRow(db, spec.templateId);
    if (!tpl) throw new PlanError(`Bilinmeyen şablon: ${spec.templateId}`);
    return {
      template_id: tpl.id,
      title: tpl.title,
      subtitle: tpl.subtitle,
      kind: tpl.kind,
      has_warmup: tpl.has_warmup,
      rest_seconds_default: tpl.rest_seconds_default,
      items: tpl.items,
      source: actor,
      reason,
    };
  }
  validateItems(db, spec.items);
  return {
    template_id: spec.basedOnTemplate || null,
    title: String(spec.title || 'Antrenman').slice(0, 80),
    subtitle: String(spec.subtitle || '').slice(0, 160),
    kind: ['strength', 'cardio', 'mobility', 'rest'].includes(spec.kind) ? spec.kind : 'strength',
    has_warmup: spec.hasWarmup ? 1 : 0,
    rest_seconds_default: Number(spec.restSecondsDefault) || 60,
    items: spec.items,
    source: spec.source || actor,
    reason,
  };
}

/**
 * Apply plan edits atomically and record them so they can be undone.
 * dayPlans: [{date, templateId} | {date, title, subtitle, kind, hasWarmup, restSecondsDefault, items} | {date, items: null}]
 * weekly:   [{weekday, templateId}]
 * contexts: [{start_date, end_date, location, equipment, note}]
 */
export function applyPlanChange(
  db,
  { actor, model = null, summary, reason = null, opId = null, today, dayPlans = [], weekly = [], contexts = [] }
) {
  if (!isIsoDate(today)) throw new PlanError('today gerekli.');
  if (opId) {
    const dup = db.prepare('SELECT id FROM plan_changes WHERE op_id = ?').get(String(opId).slice(0, 80));
    if (dup) return { changeId: dup.id, duplicate: true };
  }
  for (const d of dayPlans) {
    if (!isIsoDate(d.date)) throw new PlanError(`Geçersiz tarih: ${d.date}`);
    if (d.date < today) throw new PlanError(`Geçmiş günün planı değiştirilemez: ${d.date}`);
  }
  for (const w of weekly) {
    if (!(Number.isInteger(w.weekday) && w.weekday >= 0 && w.weekday <= 6)) throw new PlanError('Geçersiz gün.');
    if (!templateRow(db, w.templateId)) throw new PlanError(`Bilinmeyen şablon: ${w.templateId}`);
  }
  for (const c of contexts) {
    if (!isIsoDate(c.start_date)) throw new PlanError('start_date gerekli.');
    if (c.end_date && (!isIsoDate(c.end_date) || c.end_date < c.start_date)) throw new PlanError('Geçersiz end_date.');
    if (!LOCATIONS.includes(c.location)) throw new PlanError('location gym, home veya travel olmalı.');
  }

  const before = { days: {}, weekly: {}, contexts: [] };
  const after = { days: {}, weekly: {}, contexts: [] };
  db.exec('BEGIN');
  try {
    for (const d of dayPlans) {
      if (!(d.date in before.days)) before.days[d.date] = snapshotDay(db, d.date);
      writeDayRow(db, d.date, buildDayRow(db, d, actor, reason));
      after.days[d.date] = snapshotDay(db, d.date);
    }
    for (const w of weekly) {
      if (!(w.weekday in before.weekly)) before.weekly[w.weekday] = snapshotWeekday(db, w.weekday);
      db.prepare(
        'INSERT INTO weekly_schedule (weekday, template_id) VALUES (?, ?) ON CONFLICT(weekday) DO UPDATE SET template_id = excluded.template_id'
      ).run(w.weekday, w.templateId);
      after.weekly[w.weekday] = snapshotWeekday(db, w.weekday);
    }
    for (const c of contexts) {
      const res = db
        .prepare(
          'INSERT INTO training_context (start_date, end_date, location, equipment, note, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(c.start_date, c.end_date || null, c.location, json(normalizeEquipment(c.equipment)), c.note || null, new Date().toISOString());
      after.contexts.push(Number(res.lastInsertRowid));
    }
    const res = db
      .prepare(
        `INSERT INTO plan_changes (created_at, actor, model, summary, reason, before, after, op_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        new Date().toISOString(),
        actor,
        model,
        String(summary || 'Plan güncellendi').slice(0, 300),
        reason,
        json(before),
        json(after),
        opId ? String(opId).slice(0, 80) : null
      );
    db.exec('COMMIT');
    return { changeId: Number(res.lastInsertRowid), duplicate: false };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const TARGET_FIELDS = {
  weight_kg: 'defaultWeight',
  reps: 'defaultReps',
  rep_top: 'repTargetTop',
  duration_sec: 'defaultDurationSec',
  sets: 'sets',
  note: 'nextGoal',
};

function patchItems(items, slug, patch) {
  let touched = false;
  const out = items.map((it) => {
    if (it.slug !== slug) return it;
    touched = true;
    return { ...it, ...patch };
  });
  return touched ? out : null;
}

function targetPatch(p) {
  const patch = {};
  for (const [k, field] of Object.entries(TARGET_FIELDS)) {
    if (p[k] === undefined || p[k] === null) continue;
    if (k === 'note') patch[field] = String(p[k]).slice(0, 120);
    else if (k === 'sets') patch[field] = Math.max(1, Math.min(10, Math.round(Number(p[k])) || 1));
    else if (Number.isFinite(Number(p[k])) && Number(p[k]) >= 0) patch[field] = Number(p[k]);
  }
  return patch;
}

/**
 * Persistently change the prescription (weight, reps, sets, note) of exercises
 * in the weekly templates and in already-planned future days. Undoable.
 * patches: [{ slug, template_id?, weight_kg?, reps?, rep_top?, duration_sec?, sets?, note? }]
 * Without template_id a patch applies to every template that contains the slug.
 */
export function patchExerciseTargets(db, { actor, model = null, summary, reason = null, today, patches = [] }) {
  if (!isIsoDate(today)) throw new PlanError('today gerekli.');
  const cat = catalogMap(db);
  const before = { days: {}, weekly: {}, contexts: [], templates: {} };
  const after = { days: {}, weekly: {}, contexts: [], templates: {} };
  const applied = [];
  db.exec('BEGIN');
  try {
    for (const p of patches) {
      if (!p || !cat.has(p.slug)) throw new PlanError(`Bilinmeyen egzersiz: ${p?.slug}`);
      const patch = targetPatch(p);
      if (!Object.keys(patch).length) continue;
      const tpls = p.template_id
        ? [templateRow(db, p.template_id)].filter(Boolean)
        : db.prepare('SELECT * FROM plan_templates').all();
      if (p.template_id && !tpls.length) throw new PlanError(`Bilinmeyen şablon: ${p.template_id}`);
      for (const t of tpls) {
        const next = patchItems(parse(t.items, []), p.slug, patch);
        if (!next) continue;
        if (!(t.id in before.templates)) before.templates[t.id] = { ...templateRow(db, t.id) };
        db.prepare('UPDATE plan_templates SET items = ? WHERE id = ?').run(json(next), t.id);
        after.templates[t.id] = { ...templateRow(db, t.id) };
        applied.push({ slug: p.slug, where: t.id });
      }
      // Future days already written out (copied items) get the same change.
      const days = db.prepare('SELECT * FROM day_plans WHERE date >= ?').all(today);
      for (const d of days) {
        if (p.template_id && d.template_id !== p.template_id) continue;
        const next = patchItems(parse(d.items, []), p.slug, patch);
        if (!next) continue;
        if (!(d.date in before.days)) before.days[d.date] = snapshotDay(db, d.date);
        db.prepare('UPDATE day_plans SET items = ?, updated_at = ? WHERE date = ?').run(json(next), new Date().toISOString(), d.date);
        after.days[d.date] = snapshotDay(db, d.date);
        applied.push({ slug: p.slug, where: d.date });
      }
    }
    if (!applied.length) {
      db.exec('ROLLBACK');
      return { changeId: null, applied };
    }
    const res = db
      .prepare(
        `INSERT INTO plan_changes (created_at, actor, model, summary, reason, before, after, op_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(new Date().toISOString(), actor, model, String(summary || 'Hedefler güncellendi').slice(0, 300), reason, json(before), json(after));
    db.exec('COMMIT');
    return { changeId: Number(res.lastInsertRowid), applied };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Restore what a change replaced. Recorded as a new change; past dates are left alone. */
export function undoPlanChange(db, changeId, { today, opId = null } = {}) {
  const ch = db.prepare('SELECT * FROM plan_changes WHERE id = ?').get(Number(changeId));
  if (!ch) throw new PlanError('Değişiklik bulunamadı.');
  if (opId) {
    const dup = db.prepare('SELECT id FROM plan_changes WHERE op_id = ?').get(String(opId).slice(0, 80));
    if (dup) return { changeId: dup.id, duplicate: true };
  }
  if (ch.undone_at) return { changeId: ch.id, duplicate: true };
  const before = parse(ch.before, { days: {}, weekly: {}, contexts: [] });
  const after = parse(ch.after, { days: {}, weekly: {}, contexts: [] });
  const prevDays = {};
  const prevWeekly = {};
  db.exec('BEGIN');
  try {
    for (const [date, row] of Object.entries(before.days || {})) {
      if (date < today) continue;
      prevDays[date] = snapshotDay(db, date);
      writeDayRow(db, date, row);
    }
    for (const [weekday, row] of Object.entries(before.weekly || {})) {
      prevWeekly[weekday] = snapshotWeekday(db, Number(weekday));
      if (row) {
        db.prepare('UPDATE weekly_schedule SET template_id = ? WHERE weekday = ?').run(row.template_id, Number(weekday));
      }
    }
    for (const id of after.contexts || []) {
      db.prepare('DELETE FROM training_context WHERE id = ?').run(id);
    }
    const prevTemplates = {};
    for (const [id, row] of Object.entries(before.templates || {})) {
      if (!row) continue;
      prevTemplates[id] = { ...templateRow(db, id) };
      db.prepare('UPDATE plan_templates SET items = ? WHERE id = ?').run(row.items, id);
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE plan_changes SET undone_at = ?, seen_at = COALESCE(seen_at, ?) WHERE id = ?').run(now, now, ch.id);
    const res = db
      .prepare(
        `INSERT INTO plan_changes (created_at, actor, model, summary, reason, before, after, op_id, seen_at)
         VALUES (?, 'user', NULL, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        now,
        `Geri alındı: ${ch.summary}`.slice(0, 300),
        `undo #${ch.id}`,
        json({ days: prevDays, weekly: prevWeekly, contexts: [], templates: prevTemplates }),
        json({ days: before.days || {}, weekly: before.weekly || {}, contexts: [], templates: before.templates || {} }),
        opId ? String(opId).slice(0, 80) : null,
        now
      );
    db.exec('COMMIT');
    return { changeId: Number(res.lastInsertRowid), duplicate: false };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function markChangeSeen(db, id) {
  db.prepare('UPDATE plan_changes SET seen_at = COALESCE(seen_at, ?) WHERE id = ?').run(new Date().toISOString(), Number(id));
}

export function getPendingChange(db) {
  const r = db
    .prepare(
      `SELECT id, created_at, actor, model, summary, reason FROM plan_changes
       WHERE seen_at IS NULL AND undone_at IS NULL AND actor = 'coach'
       ORDER BY id DESC LIMIT 1`
    )
    .get();
  return r ? { ...r } : null;
}

export function listRecentChanges(db, limit = 10) {
  return db
    .prepare('SELECT id, created_at, actor, model, summary, reason, undone_at FROM plan_changes ORDER BY id DESC LIMIT ?')
    .all(Number(limit) || 10)
    .map((r) => ({ ...r }));
}

/**
 * Set a training context and rebuild affected days for its equipment.
 * Returns the applyPlanChange result plus how many days were rebuilt.
 */
export function setTrainingContext(
  db,
  { start_date, end_date = null, location, equipment, note = null, actor = 'user', model = null, opId = null, today }
) {
  const from = start_date > today ? start_date : today;
  const last = end_date || addDays(from, 13);
  const dayPlans = [];
  const eq = location === 'gym' && (!equipment || equipment.length === 0) ? ALL_EQUIPMENT : equipment;
  for (let d = from; d <= last; d = addDays(d, 1)) {
    const raw = rawPlanForDate(db, d);
    // Days previously rewritten for another context start again from their template,
    // so going back to the gym restores the original plan.
    const fromContext = raw.source === 'context' && raw.templateId && templateRow(db, raw.templateId);
    const base = fromContext ? parse(templateRow(db, raw.templateId).items, []) : raw.items;
    if (!base.length) continue;
    const next = substituteItems(db, base, eq);
    if (fromContext && same(next, base)) {
      dayPlans.push({ date: d, items: null });
      continue;
    }
    if (same(next, raw.items)) continue;
    dayPlans.push({
      date: d,
      title: raw.title,
      subtitle: raw.subtitle,
      kind: raw.kind,
      hasWarmup: raw.hasWarmup,
      restSecondsDefault: raw.restSecondsDefault,
      basedOnTemplate: raw.templateId,
      source: 'context',
      items: next,
    });
  }
  const lang = getLanguage(db);
  const label = ['gym', 'home', 'travel'].includes(location) ? st(lang, `location.${location}`) : location;
  const result = applyPlanChange(db, {
    actor,
    model,
    opId,
    today,
    summary: st(lang, 'context.summary', { label, n: dayPlans.length }),
    reason: note,
    dayPlans,
    contexts: [{ start_date, end_date, location, equipment: eq, note }],
  });
  return { ...result, rebuiltDays: dayPlans.map((d) => d.date) };
}
