// The person the app is set up for: body numbers, daily targets, diet rules and
// notes the AI coach should know. Nothing personal lives in the repository: the
// real profile is a JSON object supplied at runtime (env USER_PROFILE_JSON, or
// data/profile.json for local development) and merged over these neutral defaults.

export const DEFAULT_MEAL_PRESETS = [
  { id: 'chicken-breast', name: 'Izgara tavuk göğsü (150 g)', tag: 'Protein', calories: 248, protein_g: 46, carbs_g: 0, fat_g: 5 },
  { id: 'boiled-eggs', name: '2 haşlanmış yumurta', tag: 'Protein', calories: 140, protein_g: 12, carbs_g: 1, fat_g: 10 },
  { id: 'whey-shake', name: 'Whey protein (1 ölçek, su ile)', tag: 'Shake', calories: 120, protein_g: 24, carbs_g: 3, fat_g: 2 },
  { id: 'greek-yogurt', name: 'Süzme yoğurt (200 g)', tag: 'Süt ürünü', calories: 146, protein_g: 20, carbs_g: 8, fat_g: 4 },
  { id: 'tuna-water', name: 'Ton balığı, suda (1 kutu)', tag: 'Protein', calories: 110, protein_g: 25, carbs_g: 0, fat_g: 1 },
  { id: 'oats-milk', name: 'Yulaf (50 g) + süt (200 ml)', tag: 'Kahvaltı', calories: 290, protein_g: 15, carbs_g: 40, fat_g: 8 },
  { id: 'chicken-rice-bowl', name: 'Tavuklu pirinç kasesi', tag: 'Ana öğün', calories: 550, protein_g: 40, carbs_g: 65, fat_g: 12 },
];

export const DEFAULT_PROFILE = {
  // Interface language until it is switched in the app: 'tr' or 'en'.
  language: 'en',
  heightCm: 175,
  baselineWeightKg: 80,
  weeklyLossTargetKg: [0.4, 0.6],
  goal: 'Recomposition: haftada 0.4–0.6 kg yağ kaybı + kas kazanımı',
  targets: {
    caloriesMin: 2100,
    caloriesMax: 2300,
    caloriesTarget: 2200,
    proteinMin: 140,
    proteinMax: 160,
    proteinTarget: 150,
    carbsTarget: 240,
    fatTarget: 65,
    waterMin: 2.5,
    waterMax: 3.5,
    waterTarget: 3.0,
    stepsTarget: 8000,
  },
  // Free text for the coach / planner prompts (conditions, diet rules, routine).
  coachFocus: 'Fitness, Postür ve Beslenme',
  coachNotes: [],
  plannerNotes: '',
  // What posture photos are judged against.
  postureGoals: '1: Genel duruş ve simetri, 2: Omuz ve boyun duruşu, 3: Karın/bel çevresi ve recomposition',
  // Foods shown as "avoid" and words whose presets are never suggested.
  avoidFoods: [],
  excludeFoods: [],
  mealPresetsTitle: 'Hızlı Ekle',
  mealPresetsReferenceTitle: 'Hazır öğün referansları',
  mealPresets: DEFAULT_MEAL_PRESETS,
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Merge a partial profile over the defaults (objects deep, arrays replaced). */
export function resolveProfile(partial) {
  const out = { ...DEFAULT_PROFILE, targets: { ...DEFAULT_PROFILE.targets } };
  if (!isPlainObject(partial)) return out;
  for (const [k, v] of Object.entries(partial)) {
    if (v === undefined || v === null) continue;
    if (k === 'targets' && isPlainObject(v)) out.targets = { ...out.targets, ...v };
    else out[k] = v;
  }
  if (!Array.isArray(out.mealPresets) || !out.mealPresets.length) out.mealPresets = DEFAULT_MEAL_PRESETS;
  return out;
}

/** Presets the coach may suggest (drops anything matching excludeFoods). */
export function suggestablePresets(profile) {
  const words = (profile.excludeFoods || []).map((w) => String(w).toLowerCase()).filter(Boolean);
  return (profile.mealPresets || []).filter((m) => !words.some((w) => String(m.name).toLowerCase().includes(w)));
}
