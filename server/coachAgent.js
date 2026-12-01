import { suggestablePresets } from '../shared/profile.js';
import { getProfile } from './profile.js';
import { getLanguage } from './language.js';
import { st, withReplyLanguage } from './i18n.js';
import { formatSingleDayBlock } from './exportFormatter.js';
import { getGcpAccessToken } from './gcpAuth.js';
import {
  PlanError,
  addDays,
  applyPlanChange,
  getCatalog,
  getContextForDate,
  getWeek,
  isIsoDate,
  listTemplates,
  patchExerciseTargets,
  setTrainingContext,
} from './plan.js';

// Network + auth are swappable so tests can run the coach against a mock Vertex AI.
const hooks = { fetch: (...a) => fetch(...a), token: () => getGcpAccessToken() };
export function setCoachTestHooks({ fetch: f, token } = {}) {
  hooks.fetch = f || ((...a) => fetch(...a));
  hooks.token = token || (() => getGcpAccessToken());
}
const getVertexAccessToken = () => hooks.token();

// Routine chat runs on the small model; planning and analysis are handed to the large one.
export const ROUTER_MODEL = 'gemini-3.8-flash';
export const PLANNER_MODEL = 'gemini-4-neon';
export const MAX_PLANNER_CALLS_PER_DAY = Number(process.env.MAX_DAILY_PLANNER_CALLS || 6);

function enforceAiSpendGuard(dbManager) {
  const maxPerMinute = Number(process.env.MAX_MINUTE_AI_MESSAGES || 8);
  const maxPerDay = Number(process.env.MAX_DAILY_AI_MESSAGES || 80);

  const oneMinAgo = new Date(Date.now() - 60 * 1000).toISOString();
  if (dbManager.countCoachRequestsSince(oneMinAgo) >= maxPerMinute) {
    throw new Error('Dakikalık AI mesaj sınırı aşıldı (güvenlik koruması). Lütfen biraz bekleyin.');
  }

  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  if (dbManager.countCoachRequestsSince(twentyFourHoursAgo) >= maxPerDay) {
    throw new Error(
      `Günlük AI mesaj güvenlik kotasına (${maxPerDay} mesaj/gün) ulaşıldı. Fatura koruması aktif.`
    );
  }
}

export const DEFAULT_COACH_MODEL = 'gemini-3.8-flash';

export const ALLOWED_COACH_MODELS = [
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    tier: 'Ekonomik Günlük Mod (Varsayılan)',
    desc: 'Çok düşük maliyetli, hızlı öğün/fotoğraf/set/su kaydı ve günlük koçluk',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    tier: 'Dengeli Akıllı Mod',
    desc: 'Düşük düşünme bütçesiyle optimize edilmiş detaylı menü ve antrenman yorumu',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    tier: 'Derin Koç & Analiz',
    desc: 'Derin postür/biyomekanik yorumlama, plato çözümü ve haftalık revizyon',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    tier: 'Maksimum Muhakeme',
    desc: 'En üst seviye uzun vadeli programlama ve karmaşık analiz',
  },
];

function getGenerationConfigForModel(modelId) {
  switch (modelId) {
    case 'gemini-3.8-flash':
      return {
        thinkingConfig: { thinkingBudget: 256 },
        maxOutputTokens: 1200,
      };
    case 'gemini-4-hydrogen':
      return {
        thinkingConfig: { thinkingLevel: 'LOW' },
        maxOutputTokens: 1400,
      };
    case 'gemini-4-neon':
    case 'gemini-4-carbon':
      return {
        maxOutputTokens: 2200,
      };
    default:
      return {
        thinkingConfig: { thinkingBudget: 256 },
        maxOutputTokens: 1200,
      };
  }
}

