import { getProfile } from './profile.js';
import { st } from './i18n.js';

function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '0';
  const val = Number(n);
  return Number.isInteger(val) ? String(val) : String(Math.round(val * 100) / 100);
}

function formatSetItem(s) {
  if (s.duration_sec !== null && s.duration_sec !== undefined && Number(s.duration_sec) > 0) {
    const sec = Number(s.duration_sec);
    if (sec >= 180 && sec % 60 === 0) {
      return `${sec / 60}dk`;
    }
    return `${sec}sn`;
  }
  if (s.weight_kg !== null && s.weight_kg !== undefined && Number(s.weight_kg) > 0) {
    return `${fmtNum(s.weight_kg)}x${s.reps ?? 0}`;
  }
  return `${s.reps ?? 0} tekrar`;
}

// `lang` is the export's language; the coach prompt always uses the Turkish block.
export function formatSingleDayBlock(dbManager, dateStr, includeEnvelope = true, lang = 'tr') {
  const bundle = dbManager.getDayBundle(dateStr);
  const latestWeight = dbManager.getLatestWeightUpTo(dateStr);

  const weightStr =
    bundle.metrics.weight_kg !== null && bundle.metrics.weight_kg !== undefined
      ? `${fmtNum(bundle.metrics.weight_kg)} kg`
      : latestWeight
      ? `${fmtNum(latestWeight.weight_kg)} kg (${st(lang, 'export.latest')})`
      : st(lang, 'export.notMeasured');

  const waterStr = `${fmtNum(bundle.metrics.water_liters || 0)}L`;
  const stepsStr = `${bundle.metrics.steps || 0}`;

  const programName = bundle.session
    ? bundle.session.program_type
    : bundle.plan.title;
  const warmupStr = bundle.session?.warmup_completed ? st(lang, 'export.yes') : st(lang, 'export.no');

  // Group completed sets by exercise name preserving order
  const groupedExercises = new Map();
  for (const log of bundle.exerciseLogs) {
    if (!log.completed) continue;
    if (!groupedExercises.has(log.exercise_name)) {
      groupedExercises.set(log.exercise_name, []);
    }
    groupedExercises.get(log.exercise_name).push(formatSetItem(log));
  }

  const exerciseLines =
    groupedExercises.size > 0
      ? Array.from(groupedExercises.entries())
          .map(([name, sets]) => `- ${name}: ${sets.join(', ')}`)
          .join('\n')
      : st(lang, 'export.noSets');

  const totals = bundle.nutritionLogs.reduce(
    (acc, m) => ({
      kcal: acc.kcal + (Number(m.calories) || 0),
      p: acc.p + (Number(m.protein_g) || 0),
      c: acc.c + (Number(m.carbs_g) || 0),
      f: acc.f + (Number(m.fat_g) || 0),
    }),
    { kcal: 0, p: 0, c: 0, f: 0 }
  );

  const mealList =
    bundle.nutritionLogs.length > 0
      ? bundle.nutritionLogs.map((m) => m.meal_name).join(', ')
      : st(lang, 'export.noMeals');

  const noteText =
    bundle.session?.notes && bundle.session.notes.trim().length > 0
      ? bundle.session.notes.trim()
      : st(lang, 'export.noNote');

  const body = [
    st(lang, 'export.dayLine', { date: dateStr, weight: weightStr, water: waterStr, steps: stepsStr }),
    st(lang, 'export.programLine', { program: programName, warmup: warmupStr }),
    '',
    st(lang, 'export.workout'),
    exerciseLines,
    '',
    st(lang, 'export.nutrition', { kcal: getProfile().targets.caloriesTarget, protein: getProfile().targets.proteinTarget }),
    st(lang, 'export.totals', { kcal: Math.round(totals.kcal), p: fmtNum(totals.p), c: fmtNum(totals.c), f: fmtNum(totals.f) }),
    st(lang, 'export.meals', { list: mealList }),
    '',
    st(lang, 'export.notes'),
    `- ${noteText}`,
  ].join('\n');

  if (!includeEnvelope) {
    return body;
  }

  return `[FITNESS_COACH_SYNC]\n${body}\n[/FITNESS_COACH_SYNC]`;
}

function shiftDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

export function formatWeekCoachExport(dbManager, endDateStr, lang = 'tr') {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = shiftDays(endDateStr, -i);
    days.push(formatSingleDayBlock(dbManager, d, false, lang));
  }
  const startDate = shiftDays(endDateStr, -6);
  return [
    '[FITNESS_COACH_SYNC]',
    st(lang, 'export.period', { start: startDate, end: endDateStr }),
    '',
    days.join('\n\n---\n\n'),
    '[/FITNESS_COACH_SYNC]',
  ].join('\n');
}
