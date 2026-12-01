// Text the server writes for the person (chat messages, plan summaries, exports)
// in the app language. The Turkish strings are the original wording.
// The coach and planner prompts stay Turkish; in English mode they get EN_REPLY_LINE.
export const EN_REPLY_LINE =
  'Kullanıcı arayüzü İngilizce: tüm cevaplarını, tool reason/summary alanlarını ve plan başlıklarını İngilizce yaz.';

const STRINGS = {
  tr: {
    'review.title': '🏋️ **Antrenman sonrası ayar**',
    'review.intro': 'Antrenmanda kullandığın ağırlıkları programa işledim:',
    'review.summary': ({ lines }) => `Ağırlıklar antrenmanına göre ayarlandı: ${lines}`,
    'review.reason': ({ date }) => `${date} antrenmanında kullandığın ağırlıklar`,
    'review.coachFailed': ({ error }) => `(Koç ek ayar yapamadı: ${error})`,
    'review.action': ({ n }) => `Plan güncellendi (${n} değişiklik)`,
    'weekly.title': '📅 **Haftalık değerlendirme**',
    'chat.image': '[Görsel gönderildi]',
    'chat.images': '[Görseller gönderildi]',
    'chat.savedTitle': '✅ **Veritabanına kaydedildi:**',
    'chat.totals': ({ date, kcal, protein, water, remKcal, remProtein }) =>
      `📊 **Güncel Toplam (${date}):** ${kcal} kcal | ${protein}g P | Su: ${water} L *(Kalan hedef: ~${remKcal} kcal, ~${remProtein}g P)*`,
    'location.gym': 'Salon',
    'location.home': 'Ev',
    'location.travel': 'Seyahat',
    'context.summary': ({ label, n }) => `${label}: ${n} gün ekipmana göre düzenlendi`,
    'export.notMeasured': 'Ölçülmedi',
    'export.latest': 'son',
    'export.yes': 'Evet',
    'export.no': 'Hayır',
    'export.noSets': '- Kayıtlı set yok',
    'export.noMeals': 'Kayıt yok',
    'export.noNote': 'Not eklenmedi',
    'export.dayLine': ({ date, weight, water, steps }) => `Tarih: ${date} | Kilo: ${weight} | Su: ${water} | Adım: ${steps}`,
    'export.programLine': ({ program, warmup }) => `Program: ${program} | Isınma: ${warmup}`,
    'export.workout': '# ANTRENMAN',
    'export.nutrition': ({ kcal, protein }) => `# BESLENME (Hedef: ${kcal} kcal | ${protein}g P)`,
    'export.totals': ({ kcal, p, c, f }) => `- Toplam: ${kcal} kcal | P: ${p}g | K: ${c}g | Y: ${f}g`,
    'export.meals': ({ list }) => `- Öğünler: ${list}`,
    'export.notes': '# NOTLAR',
    'export.period': ({ start, end }) => `Dönem: Son 7 Gün (${start} -> ${end})`,
    'tool.context': ({ label, n }) => `Ortam: ${label} (${n} gün ekipmana göre uyarlandı)`,
    'tool.meal': ({ name, kcal, protein }) => `Öğün eklendi: ${name} (${kcal} kcal, ${protein}g P)`,
    'tool.weight': ({ v }) => `Kilo: ${v} kg`,
    'tool.waist': ({ v }) => `Bel: ${v} cm`,
    'tool.water': ({ v }) => `Su: ${v} L`,
    'tool.steps': ({ v }) => `Adım: ${v}`,
    'tool.metrics': ({ parts }) => `Metrik güncellendi (${parts})`,
    'tool.exerciseSets': ({ name, n }) => `${name} (${n} set)`,
    'tool.workoutUpdated': ({ program }) => `Antrenman güncellendi (${program})`,
    'tool.workoutSaved': ({ label }) => `Antrenman kaydedildi: ${label}`,
    'tool.everyWeekday': ({ day, rest }) => `Her ${day}: ${rest}`,
    'tool.targetUpdated': 'hedef güncellendi',
    weekdays: ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'],
  },
  en: {
    'review.title': '🏋️ **Post-workout adjustment**',
    'review.intro': 'I put the weights you actually used into your program:',
    'review.summary': ({ lines }) => `Weights adjusted to your workout: ${lines}`,
    'review.reason': ({ date }) => `The weights you used on ${date}`,
    'review.coachFailed': ({ error }) => `(The coach could not make further adjustments: ${error})`,
    'review.action': ({ n }) => `Plan updated (${n} ${n === 1 ? 'change' : 'changes'})`,
    'weekly.title': '📅 **Weekly check-in**',
    'chat.image': '[Image sent]',
    'chat.images': '[Images sent]',
    'chat.savedTitle': '✅ **Saved:**',
    'chat.totals': ({ date, kcal, protein, water, remKcal, remProtein }) =>
      `📊 **Today so far (${date}):** ${kcal} kcal | ${protein}g P | Water: ${water} L *(Left to target: ~${remKcal} kcal, ~${remProtein}g P)*`,
    'location.gym': 'Gym',
    'location.home': 'Home',
    'location.travel': 'Travel',
    'context.summary': ({ label, n }) => `${label}: ${n} ${n === 1 ? 'day' : 'days'} adjusted to the equipment`,
    'export.notMeasured': 'Not measured',
    'export.latest': 'latest',
    'export.yes': 'Yes',
    'export.no': 'No',
    'export.noSets': '- No sets logged',
    'export.noMeals': 'None logged',
    'export.noNote': 'No note',
    'export.dayLine': ({ date, weight, water, steps }) => `Date: ${date} | Weight: ${weight} | Water: ${water} | Steps: ${steps}`,
    'export.programLine': ({ program, warmup }) => `Program: ${program} | Warm-up: ${warmup}`,
    'export.workout': '# WORKOUT',
    'export.nutrition': ({ kcal, protein }) => `# NUTRITION (Target: ${kcal} kcal | ${protein}g P)`,
    'export.totals': ({ kcal, p, c, f }) => `- Total: ${kcal} kcal | P: ${p}g | C: ${c}g | F: ${f}g`,
    'export.meals': ({ list }) => `- Meals: ${list}`,
    'export.notes': '# NOTES',
    'export.period': ({ start, end }) => `Period: last 7 days (${start} -> ${end})`,
    'tool.context': ({ label, n }) => `Setting: ${label} (${n} ${n === 1 ? 'day' : 'days'} adjusted to the equipment)`,
    'tool.meal': ({ name, kcal, protein }) => `Meal added: ${name} (${kcal} kcal, ${protein}g P)`,
    'tool.weight': ({ v }) => `Weight: ${v} kg`,
    'tool.waist': ({ v }) => `Waist: ${v} cm`,
    'tool.water': ({ v }) => `Water: ${v} L`,
    'tool.steps': ({ v }) => `Steps: ${v}`,
    'tool.metrics': ({ parts }) => `Metrics updated (${parts})`,
    'tool.exerciseSets': ({ name, n }) => `${name} (${n} ${n === 1 ? 'set' : 'sets'})`,
    'tool.workoutUpdated': ({ program }) => `Workout updated (${program})`,
    'tool.workoutSaved': ({ label }) => `Workout saved: ${label}`,
    'tool.everyWeekday': ({ day, rest }) => `Every ${day}: ${rest}`,
    'tool.targetUpdated': 'target updated',
    weekdays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  },
};

/** Server text in `lang` ('tr' fallback). */
export function st(lang, key, vars = {}) {
  const v = STRINGS[lang]?.[key] ?? STRINGS.tr[key];
  if (v === undefined) throw new Error(`missing server string ${key}`);
  return typeof v === 'function' ? v(vars) : v;
}

/** The Turkish system prompt, plus the English reply line when the app is in English. */
export function withReplyLanguage(prompt, lang) {
  return lang === 'en' ? `${prompt}\n\n${EN_REPLY_LINE}` : prompt;
}

export const SERVER_STRING_KEYS = { tr: Object.keys(STRINGS.tr), en: Object.keys(STRINGS.en) };