const TOOL_DECLARATIONS = [
  {
    name: 'log_meal',
    description:
      'Kullanıcının yediği veya içtiği bir öğünü SQLite nutrition_logs tablosuna ekler. hazır (preset) yemekler, manuel yemekler veya fotoğraftan tahmin edilen yemekler için kullan.',
    parameters: {
      type: 'OBJECT',
      properties: {
        date: {
          type: 'STRING',
          description: 'YYYY-MM-DD formatında tarih (belirtilmezse bugünün tarihi kullanılır)',
        },
        meal_name: { type: 'STRING', description: 'Öğün adı (Türkçe/Tayca anlaşılır isim)' },
        calories: { type: 'NUMBER', description: 'Toplam kalori (kcal)' },
        protein_g: { type: 'NUMBER', description: 'Protein miktarı (gram)' },
        carbs_g: { type: 'NUMBER', description: 'Karbonhidrat miktarı (gram)' },
        fat_g: { type: 'NUMBER', description: 'Yağ miktarı (gram)' },
      },
      required: ['meal_name', 'calories', 'protein_g'],
    },
  },
  {
    name: 'update_daily_metrics',
    description:
      'Günlük kilo (kg), içilen su (ekleme veya toplam litre) ve günlük adım sayısını SQLite daily_metrics tablosunda günceller.',
    parameters: {
      type: 'OBJECT',
      properties: {
        date: { type: 'STRING', description: 'YYYY-MM-DD tarih' },
        weight_kg: { type: 'NUMBER', description: 'Sabah aç karnına ölçülen kilo (kg)' },
        water_liters_add: {
          type: 'NUMBER',
          description: 'Mevcut su miktarının ÜZERİNE eklenecek litre (örn: yarım litre içtiyse 0.5)',
        },
        water_liters_set: {
          type: 'NUMBER',
          description: 'Günün TOPLAM su miktarını doğrudan bu değere ayarlar (örn: toplam 3L içtim)',
        },
        steps: { type: 'NUMBER', description: 'Günün toplam adım sayısı' },
        waist_cm: { type: 'NUMBER', description: 'Göbek/bel çevresi ölçümü (cm)' },
      },
    },
  },
  {
    name: 'log_exercise_sets',
    description:
      'Belirli bir egzersizin tamamlanan setlerini, ısınma durumunu veya antrenman notunu SQLite veritabanına kaydeder/günceller. Diğer egzersizleri silmez.',
    parameters: {
      type: 'OBJECT',
      properties: {
        date: { type: 'STRING', description: 'YYYY-MM-DD tarih' },
        program_type: {
          type: 'STRING',
          description: 'Program adı: Full Body A, Full Body B, Kardiyo + Mobilite, Aktif Dinlenme',
        },
        warmup_completed: { type: 'BOOLEAN', description: '8 dk ortak ısınma tamamlandı mı?' },
        notes_append: {
          type: 'STRING',
          description: 'Ağrı, postür hissi veya zorlanma ile ilgili oturuma eklenecek not',
        },
        exercise_name: {
          type: 'STRING',
          description:
            'Tam egzersiz adı (örn: Smith Machine Hip Thrust, Göğüs Destekli Dambıl Row, Dambıl Step-Up, Eğik Sehpada Nötr Tutuş Dambıl Press, Kablo Face Pull, Dead Bug, Plank, Dambıl Romanian Deadlift (RDL), Lat Pulldown, Dambıl Split Squat, Tek Kol Dambıl Row, Kablo Pallof Press, Side Plank, Koşu Bandı Eğimli Yürüyüş)',
        },
        sets: {
          type: 'ARRAY',
          description: 'Yapılan setlerin listesi',
          items: {
            type: 'OBJECT',
            properties: {
              weight_kg: { type: 'NUMBER', description: 'Ağırlık (kg)' },
              reps: { type: 'NUMBER', description: 'Tekrar sayısı' },
              duration_sec: { type: 'NUMBER', description: 'Süreli hareketlerde saniye (örn: Plank 45, yürüyüş 1800)' },
            },
          },
        },
      },
    },
  },
  {
    name: 'get_plan',
    description:
      'Önümüzdeki günlerin antrenman planını (gün gün başlık, tür) ve antrenman ortamını (salon/ev/seyahat, ekipman) getirir. "Yarın ne var?", "bu hafta ne yapacağım?" gibi sorularda kullan.',
    parameters: {
      type: 'OBJECT',
      properties: {
        from_date: { type: 'STRING', description: 'YYYY-MM-DD, varsayılan bugün' },
        days: { type: 'NUMBER', description: 'Kaç gün (varsayılan 7, en fazla 14)' },
      },
    },
  },
  {
    name: 'set_training_context',
    description:
      'Kullanıcı salon dışında (ev, otel, iş gezisi) olacağını veya elindeki ekipmanı söylediğinde ortamı kaydeder ve o günlerin antrenmanını ekipmana göre otomatik uyarlar. Salona dönünce location=gym ile çağır.',
    parameters: {
      type: 'OBJECT',
      properties: {
        location: { type: 'STRING', description: 'gym | home | travel' },
        equipment: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Eldeki ekipman: dumbbell, band, bench, treadmill (vücut ağırlığı her zaman var). Salon için boş bırak.',
        },
        start_date: { type: 'STRING', description: 'YYYY-MM-DD, varsayılan bugün' },
        end_date: { type: 'STRING', description: 'YYYY-MM-DD, bilinmiyorsa boş' },
        note: { type: 'STRING', description: 'Kısa not, örn. "İş gezisi, otelde 5 kg dambıl"' },
      },
      required: ['location'],
    },
  },
  {
    name: 'consult_planner',
    description:
      'Antrenman planını değiştirmek, haftayı yeniden kurmak, ev/seyahat için özel program yazmak, zorluk ayarlamak, plato/ilerleme analizi veya detaylı haftalık değerlendirme gerektiğinde bu işi uzman planlama modeline (Gemini 4 Neon) devret. Plan değişikliklerini O yapar; sen sonucunu kullanıcıya kısaca anlat.',
    parameters: {
      type: 'OBJECT',
      properties: {
        task: {
          type: 'STRING',
          description: 'Planlayıcıya ne yapması gerektiğini kullanıcının isteği ve bağlamıyla birlikte net yaz.',
        },
      },
      required: ['task'],
    },
  },
  {
    name: 'query_workout_history',
    description:
      'Progressive overload, plato veya geçmiş hafta karşılaştırması için SQLite veritabanından geçmiş antrenman kayıtlarını getirir.',
    parameters: {
      type: 'OBJECT',
      properties: {
        days: { type: 'NUMBER', description: 'Kaç günlük geçmiş (varsayılan 21)' },
        exercise_name: { type: 'STRING', description: 'İsteğe bağlı egzersiz adı filtresi' },
      },
    },
  },
];

function computeDayTotalsSummary(dbManager, dateStr) {
  const bundle = dbManager.getDayBundle(dateStr);
  const totals = bundle.nutritionLogs.reduce(
    (acc, m) => ({
      calories: acc.calories + (Number(m.calories) || 0),
      protein_g: acc.protein_g + (Number(m.protein_g) || 0),
      carbs_g: acc.carbs_g + (Number(m.carbs_g) || 0),
      fat_g: acc.fat_g + (Number(m.fat_g) || 0),
    }),
    { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
  );
  return {
    date: dateStr,
    consumedCalories: Math.round(totals.calories),
    consumedProteinG: Math.round(totals.protein_g),
    consumedCarbsG: Math.round(totals.carbs_g),
    consumedFatG: Math.round(totals.fat_g),
    remainingCalories: Math.round(getProfile().targets.caloriesTarget - totals.calories),
    remainingProteinG: Math.round(getProfile().targets.proteinTarget - totals.protein_g),
    waterLiters: Number(bundle.metrics?.water_liters || 0),
  };
}

function buildCompactHistoryContents(dbManager) {
  // Keep last 6 messages and trim older verbose assistant essays to save input tokens while keeping full immediate context
  const rows = dbManager.getCoachMessages(6);
  return rows.map((m, idx) => {
    const isLatestAssistant = idx >= rows.length - 2;
    let text = m.content || '';
    if (m.role === 'assistant' && !isLatestAssistant && text.length > 700) {
      text = `${text.slice(0, 700)}…`;
    }
    if (m.role === 'assistant' && Array.isArray(m.actions) && m.actions.length > 0) {
      text = `[Veritabanına Kaydedildi: ${m.actions.join(' | ')}]\n${text}`;
    }
    return {
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text }],
    };
  });
}

