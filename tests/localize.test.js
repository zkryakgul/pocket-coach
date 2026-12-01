import test from 'node:test';
import assert from 'node:assert/strict';
import { PROGRAMS, WARMUP_EXERCISES } from '../shared/programData.js';
import { HOME_EXERCISES } from '../shared/exerciseCatalog.js';
import {
  localizeExercise,
  formatPrescriptionEn,
  localizeBundle,
  untranslatedCatalogStrings,
} from '../shared/i18n/localize.js';

const hipThrust = () => structuredClone(PROGRAMS['Full Body A'].exercises.find((e) => e.slug === 'smith-machine-hip-thrust'));

test('Turkish returns the very same exercise object', () => {
  const item = hipThrust();
  assert.equal(localizeExercise(item, 'tr'), item);
});

test('English replaces catalog defaults and adds a display label, keeping the log key', () => {
  const out = localizeExercise(hipThrust(), 'en');
  assert.equal(out.name, 'Smith Machine Hip Thrust', 'name stays the log key');
  assert.equal(out.label, 'Smith Machine Hip Thrust');
  assert.match(out.cue, /^Don't arch your lower back/);
  assert.equal(out.targetText, '3 sets × 10–12 reps');
  const row = localizeExercise(structuredClone(PROGRAMS['Full Body A'].exercises[1]), 'en');
  assert.equal(row.name, 'Göğüs Destekli Dambıl Row');
  assert.equal(row.label, 'Chest-Supported Dumbbell Row');
});

test('English keeps text the coach wrote', () => {
  const out = localizeExercise({ ...hipThrust(), nextGoal: 'Sonraki Hedef: 25 kg', cue: 'Kendi notum' }, 'en');
  assert.equal(out.nextGoal, 'Sonraki Hedef: 25 kg');
  assert.equal(out.cue, 'Kendi notum');
});

test('English translates a mechanical target the coach changed', () => {
  assert.equal(localizeExercise({ ...hipThrust(), targetText: '4 set × 8–10 tekrar (her bacak)' }, 'en').targetText, '4 sets × 8–10 reps (each leg)');
  assert.equal(localizeExercise({ ...hipThrust(), targetText: '2 set (kayıtlı)' }, 'en').targetText, '2 sets (logged)');
});

test('an unknown slug is returned unchanged in English', () => {
  const item = { slug: 'mystery-move', name: 'Gizemli Hareket', cue: 'Belini bükme' };
  assert.equal(localizeExercise(item, 'en'), item);
});

test('formatPrescriptionEn writes sets and reps or seconds', () => {
  assert.equal(formatPrescriptionEn({ sets: 3, defaultReps: 10, repTargetTop: 12 }), '3 sets × 10–12 reps');
  assert.equal(formatPrescriptionEn({ sets: 2, defaultDurationSec: 30, perSide: true }), '2 sets × 30 sec (each side)');
});

test('every catalog text has an English version', () => {
  assert.deepEqual(untranslatedCatalogStrings(), []);
  const slugs = new Set([...Object.values(PROGRAMS).flatMap((p) => p.exercises), ...WARMUP_EXERCISES, ...HOME_EXERCISES].map((e) => e.slug));
  for (const slug of slugs) {
    const src = [...Object.values(PROGRAMS).flatMap((p) => p.exercises), ...WARMUP_EXERCISES, ...HOME_EXERCISES].find((e) => e.slug === slug);
    const out = localizeExercise(structuredClone(src), 'en');
    assert.ok(out.label, `${slug} has an English label`);
  }
});

test('localizeBundle translates plan, week, template text and day names, and leaves tr alone', () => {
  const bundle = {
    date: '2026-12-01',
    activeProgramType: 'Kardiyo + Mobilite',
    plan: { title: 'Kardiyo + Mobilite', subtitle: '30 dk Eğimli Yürüyüş + 10 dk Duruş Esnetme', dayName: 'Salı', exercises: [hipThrust()] },
    week: [{ date: '2026-12-02', title: 'Aktif Dinlenme', subtitle: '8.000 – 10.000 adım günlük yürüyüş & postür farkındalığı', dayName: 'Çarşamba', shortName: 'Çar' }],
    scheduledProgram: { dayName: 'Salı' },
  };
  assert.equal(localizeBundle(bundle, 'tr'), bundle);
  const out = localizeBundle(bundle, 'en');
  assert.equal(out.activeProgramType, 'Kardiyo + Mobilite', 'identifiers stay');
  assert.equal(out.plan.title, 'Cardio + Mobility');
  assert.equal(out.plan.dayName, 'Tuesday');
  assert.equal(out.plan.exercises[0].targetText, '3 sets × 10–12 reps');
  assert.equal(out.week[0].title, 'Active Rest');
  assert.equal(out.week[0].dayName, 'Wednesday');
  assert.equal(out.week[0].shortName, 'Wed');
  assert.equal(out.scheduledProgram.dayName, 'Tuesday');
  assert.equal(bundle.plan.title, 'Kardiyo + Mobilite', 'input is not mutated');
});

test('localizeBundle shows the default meal presets in English and keeps custom ones', async () => {
  const { DEFAULT_PROFILE } = await import('../shared/profile.js');
  const custom = { id: 'mine', name: 'Annemin mercimeği', tag: 'Ana öğün', calories: 300, protein_g: 18, carbs_g: 40, fat_g: 8 };
  const profile = { ...DEFAULT_PROFILE, mealPresets: [...DEFAULT_PROFILE.mealPresets, custom] };
  const out = localizeBundle({ date: '2026-12-01', profile }, 'en').profile;
  assert.equal(out.mealPresetsTitle, 'Quick add');
  assert.equal(out.mealPresets[0].name, 'Grilled chicken breast (150 g)');
  assert.equal(out.mealPresets[0].id, 'chicken-breast');
  assert.equal(out.mealPresets.at(-1).name, 'Annemin mercimeği');
  assert.equal(out.mealPresets.at(-1).tag, 'Main meal');
  assert.equal(profile.mealPresets[0].name, 'Izgara tavuk göğsü (150 g)', 'input is not mutated');
});
