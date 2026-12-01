// After a workout: compare the weights actually used with the plan's defaults,
// write the real numbers back into the plan, then let the planner adjust related
// exercises. Runs at most once per workout date.
import { addDays, getPlanForDate, patchExerciseTargets } from './plan.js';
import { getLanguage } from './language.js';
import { st } from './i18n.js';
import { localizeExercise } from '../shared/i18n/localize.js';

/** Last completed set weight per exercise vs. the plan default. Pure DB read. */
export function computeWeightDiffs(db, date) {
  const session = db
    .prepare('SELECT * FROM workout_sessions WHERE date = ? ORDER BY id DESC LIMIT 1')
    .get(date);
  if (!session) return { session: null, diffs: [] };
  const plan = getPlanForDate(db, date, { loggedTitle: session.program_type });
  const logs = db
    .prepare('SELECT * FROM exercise_logs WHERE session_id = ? AND completed = 1 ORDER BY set_number, id')
    .all(session.id);
  const diffs = [];
  for (const ex of plan.exercises) {
    if (ex.mode === 'duration_sec') continue;
    const planned = Number(ex.defaultWeight);
    if (!Number.isFinite(planned)) continue;
    const sets = logs.filter((l) => l.exercise_name === ex.name && l.weight_kg !== null && l.weight_kg !== undefined);
    if (!sets.length) continue;
    const actual = Number(sets[sets.length - 1].weight_kg);
    if (!Number.isFinite(actual) || Math.abs(actual - planned) < 0.5) continue;
    diffs.push({
      slug: ex.slug,
      name: ex.name,
      planned,
      actual,
      perSet: sets.map((s) => `${s.weight_kg}kg×${s.reps ?? '-'}`),
    });
  }
  return { session, diffs };
}

function formatKg(n) {
  return Number.isInteger(n) ? String(n) : String(n).replace('.', ',');
}

export function reviewKey(date) {
  return `workout_review_${date}`;
}

/**
 * Only today's or yesterday's workout is reviewed, once. Older sessions are
 * never replayed so they can't drag the plan back to old weights.
 * runPlanner(task) -> { summary, changeIds } is injected (the AI planner).
 */
export async function runWorkoutReview({ dbManager, date, today, runPlanner }) {
  const db = dbManager.db;
  if (date > today || date < addDays(today, -1)) return { ran: false, reason: 'out-of-range' };
  if (db.prepare('SELECT value FROM app_meta WHERE key = ?').get(reviewKey(date))) return { ran: false, reason: 'done' };
  const { session, diffs } = computeWeightDiffs(db, date);
  if (!session || !diffs.length) return { ran: false, reason: 'no-diff' };
  // Mark first so a double tap can't trigger two planner calls.
  db.prepare('INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)').run(reviewKey(date), new Date().toISOString());

  const lang = getLanguage(db);
  const shown = (d) => localizeExercise({ slug: d.slug, name: d.name }, lang).label || d.name;
  const lines = diffs.map((d) => `${shown(d)}: ${formatKg(d.planned)} → ${formatKg(d.actual)} kg`);
  const auto = patchExerciseTargets(db, {
    actor: 'coach',
    model: 'auto',
    summary: st(lang, 'review.summary', { lines: lines.join(', ') }),
    reason: st(lang, 'review.reason', { date }),
    today,
    patches: diffs.map((d) => ({ slug: d.slug, weight_kg: d.actual })),
  });

  let aiSummary = '';
  const changeIds = auto.changeId ? [auto.changeId] : [];
  if (runPlanner) {
    const task = `Antrenman sonrası kalibrasyon (${date}, ${session.program_type}). Kullanıcı şu hareketlerde plandakinden farklı ağırlık kullandı (set set: ${diffs
      .map((d) => `${d.name} [${d.slug}] plan ${d.planned} kg, yapılan ${d.perSet.join(', ')}`)
      .join('; ')}). Bu ağırlıklar şablonlara ZATEN işlendi, onları tekrar değiştirme.
Kullanıcının notu: "${String(session.notes || '').slice(0, 400)}"
Görevin: Bu gerçek güç seviyesine göre DİĞER şablonlardaki benzer hareketlerin (aynı kas grubu/hareket kalıbı) başlangıç ağırlıklarını ve hedef notlarını update_exercise_targets ile düzelt. Planlanandan ağır yapılan harekette sonraki hedefi belirle. Not alanlarındaki eski kg hedeflerini (ör. "Sonraki Hedef: 20–25 kg") gerçekçi değerlere çek. Gereksiz değişiklik yapma; set_day_plan kullanma.`;
    try {
      const out = await runPlanner(task);
      aiSummary = out.summary || '';
      changeIds.push(...(out.changeIds || []));
    } catch (err) {
      aiSummary = st(lang, 'review.coachFailed', { error: err.message });
    }
  }

  const content = `${st(lang, 'review.title')}\n\n${st(lang, 'review.intro')}\n${lines
    .map((l) => `- ${l}`)
    .join('\n')}${aiSummary ? `\n\n${aiSummary}` : ''}`;
  const msg = dbManager.addCoachMessage({
    role: 'assistant',
    content,
    model: 'auto',
    actions: [st(lang, 'review.action', { n: changeIds.length })],
  });
  dbManager.scheduleSync();
  return { ran: true, diffs, changeIds, messageId: msg.id };
}