function buildSystemInstruction(dbManager, activeDate) {
  const todayBlock = formatSingleDayBlock(dbManager, activeDate, false);

  const week = getWeek(dbManager.db, activeDate, 7)
    .map((d) => `${d.dayName} ${d.date}: ${d.title}${d.subtitle ? ` (${d.subtitle})` : ''}`)
    .join('\n');
  const ctx = getContextForDate(dbManager.db, activeDate);
  const ctxText =
    ctx.location === 'gym'
      ? 'Salon (tüm ekipman)'
      : `${ctx.location === 'home' ? 'Ev' : 'Seyahat'} – ekipman: ${ctx.equipment.join(', ')}${ctx.end_date ? ` (${ctx.end_date} tarihine kadar)` : ''}`;
  const dayPlan = dbManager.getPlan(activeDate);
  const programCatalog = dayPlan.exercises.length
    ? dayPlan.exercises.map((e) => `${e.name} (${e.targetText})`).join(', ')
    : 'Dinlenme günü';

  const profile = getProfile();
  const t = profile.targets;
  const presetCatalog = suggestablePresets(profile)
    .map((m) => `• ${m.name}: ${m.calories} kcal, ${m.protein_g}g P, ${m.carbs_g}g K, ${m.fat_g}g Y`)
    .join('\n');
  const notes = (profile.coachNotes || []).map((n) => `- ${n}`).join('\n');

  return `Sen kullanıcının kişisel ${profile.coachFocus} Koçusun. Canlı SQLite veritabanına bağlısın.

PROFİL & HEDEFLER:
- ${profile.heightCm} cm / ${profile.baselineWeightKg} kg | ${profile.goal}.
- Günlük Hedefler: ${t.caloriesMin}–${t.caloriesMax} kcal (hedef ${t.caloriesTarget}), Protein: ${t.proteinMin}–${t.proteinMax}g (ÖNCELİKLİ), Karb: ~${t.carbsTarget}g, Yağ: ~${t.fatTarget}g, Su: ${t.waterMin}–${t.waterMax}L.
${notes ? `${notes}\n` : ''}- Antrenman ortamı: ${ctxText}
- Önümüzdeki 7 günün planı (koç tarafından değiştirilebilir, veritabanında):
${week}
- Seçili günün hareketleri: ${programCatalog}
- ${profile.mealPresetsReferenceTitle}:
${presetCatalog}${profile.avoidFoods?.length ? `\n- Uzak Durulacaklar: ${profile.avoidFoods.join(', ')}` : ''}

SEÇİLİ GÜN (${activeDate}) CANLI DURUMU:
${todayBlock}
(Geçmiş haftalar sorulursa query_workout_history tool'unu çağır.)

KESİN ÇALIŞMA KURALLARI:
1. Kullanıcı bir şey yediğini/içtiğini (veya bir önceki mesajda fotoğrafını attığı yemeği "pilavsız yedim / yarısını yedim / içtim" diye onayladığını), su içtiğini, tartıldığını veya set yaptığını söylediğinde SADECE metin yazıp geçme — MUTLAKA ilgili tool'u (log_meal, update_daily_metrics, log_exercise_sets) çağırıp veritabanına kaydet!
2. Tool çağrısı yaptıktan sonra ASLA tek kelimelik "Tamamdır" yazma; neyi kaç kcal/gram protein olarak kaydettiğini ve günün kalan kalori/protein bütçesini 2-3 kısa maddede net yaz.
3. Ekran görüntüsü/fotoğraf sorulduğunda ("yiyeyim mi?", menü seçimi) kararı SEN ver; "sadece soruyorum / yiyeyim mi?" sorularında kullanıcı yediğini onaylayana kadar kaydetme, onayladığı anda log_meal ile kaydet.
4. Yanıtların Türkçe, samimi, öz ve mobil ekranda hızlı okunur olsun.
5. Plan değiştirme, haftayı yeniden kurma, ev/otel/seyahat programı, zorluk ayarı, ilerleme/plato analizi veya detaylı değerlendirme istenirse işi KENDİN yapmaya çalışma: consult_planner tool'unu çağır, dönen özeti kullanıcıya 2-4 maddede anlat (plan kendiliğinden güncellenir, kullanıcı Antrenman sekmesinden geri alabilir).
6. Kullanıcı nerede olacağını/elindeki ekipmanı söylerse önce set_training_context çağır; daha iyi bir program isterse ardından consult_planner ile o günleri yeniden kurdur.
7. "Yarın ne var / bu hafta ne yapacağım" sorularında get_plan kullan.`;
}

function parseDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

// Several photos per message (e.g. menu + nutrition label + plate). Capped so a
// single message cannot run up the Vertex AI bill; the phone already shrinks
// each photo to 768px before upload.
export const MAX_COACH_IMAGES = 4;
const MAX_IMAGE_DATA_URL_CHARS = 3_000_000; // ~2.2 MB per image

export function parseCoachImages(imageDataUrls, imageDataUrl) {
  const list = Array.isArray(imageDataUrls) ? imageDataUrls : imageDataUrl ? [imageDataUrl] : [];
  if (list.length > MAX_COACH_IMAGES) {
    throw new Error(`Bir mesajda en fazla ${MAX_COACH_IMAGES} fotoğraf gönderilebilir.`);
  }
  return list
    .filter((u) => typeof u === 'string' && u.length <= MAX_IMAGE_DATA_URL_CHARS)
    .map(parseDataUrl)
    .filter((img) => img && /^image\//.test(img.mimeType));
}

function buildUserTurn(message, images) {
  const parts = images.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data } }));
  const fallback =
    images.length > 1
      ? 'Bu görselleri beslenme ve postür hedeflerime göre birlikte analiz et.'
      : 'Bu görseli beslenme ve postür hedeflerime göre analiz et.';
  parts.push({ text: message?.trim() || fallback });
  return parts;
}

