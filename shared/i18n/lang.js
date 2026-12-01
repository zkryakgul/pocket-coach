// Supported interface languages. Everything else normalises to the fallback.
export const LANGS = ['tr', 'en'];

export function normalizeLang(value, fallback = 'en') {
  const v = String(value ?? '').trim().toLowerCase();
  return LANGS.includes(v) ? v : fallback;
}
