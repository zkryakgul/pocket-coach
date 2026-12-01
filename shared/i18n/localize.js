// Shows the built-in Turkish exercise and program text in English.
// Only text that still equals a built-in Turkish string (or a mechanical
// "3 set × 10 tekrar" target) is translated; anything the coach wrote stays
// as written. `name` is never changed because logs are keyed by it: the
// English display name goes into `label`.
import { PROGRAMS, WARMUP_EXERCISES } from '../programData.js';
import { HOME_EXERCISES } from '../exerciseCatalog.js';
import { EXERCISE_TEXT_EN } from './exercises.en.js';

const TEXT_FIELDS = ['cue', 'executionNote', 'executionBadge', 'executionLabel', 'postureTag', 'nextGoal', 'targetText', 'prescription'];
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const UNIT = { tekrar: 'reps', sn: 'sec', tur: 'rounds' };
const EACH = { bacak: 'each leg', kol: 'each arm', taraf: 'each side', el: 'each hand' };

const CATALOG = [...Object.values(PROGRAMS).flatMap((p) => p.exercises), ...WARMUP_EXERCISES, ...HOME_EXERCISES];
// slug -> Turkish catalog names for that slug (a renamed exercise gets no English label)
const NAMES = new Map();
for (const e of CATALOG) {
  if (!NAMES.has(e.slug)) NAMES.set(e.slug, { names: new Set(), englishName: e.englishName });
  NAMES.get(e.slug).names.add(e.name);
}

const sets = (n) => `${n} ${Number(n) === 1 ? 'set' : 'sets'}`;

/** English for one built-in Turkish string, or undefined when it is not built-in text. */
export function translateText(value) {
  if (typeof value !== 'string' || !value) return undefined;
  if (Object.hasOwn(EXERCISE_TEXT_EN, value)) return EXERCISE_TEXT_EN[value];
  let m = /^(\d+) set × ([\d.,–-]+) (tekrar|sn|tur)(?: \(her (bacak|kol|taraf|el)\))?$/.exec(value);
  if (m) return `${sets(m[1])} × ${m[2]} ${UNIT[m[3]]}${m[4] ? ` (${EACH[m[4]]})` : ''}`;
  m = /^(\d+) set \(kayıtlı\)$/.exec(value);
  if (m) return `${sets(m[1])} (logged)`;
  return undefined;
}

const tx = (value) => translateText(value) ?? value;

export function formatPrescriptionEn({ sets: n, defaultReps, repTargetTop, repTargetBottom, defaultDurationSec, perSide } = {}) {
  const each = perSide ? ' (each side)' : '';
  if (defaultDurationSec) return `${sets(n)} × ${defaultDurationSec} sec${each}`;
  const low = repTargetBottom ?? defaultReps;
  const range = repTargetTop && low && repTargetTop !== low ? `${low}–${repTargetTop}` : `${low ?? repTargetTop}`;
  return `${sets(n)} × ${range} reps${each}`;
}

export function localizeExercise(item, lang) {
  if (lang === 'tr' || !item || !NAMES.has(item.slug)) return item;
  const out = { ...item };
  const known = NAMES.get(item.slug);
  if (known.names.has(item.name) && known.englishName) out.label = known.englishName;
  for (const f of TEXT_FIELDS) if (typeof item[f] === 'string') out[f] = tx(item[f]);
  if (!out.targetText && item.sets && (item.defaultReps || item.defaultDurationSec)) {
    out.targetText = formatPrescriptionEn({ ...item, perSide: item.executionType === 'unilateral' });
  }
  if (Array.isArray(item.sideLabels)) out.sideLabels = item.sideLabels.map(tx);
  return out;
}

export function localizeTemplate(tpl, lang) {
  if (lang === 'tr' || !tpl) return tpl;
  return { ...tpl, title: tx(tpl.title), subtitle: tx(tpl.subtitle) };
}

const dayOf = (date) => EN_DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];

function localizeDay(entry, date) {
  const out = localizeTemplate(entry, 'en');
  if (entry.dayName && date) out.dayName = dayOf(date);
  if (entry.shortName && date) out.shortName = dayOf(date).slice(0, 3);
  return out;
}

/** The day bundle with built-in text in English. Identifiers (activeProgramType, names) stay. */
export function localizeBundle(bundle, lang) {
  if (lang === 'tr' || !bundle) return bundle;
  const out = { ...bundle };
  if (bundle.plan) {
    out.plan = localizeDay(bundle.plan, bundle.plan.date || bundle.date);
    out.plan.exercises = (bundle.plan.exercises || []).map((e) => localizeExercise(e, lang));
  }
  if (bundle.profile) out.profile = localizeProfile(bundle.profile);
  if (Array.isArray(bundle.week)) out.week = bundle.week.map((d) => localizeDay(d, d.date));
  if (bundle.scheduledProgram) {
    out.scheduledProgram = { ...bundle.scheduledProgram, focus: tx(bundle.scheduledProgram.focus) };
    if (bundle.scheduledProgram.dayName && bundle.date) out.scheduledProgram.dayName = dayOf(bundle.date);
  }
  return out;
}

function localizeProfile(profile) {
  const out = { ...profile, mealPresetsTitle: tx(profile.mealPresetsTitle), mealPresetsReferenceTitle: tx(profile.mealPresetsReferenceTitle) };
  if (Array.isArray(profile.mealPresets)) out.mealPresets = profile.mealPresets.map((m) => ({ ...m, name: tx(m.name), tag: tx(m.tag) }));
  return out;
}

const warmupCache = new Map();
/** The shared warm-up list in the given language (same array for tr). */
export function localizedWarmups(lang) {
  if (lang === 'tr') return WARMUP_EXERCISES;
  if (!warmupCache.has(lang)) warmupCache.set(lang, WARMUP_EXERCISES.map((w) => localizeExercise(w, lang)));
  return warmupCache.get(lang);
}

/** Built-in Turkish strings with no English version (for the coverage test). */
export function untranslatedCatalogStrings() {
  const missing = new Set();
  const check = (v) => {
    if (typeof v === 'string' && v && translateText(v) === undefined) missing.add(v);
  };
  for (const p of Object.values(PROGRAMS)) [p.title, p.subtitle, p.id].forEach(check);
  for (const e of CATALOG) {
    TEXT_FIELDS.forEach((f) => check(e[f]));
    (e.sideLabels || []).forEach(check);
  }
  return [...missing];
}