async function executeToolCall(dbManager, activeDate, call, turn = {}) {
  const args = call.args || {};
  const targetDate = args.date || activeDate;
  const today = turn.today || activeDate;

  if (call.name === 'get_plan') {
    const from = isIsoDate(args.from_date) ? args.from_date : today;
    const days = Math.max(1, Math.min(14, Number(args.days) || 7));
    return {
      summary: null,
      result: {
        ok: true,
        context: getContextForDate(dbManager.db, from),
        days: getWeek(dbManager.db, from, days).map((d) => {
          const plan = dbManager.getPlan(d.date);
          return { ...d, exercises: plan.exercises.map((e) => `${e.name}: ${e.targetText}`) };
        }),
      },
    };
  }

  if (call.name === 'set_training_context') {
    try {
      const res = setTrainingContext(dbManager.db, {
        start_date: isIsoDate(args.start_date) ? args.start_date : today,
        end_date: isIsoDate(args.end_date) ? args.end_date : null,
        location: args.location,
        equipment: Array.isArray(args.equipment) ? args.equipment : [],
        note: args.note || null,
        actor: 'coach',
        model: ROUTER_MODEL,
        today,
      });
      dbManager.scheduleSync();
      const lang = getLanguage(dbManager.db);
      const label = ['gym', 'home', 'travel'].includes(args.location) ? st(lang, `location.${args.location}`) : args.location;
      return {
        summary: st(lang, 'tool.context', { label, n: res.rebuiltDays.length }),
        result: { ok: true, rebuiltDays: res.rebuiltDays },
      };
    } catch (err) {
      return { summary: null, result: { ok: false, error: err.message } };
    }
  }

  if (call.name === 'consult_planner') {
    try {
      const out = await runPlannerTurn({ dbManager, task: args.task, activeDate, today });
      turn.plannerUsed = true;
      return {
        summary: out.changeIds.length ? st(getLanguage(dbManager.db), 'review.action', { n: out.changeIds.length }) : null,
        result: { ok: true, summary: out.summary, changes: out.changeIds.length },
      };
    } catch (err) {
      return { summary: null, result: { ok: false, error: err.message } };
    }
  }

  if (call.name === 'log_meal') {
    const saved = dbManager.addNutrition({
      date: targetDate,
      meal_name: args.meal_name,
      calories: Number(args.calories) || 0,
      protein_g: Number(args.protein_g) || 0,
      carbs_g: Number(args.carbs_g) || 0,
      fat_g: Number(args.fat_g) || 0,
    });
    const dayTotals = computeDayTotalsSummary(dbManager, targetDate);
    return {
      summary: st(getLanguage(dbManager.db), 'tool.meal', { name: args.meal_name, kcal: Math.round(args.calories), protein: args.protein_g }),
      result: { ok: true, id: saved.id, date: targetDate, dayTotals },
    };
  }

  if (call.name === 'update_daily_metrics') {
    const current = dbManager.getDayBundle(targetDate).metrics;
    let nextWater = undefined;
    if (args.water_liters_set !== undefined) {
      nextWater = Number(args.water_liters_set);
    } else if (args.water_liters_add !== undefined) {
      nextWater = Math.round(((Number(current.water_liters) || 0) + Number(args.water_liters_add)) * 100) / 100;
    }

    const updated = dbManager.upsertMetrics({
      date: targetDate,
      weight_kg: args.weight_kg !== undefined ? Number(args.weight_kg) : undefined,
      water_liters: nextWater,
      steps: args.steps !== undefined ? Number(args.steps) : undefined,
      waist_cm: args.waist_cm !== undefined ? Number(args.waist_cm) : undefined,
      updated_at: Date.now(), // stamped so an older phone write cannot overwrite it
    });

    const parts = [];
    const lang = getLanguage(dbManager.db);
    if (args.weight_kg !== undefined) parts.push(st(lang, 'tool.weight', { v: updated.weight_kg }));
    if (args.waist_cm !== undefined) parts.push(st(lang, 'tool.waist', { v: updated.waist_cm }));
    if (nextWater !== undefined) parts.push(st(lang, 'tool.water', { v: updated.water_liters }));
    if (args.steps !== undefined) parts.push(st(lang, 'tool.steps', { v: updated.steps }));
    return {
      summary: st(lang, 'tool.metrics', { parts: parts.join(' • ') }),
      result: { ok: true, metrics: updated, dayTotals: computeDayTotalsSummary(dbManager, targetDate) },
    };
  }

  if (call.name === 'log_exercise_sets') {
    const saved = dbManager.upsertExerciseSetsForDay({
      date: targetDate,
      program_type: args.program_type,
      warmup_completed: args.warmup_completed,
      notes_append: args.notes_append,
      exercise_name: args.exercise_name,
      sets: args.sets,
    });
    const lang = getLanguage(dbManager.db);
    const label = args.exercise_name
      ? st(lang, 'tool.exerciseSets', { name: args.exercise_name, n: (args.sets || []).length })
      : st(lang, 'tool.workoutUpdated', { program: saved.program_type });
    return {
      summary: st(lang, 'tool.workoutSaved', { label }),
      result: { ok: true, ...saved },
    };
  }

  if (call.name === 'query_workout_history') {
    const rows = dbManager.queryWorkoutHistory({
      days: args.days,
      exercise_name: args.exercise_name,
    });
    return {
      summary: null,
      result: { rows },
    };
  }

  return {
    summary: null,
    result: { error: `Bilinmeyen tool: ${call.name}` },
  };
}

function formatFallbackActionReply(dbManager, activeDate, executedActions) {
  const totals = computeDayTotalsSummary(dbManager, activeDate);
  const lang = getLanguage(dbManager.db);
  return (
    `${st(lang, 'chat.savedTitle')}\n` +
    executedActions.map((a) => `- ${a}`).join('\n') +
    `\n\n${st(lang, 'chat.totals', {
      date: activeDate,
      kcal: totals.consumedCalories,
      protein: totals.consumedProteinG,
      water: totals.waterLiters,
      remKcal: totals.remainingCalories,
      remProtein: totals.remainingProteinG,
    })}`
  );
}

export async function runCoachTurn({
  dbManager,
  gcpProjectId,
  model = DEFAULT_COACH_MODEL,
  message,
  activeDate,
  today,
  imageDataUrl,
  imageDataUrls,
}) {
  const turn = { today: today || activeDate, plannerUsed: false };
  enforceAiSpendGuard(dbManager);
  const validModelIds = new Set(ALLOWED_COACH_MODELS.map((m) => m.id));
  void validModelIds;
  void model; // the model is chosen automatically: Flash routes, Neon plans
  const chosenModel = ROUTER_MODEL;
  const generationConfig = getGenerationConfigForModel(chosenModel);

  const resolvedProject =
    gcpProjectId || process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';

  // Vertex AI only, authenticated as the Cloud Run service account (no API keys anywhere)
  let endpoint;
  let requestHeaders = { 'Content-Type': 'application/json' };
  const vertexToken = await getVertexAccessToken();

  if (vertexToken) {
    endpoint = `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(
      resolvedProject
    )}/locations/global/publishers/google/models/${encodeURIComponent(chosenModel)}:generateContent`;
    requestHeaders.Authorization = `Bearer ${vertexToken}`;
  } else {
    throw new Error('AI kimlik doğrulaması bulunamadı. Cloud Run Vertex AI yetkisini kontrol edin.');
  }

  const contents = buildCompactHistoryContents(dbManager);

  const images = parseCoachImages(imageDataUrls, imageDataUrl);
  contents.push({ role: 'user', parts: buildUserTurn(message, images) });

  // Persist user message in SQLite
  dbManager.addCoachMessage({
    role: 'user',
    content: message?.trim() || st(getLanguage(dbManager.db), images.length > 1 ? 'chat.images' : 'chat.image'),
    model: chosenModel,
    hasImage: images.length > 0,
    imageCount: images.length,
  });

  const executedActions = [];
  const systemInstruction = withReplyLanguage(buildSystemInstruction(dbManager, activeDate), getLanguage(dbManager.db));

  let finalReplyText = '';
  let retriedEmpty = false;

  for (let step = 0; step < 5; step++) {
    const resp = await hooks.fetch(endpoint, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents,
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        generationConfig,
      }),
    });

    const json = await resp.json();
    if (!resp.ok) {
      const errMsg = json?.error?.message || `Gemini API hatası (${resp.status})`;
      throw new Error(errMsg);
    }

    const candidate = json.candidates?.[0];
    const modelContent = candidate?.content;
    const parts = modelContent?.parts || [];

    const functionCalls = parts.filter((p) => p.functionCall).map((p) => p.functionCall);

    if (functionCalls.length === 0) {
      finalReplyText = parts
        .filter((p) => typeof p.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('\n')
        .trim();

      if (!finalReplyText && executedActions.length === 0 && !retriedEmpty) {
        retriedEmpty = true;
        contents.push({
          role: 'user',
          parts: [
            {
              text: 'Yanıt boş döndü. Eğer kullanıcı bir öğün/su/set tükettiğini söylediyse ilgili kayıt tool çağrısını yap ve Türkçe özetle; soru sorduysa doğrudan yanıtla.',
            },
          ],
        });
        continue;
      }
      break;
    }

    // Preserve modelContent.parts verbatim (including thoughtSignature for Gemini 4 models!)
    contents.push({
      role: 'model',
      parts,
    });

    const responseParts = [];
    for (const fc of functionCalls) {
      const outcome = await executeToolCall(dbManager, activeDate, fc, turn);
      if (outcome.summary) {
        executedActions.push(outcome.summary);
      }
      responseParts.push({
        functionResponse: {
          name: fc.name,
          ...(fc.id ? { id: fc.id } : {}),
          response: outcome.result,
        },
      });
    }

    contents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  if (!finalReplyText) {
    finalReplyText =
      executedActions.length > 0
        ? formatFallbackActionReply(dbManager, activeDate, executedActions)
        : '⚠️ Bu mesajda herhangi bir kayıt yapılmadı (model boş yanıt döndü). Lütfen mesajı tekrar gönderir misin?';
  }

  const assistantMsg = dbManager.addCoachMessage({
    role: 'assistant',
    content: finalReplyText,
    model: turn.plannerUsed ? `${chosenModel} + ${PLANNER_MODEL}` : chosenModel,
    actions: executedActions,
  });

  return assistantMsg;
}

export async function runCoachTurnStream({
  dbManager,
  gcpProjectId,
  model = DEFAULT_COACH_MODEL,
  message,
  activeDate,
  today,
  imageDataUrl,
  imageDataUrls,
  onEvent,
}) {
  const turn = { today: today || activeDate, plannerUsed: false };
  enforceAiSpendGuard(dbManager);
  const emit = (type, payload) => {
    if (onEvent) onEvent(type, payload);
  };

  const validModelIds = new Set(ALLOWED_COACH_MODELS.map((m) => m.id));
  void validModelIds;
  void model; // the model is chosen automatically: Flash routes, Neon plans
  const chosenModel = ROUTER_MODEL;
  const generationConfig = getGenerationConfigForModel(chosenModel);

  const resolvedProject =
    gcpProjectId || process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';

  let streamEndpoint;
  let requestHeaders = { 'Content-Type': 'application/json' };
  const vertexToken = await getVertexAccessToken();

  if (vertexToken) {
    streamEndpoint = `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(
      resolvedProject
    )}/locations/global/publishers/google/models/${encodeURIComponent(
      chosenModel
    )}:streamGenerateContent?alt=sse`;
    requestHeaders.Authorization = `Bearer ${vertexToken}`;
  } else {
    throw new Error('AI kimlik doğrulaması bulunamadı. Cloud Run Vertex AI yetkisini kontrol edin.');
  }

  const contents = buildCompactHistoryContents(dbManager);

  const images = parseCoachImages(imageDataUrls, imageDataUrl);
  contents.push({ role: 'user', parts: buildUserTurn(message, images) });

  dbManager.addCoachMessage({
    role: 'user',
    content: message?.trim() || st(getLanguage(dbManager.db), images.length > 1 ? 'chat.images' : 'chat.image'),
    model: chosenModel,
    hasImage: images.length > 0,
    imageCount: images.length,
  });

  const executedActions = [];
  const systemInstruction = withReplyLanguage(buildSystemInstruction(dbManager, activeDate), getLanguage(dbManager.db));
  let accumulatedReply = '';
  let retriedEmpty = false;

  emit('status', { phase: 'thinking', model: chosenModel });

  for (let step = 0; step < 5; step++) {
    const resp = await hooks.fetch(streamEndpoint, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents,
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        generationConfig,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      let errMsg = `Gemini API hatası (${resp.status})`;
      try {
        errMsg = JSON.parse(errText)?.error?.message || errMsg;
      } catch {
        // keep default
      }
      throw new Error(errMsg);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    const collectedParts = [];
    const functionCalls = [];

    const processSseLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr || jsonStr === '[DONE]') return;

      let chunk;
      try {
        chunk = JSON.parse(jsonStr);
      } catch {
        return;
      }

      const parts = chunk?.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.functionCall) {
          collectedParts.push(part);
          functionCalls.push(part.functionCall);
          continue;
        }
        if (part.thought) {
          collectedParts.push(part);
          emit('status', { phase: 'thinking', model: chosenModel });
          continue;
        }
        if (typeof part.text === 'string') {
          if (part.text.length > 0 || part.thoughtSignature) {
            collectedParts.push(part);
          }
          if (part.text.length > 0) {
            accumulatedReply += part.text;
            emit('delta', { text: part.text });
          }
        }
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const lines = sseBuffer.split(/\r?\n/);
      sseBuffer = lines.pop() || '';
      for (const line of lines) {
        processSseLine(line);
      }
    }
    if (sseBuffer.trim()) {
      processSseLine(sseBuffer);
    }

    if (functionCalls.length === 0) {
      if (!accumulatedReply.trim() && executedActions.length === 0 && !retriedEmpty) {
        retriedEmpty = true;
        emit('status', { phase: 'thinking', model: chosenModel });
        contents.push({
          role: 'user',
          parts: [
            {
              text: 'Yanıt boş döndü. Eğer kullanıcı bir öğün/su/set tükettiğini söylediyse ilgili kayıt tool çağrısını yap ve Türkçe özetle; soru sorduysa doğrudan yanıtla.',
            },
          ],
        });
        continue;
      }
      break;
    }

    // Preserve collected model parts (including thoughtSignature!) for next tool-response turn
    contents.push({
      role: 'model',
      parts: collectedParts,
    });

    emit('status', { phase: 'tools', model: chosenModel });

    const responseParts = [];
    for (const fc of functionCalls) {
      if (fc.name === 'consult_planner') emit('status', { phase: 'planning', model: PLANNER_MODEL });
      const outcome = await executeToolCall(dbManager, activeDate, fc, turn);
      if (outcome.summary) {
        executedActions.push(outcome.summary);
        emit('action', { summary: outcome.summary });
      }
      responseParts.push({
        functionResponse: {
          name: fc.name,
          ...(fc.id ? { id: fc.id } : {}),
          response: outcome.result,
        },
      });
    }

    contents.push({
      role: 'user',
      parts: responseParts,
    });

    emit('status', { phase: 'writing', model: chosenModel });
  }

  const finalReplyText =
    accumulatedReply.trim() ||
    (executedActions.length > 0
      ? formatFallbackActionReply(dbManager, activeDate, executedActions)
      : '⚠️ Bu mesajda herhangi bir kayıt yapılmadı (model boş yanıt döndü). Lütfen mesajı tekrar gönderir misin?');

  const assistantMsg = dbManager.addCoachMessage({
    role: 'assistant',
    content: finalReplyText,
    model: turn.plannerUsed ? `${chosenModel} + ${PLANNER_MODEL}` : chosenModel,
    actions: executedActions,
  });

  emit('done', { message: assistantMsg });
  return assistantMsg;
}

export async function analyzePosturePhoto({
  dbManager,
  gcpProjectId,
  photoId,
  compareWithId,
}) {
  enforceAiSpendGuard(dbManager);

  const targetPhoto = dbManager.getPosturePhoto(photoId);
  if (!targetPhoto) {
    throw new Error('Postür fotoğrafı bulunamadı.');
  }

  const comparePhoto = compareWithId ? dbManager.getPosturePhoto(compareWithId) : null;
  const chosenModel = 'gemini-4-neon';
  const resolvedProject =
    gcpProjectId || process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';

  let endpoint;
  let requestHeaders = { 'Content-Type': 'application/json' };
  const vertexToken = await getVertexAccessToken();

  if (vertexToken) {
    endpoint = `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(
      resolvedProject
    )}/locations/global/publishers/google/models/${chosenModel}:generateContent`;
    requestHeaders.Authorization = `Bearer ${vertexToken}`;
  } else {
    throw new Error('AI kimlik doğrulaması bulunamadı.');
  }

  const parts = [];
  if (comparePhoto && comparePhoto.id !== targetPhoto.id) {
    parts.push({
      text: `ÖNCEKİ FOTOĞRAF (${comparePhoto.date} - ${comparePhoto.view_type}):`,
    });
    parts.push({
      inlineData: {
        mimeType: comparePhoto.mime_type,
        data: Buffer.from(comparePhoto.data).toString('base64'),
      },
    });
  }

  parts.push({
    text: `GÜNCEL FOTOĞRAF (${targetPhoto.date} - ${targetPhoto.view_type}):`,
  });
  parts.push({
    inlineData: {
      mimeType: targetPhoto.mime_type,
      data: Buffer.from(targetPhoto.data).toString('base64'),
    },
  });

  const goals = getProfile().postureGoals;
  parts.push({
    text: withReplyLanguage(
      comparePhoto
      ? `Bu iki fotoğrafı (Önceki vs Güncel) kullanıcının hedeflerine (${goals}) göre sade, jargonsuz Türkçe ile karşılaştır. İyiye giden noktaları ve bu hafta odaklanması gereken tek net tavsiyeyi 3-4 kısa maddede yaz.`
      : `Bu postür/vücut fotoğrafını kullanıcının hedeflerine (${goals}) göre sade, jargonsuz Türkçe ile değerlendir. Gördüğün duruş notlarını ve dikkat etmesi gereken en önemli 2 ipucunu kısa maddelerle yaz.`,
      getLanguage(dbManager.db)
    ),
  });

  const resp = await hooks.fetch(endpoint, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
    }),
  });

  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json?.error?.message || `Postür analizi hatası (${resp.status})`);
  }

  const summary = (json.candidates?.[0]?.content?.parts || [])
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('\n')
    .trim();

  dbManager.updatePosturePhotoSummary(targetPhoto.id, summary);
  return { id: targetPhoto.id, summary };
}

// ---------------------------------------------------------------------------
// Planner (large model): rebuilds days / the weekly schedule from the data.
// Every write goes through applyPlanChange, so it is recorded and undoable.
// ---------------------------------------------------------------------------

const PLAN_ITEM_SCHEMA = {
  type: 'OBJECT',
  properties: {
    slug: { type: 'STRING', description: 'Katalogdaki egzersiz slug değeri' },
    sets: { type: 'NUMBER' },
    target_text: { type: 'STRING', description: 'Ekranda görünecek hedef, örn. "4 set × 8–10 tekrar"' },
    reps: { type: 'NUMBER', description: 'Varsayılan tekrar' },
    rep_top: { type: 'NUMBER', description: 'Hedef aralığın üst sınırı' },
    weight_kg: { type: 'NUMBER', description: 'Önerilen başlangıç ağırlığı (tek el dambıl için tek eldeki)' },
    duration_sec: { type: 'NUMBER', description: 'Süreli hareketler için saniye' },
    rest_sec: { type: 'NUMBER' },
    note: { type: 'STRING', description: 'Kısa hedef/ipucu, örn. "Geçen haftadan +2.5 kg"' },
  },
  required: ['slug', 'sets'],
};

const PLANNER_TOOLS = [
  {
    name: 'set_day_plan',
    description:
      'Tek bir günün (bugün veya ileri tarih) antrenmanını yazar. Ya template_id ver (hazır şablon) ya da items listesi ile özel program kur. Dinlenme günü için kind=rest ve boş items.',
    parameters: {
      type: 'OBJECT',
      properties: {
        date: { type: 'STRING', description: 'YYYY-MM-DD' },
        template_id: { type: 'STRING', description: 'Hazır şablon kullanılacaksa id' },
        title: { type: 'STRING', description: 'Kısa başlık, örn. "Bacak + Core (Otel)"' },
        subtitle: { type: 'STRING', description: 'Odak, örn. "Kalça, tek bacak, core"' },
        kind: { type: 'STRING', description: 'strength | cardio | mobility | rest' },
        has_warmup: { type: 'BOOLEAN' },
        items: { type: 'ARRAY', items: PLAN_ITEM_SCHEMA },
        reason: { type: 'STRING', description: 'Kullanıcıya gösterilecek kısa gerekçe' },
      },
      required: ['date', 'reason'],
    },
  },
  {
    name: 'set_weekly_template',
    description: 'Kalıcı haftalık düzeni değiştirir: haftanın bir gününe (0=Pazar … 6=Cumartesi) varsayılan şablonu atar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        weekday: { type: 'NUMBER' },
        template_id: { type: 'STRING' },
        reason: { type: 'STRING' },
      },
      required: ['weekday', 'template_id', 'reason'],
    },
  },
  {
    name: 'update_exercise_targets',
    description:
      'Bir hareketin kalıcı hedefini (ağırlık, tekrar, set, not) şablonlarda ve planlanmış ileri günlerde günceller. template_id verilmezse hareketi içeren TÜM şablonlara uygulanır.',
    parameters: {
      type: 'OBJECT',
      properties: {
        slug: { type: 'STRING' },
        template_id: { type: 'STRING', description: 'Sadece bu şablonda değiştir (opsiyonel)' },
        weight_kg: { type: 'NUMBER', description: 'Yeni başlangıç ağırlığı (tek el dambılda tek eldeki)' },
        reps: { type: 'NUMBER' },
        rep_top: { type: 'NUMBER' },
        sets: { type: 'NUMBER' },
        duration_sec: { type: 'NUMBER' },
        note: { type: 'STRING', description: 'Kısa hedef notu, örn. "Sonraki Hedef: 12.5 kg"' },
        reason: { type: 'STRING', description: 'Kullanıcıya gösterilecek kısa gerekçe' },
      },
      required: ['slug', 'reason'],
    },
  },
  {
    name: 'add_catalog_exercise',
    description: 'Katalogda olmayan yeni bir egzersiz ekler (ör. otelde yapılabilecek bir hareket). Sonra set_day_plan içinde slug ile kullan.',
    parameters: {
      type: 'OBJECT',
      properties: {
        slug: { type: 'STRING', description: 'küçük-harf-tireli, İngilizce' },
        name: { type: 'STRING', description: 'Türkçe ad' },
        english_name: { type: 'STRING' },
        mode: { type: 'STRING', description: 'weight_reps | duration_sec' },
        execution_type: { type: 'STRING', description: 'bilateral | alternating | unilateral' },
        cue: { type: 'STRING', description: 'Kısa teknik ipucu (Türkçe)' },
        equipment: { type: 'ARRAY', items: { type: 'STRING' } },
        tags: { type: 'ARRAY', items: { type: 'STRING' } },
      },
      required: ['slug', 'name', 'mode', 'equipment'],
    },
  },
];

// The planner thinks before calling tools; with the chat's 2.2k cap the thinking
// used the whole budget and the reply came back empty (finishReason MAX_TOKENS).
const PLANNER_GENERATION_CONFIG = { thinkingConfig: { thinkingLevel: 'MEDIUM' }, maxOutputTokens: 8192 };

function plannerItem(it) {
  const out = { slug: String(it.slug || '') };
  if (it.sets !== undefined) out.sets = Math.max(1, Math.min(10, Math.round(Number(it.sets)) || 1));
  if (it.target_text) out.targetText = String(it.target_text).slice(0, 80);
  if (it.reps !== undefined) out.defaultReps = Number(it.reps);
  if (it.rep_top !== undefined) out.repTargetTop = Number(it.rep_top);
  if (it.weight_kg !== undefined) out.defaultWeight = Number(it.weight_kg);
  if (it.duration_sec !== undefined) out.defaultDurationSec = Number(it.duration_sec);
  if (it.rest_sec !== undefined) out.restSec = Number(it.rest_sec);
  if (it.note) out.nextGoal = String(it.note).slice(0, 120);
  return out;
}

function runPlannerTool(dbManager, call, today) {
  const a = call.args || {};
  if (call.name === 'set_day_plan') {
    const day = a.template_id
      ? { date: a.date, templateId: a.template_id }
      : {
          date: a.date,
          title: a.title,
          subtitle: a.subtitle,
          kind: a.kind,
          hasWarmup: Boolean(a.has_warmup),
          restSecondsDefault: 75,
          items: (a.items || []).map(plannerItem),
        };
    const r = applyPlanChange(dbManager.db, {
      actor: 'coach',
      model: PLANNER_MODEL,
      summary: `${a.date}: ${a.template_id || a.title || 'plan'} — ${a.reason || ''}`.slice(0, 300),
      reason: a.reason || null,
      today,
      dayPlans: [day],
    });
    return { changeId: r.changeId, result: { ok: true } };
  }
  if (call.name === 'set_weekly_template') {
    const lang = getLanguage(dbManager.db);
    const days = st(lang, 'weekdays');
    const r = applyPlanChange(dbManager.db, {
      actor: 'coach',
      model: PLANNER_MODEL,
      summary: st(lang, 'tool.everyWeekday', { day: days[Number(a.weekday)] || a.weekday, rest: `${a.template_id} — ${a.reason || ''}` }).slice(0, 300),
      reason: a.reason || null,
      today,
      weekly: [{ weekday: Number(a.weekday), templateId: a.template_id }],
    });
    return { changeId: r.changeId, result: { ok: true } };
  }
  if (call.name === 'update_exercise_targets') {
    const r = patchExerciseTargets(dbManager.db, {
      actor: 'coach',
      model: PLANNER_MODEL,
      summary: `${a.slug}${a.template_id ? ` (${a.template_id})` : ''}: ${a.reason || st(getLanguage(dbManager.db), 'tool.targetUpdated')}`.slice(0, 300),
      reason: a.reason || null,
      today,
      patches: [a],
    });
    return { changeId: r.changeId, result: { ok: true, applied: r.applied.length } };
  }
  if (call.name === 'add_catalog_exercise') {
    const slug = String(a.slug || '')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .slice(0, 60);
    if (!slug || !a.name) throw new PlanError('slug ve name gerekli');
    const data = {
      slug,
      name: String(a.name).slice(0, 80),
      englishName: String(a.english_name || a.name).slice(0, 80),
      mode: a.mode === 'duration_sec' ? 'duration_sec' : 'weight_reps',
      executionType: ['bilateral', 'alternating', 'unilateral'].includes(a.execution_type) ? a.execution_type : 'bilateral',
      cue: String(a.cue || '').slice(0, 240),
      youtube: `https://www.youtube.com/results?search_query=${encodeURIComponent(a.english_name || a.name)}`,
    };
    dbManager.db
      .prepare(
        `INSERT OR IGNORE INTO exercise_catalog (slug, name, equipment, tags, data, source, created_at)
         VALUES (?, ?, ?, ?, ?, 'coach', ?)`
      )
      .run(slug, data.name, JSON.stringify(a.equipment || ['bodyweight']), JSON.stringify(a.tags || []), JSON.stringify(data), new Date().toISOString());
    return { changeId: null, result: { ok: true, slug } };
  }
  throw new PlanError(`Bilinmeyen araç: ${call.name}`);
}

function plannerCallsKey(today) {
  return `planner_calls_${today}`;
}

function bumpPlannerCalls(dbManager, today) {
  const key = plannerCallsKey(today);
  const row = dbManager.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key);
  const n = Number(row?.value || 0);
  if (n >= MAX_PLANNER_CALLS_PER_DAY) {
    throw new Error(`Planlama limiti doldu (günde ${MAX_PLANNER_CALLS_PER_DAY}). Yarın tekrar dene.`);
  }
  dbManager.db
    .prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(n + 1));
}

function buildPlannerContext(dbManager, today) {
  const history = dbManager.queryWorkoutHistory({ days: 42 });
  const metrics = dbManager.db
    .prepare(
      `SELECT date, weight_kg, waist_cm, steps FROM daily_metrics
       WHERE date >= ? AND (weight_kg IS NOT NULL OR waist_cm IS NOT NULL) ORDER BY date`
    )
    .all(addDays(today, -42));
  const plan = getWeek(dbManager.db, today, 14).map((d) => {
    const p = dbManager.getPlan(d.date);
    return {
      date: d.date,
      day: d.dayName,
      title: p.title,
      kind: p.kind,
      items: p.exercises.map((e) => `${e.slug} ${e.sets}x ${e.targetText || ''}${e.defaultWeight ? ` @${e.defaultWeight}kg` : ''}`.trim()),
    };
  });
  const catalog = getCatalog(dbManager.db).map((c) => `${c.slug} | ${c.name} | ${c.equipment.join('+')} | ${c.tags.join(',')}`);
  const templates = listTemplates(dbManager.db).map((t) => {
    const rows = dbManager.db.prepare('SELECT items FROM plan_templates WHERE id = ?').get(t.id);
    let items = [];
    try {
      items = JSON.parse(rows?.items || '[]');
    } catch {
      // keep empty
    }
    const detail = items
      .map((i) => `${i.slug} ${i.sets ?? ''}x${i.defaultReps ?? ''}${i.defaultWeight !== undefined ? ` @${i.defaultWeight}kg` : ''}${i.defaultDurationSec ? ` ${i.defaultDurationSec}sn` : ''}${i.nextGoal ? ` «${i.nextGoal}»` : ''}`)
      .join('; ');
    return `${t.id}: ${t.title} (${t.kind}) – ${t.subtitle}${detail ? `\n    ${detail}` : ''}`;
  });
  return { history, metrics, plan, catalog, templates, context: getContextForDate(dbManager.db, today) };
}

function plannerSystemPrompt(today) {
  const profile = getProfile();
  return `Sen kullanıcının kişisel antrenman planlayıcısısın (uzman kuvvet & postür koçu). Bugün: ${today}.
PROFİL: ${profile.heightCm} cm, ~${profile.baselineWeightKg} kg. Hedef: ${profile.goal}.${profile.plannerNotes ? ` ${profile.plannerNotes}` : ''}
GÖREV: Verilen göreve göre planı veritabanında güncelle. Yalnızca araçlarla değişiklik yap; geçmiş günlere dokunma.
KURALLAR:
- Kayıtlı geçmişe bak: tamamlanan setler, ağırlık/tekrar ilerlemesi, kaçırılan günler. Progressive overload'ı küçük adımlarla uygula (üst tekrar sınırına ulaşılan harekette ağırlığı artır).
- Haftada 2–3 kuvvet günü, araya kardiyo/mobilite, en az 1 tam dinlenme. Aynı kas grubunu art arda iki gün ağır çalıştırma.
- Ortamdaki ekipmanla yapılamayan hareket yazma (ortam ve katalogdaki ekipman listesine bak). Gerekirse add_catalog_exercise ile yeni hareket ekle.
- Kalıcı ağırlık/tekrar/set hedefi değişikliği için update_exercise_targets kullan (şablonlara işler); set_day_plan yalnızca tek günlük özel program içindir.
- Her değişikliğe kullanıcıya gösterilecek kısa, Türkçe "reason" yaz.
- Aynı hareket farklı günlerde farklı set/tekrar alabilir (örn. bir gün ağır 4×6–8, diğer gün hafif 3×12–15).
- Bitince 2–4 maddelik Türkçe özet yaz: neyi neden değiştirdin.`;
}

export async function runPlannerTurn({ dbManager, task, activeDate, today }) {
  const day = today || activeDate;
  bumpPlannerCalls(dbManager, day);

  const resolvedProject = process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';
  const token = await getVertexAccessToken();
  if (!token) throw new Error('AI kimlik doğrulaması bulunamadı. Cloud Run Vertex AI yetkisini kontrol edin.');
  const endpoint = `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(
    resolvedProject
  )}/locations/global/publishers/google/models/${PLANNER_MODEL}:generateContent`;

  const ctx = buildPlannerContext(dbManager, day);
  const contents = [
    {
      role: 'user',
      parts: [
        {
          text: `GÖREV: ${String(task || '').slice(0, 2000)}

ORTAM: ${JSON.stringify(ctx.context)}
ÖNÜMÜZDEKİ 14 GÜN: ${JSON.stringify(ctx.plan)}
ŞABLONLAR:
${ctx.templates.join('\n')}
KATALOG (slug | ad | ekipman | etiketler):
${ctx.catalog.join('\n')}
SON 6 HAFTA SETLER: ${JSON.stringify(ctx.history).slice(0, 24000)}
VÜCUT ÖLÇÜMLERİ: ${JSON.stringify(ctx.metrics)}`,
        },
      ],
    },
  ];

  const changeIds = [];
  let summary = '';
  for (let round = 0; round < 4; round++) {
    const resp = await hooks.fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: withReplyLanguage(plannerSystemPrompt(day), getLanguage(dbManager.db)) }] },
        contents,
        tools: [{ functionDeclarations: PLANNER_TOOLS }],
        generationConfig: PLANNER_GENERATION_CONFIG,
      }),
    });
    if (!resp.ok) {
      const t = await resp.text().catch(() => '');
      let msg = `Planlayıcı hatası (${resp.status})`;
      try {
        msg = JSON.parse(t)?.error?.message || msg;
      } catch {
        // keep default
      }
      throw new Error(msg);
    }
    const data = await resp.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const calls = parts.filter((p) => p.functionCall).map((p) => p.functionCall);
    const text = parts
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim();
    if (text) summary = text;
    if (!calls.length) break;
    contents.push({ role: 'model', parts });
    const responses = [];
    for (const fc of calls) {
      let result;
      try {
        const out = runPlannerTool(dbManager, fc, day);
        if (out.changeId) changeIds.push(out.changeId);
        result = out.result;
      } catch (err) {
        result = { ok: false, error: err.message };
      }
      responses.push({ functionResponse: { name: fc.name, ...(fc.id ? { id: fc.id } : {}), response: result } });
    }
    contents.push({ role: 'user', parts: responses });
  }
  dbManager.scheduleSync();
  return { summary: summary || (changeIds.length ? 'Plan güncellendi.' : 'Değişiklik gerekmedi.'), changeIds };
}

function isoWeekKey(date) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Once per ISO week: review last week and adjust the next 7 days. */
export async function runWeeklyCheckin({ dbManager, today }) {
  const key = `weekly_checkin_${isoWeekKey(today)}`;
  if (dbManager.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key)) return { ran: false, reason: 'done' };
  const [y, m, d] = today.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7; // Monday = 1
  const lastMonday = addDays(today, -(dow - 1) - 7);
  const lastSunday = addDays(lastMonday, 6);
  const done = dbManager.db
    .prepare(
      `SELECT COUNT(*) AS n FROM exercise_logs el JOIN workout_sessions ws ON ws.id = el.session_id
       WHERE el.completed = 1 AND ws.date BETWEEN ? AND ?`
    )
    .get(lastMonday, lastSunday).n;
  if (!done) return { ran: false, reason: 'no-data' };
  // Mark first so a failure or double tap can't trigger repeated large-model calls.
  dbManager.db.prepare('INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)').run(key, new Date().toISOString());
  const out = await runPlannerTurn({
    dbManager,
    today,
    activeDate: today,
    task: `Haftalık değerlendirme: ${lastMonday} – ${lastSunday} haftasını analiz et (tamamlanan/kaçırılan antrenmanlar, ağırlık-tekrar ilerlemesi, kilo/bel trendi). Buna göre önümüzdeki 7 günün planını (${today} – ${addDays(today, 6)}) gerekiyorsa güncelle. Gereksiz değişiklik yapma.`,
  });
  const msg = dbManager.addCoachMessage({
    role: 'assistant',
    content: `${st(getLanguage(dbManager.db), 'weekly.title')}\n\n${out.summary}`,
    model: PLANNER_MODEL,
    actions: out.changeIds.length ? [st(getLanguage(dbManager.db), 'review.action', { n: out.changeIds.length })] : [],
  });
  return { ran: true, summary: out.summary, changeIds: out.changeIds, messageId: msg.id };
}
