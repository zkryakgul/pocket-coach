import { normalizeLang, LANGS } from '../shared/i18n/lang.js';
import { getProfile } from './profile.js';

// The interface language is one setting per install, kept on the server so that
// background coach messages (post-workout review, weekly check-in) use it too.
const KEY = 'ui_language';

export function getLanguage(db) {
  const fallback = normalizeLang(getProfile().language, 'en');
  let row;
  try {
    row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(KEY);
  } catch {
    return fallback; // a database without app_meta (plan-only test schemas)
  }
  return row ? normalizeLang(row.value, fallback) : fallback;
}

export function setLanguage(db, lang) {
  const v = String(lang ?? '').trim().toLowerCase();
  if (!LANGS.includes(v)) throw new Error(`Unsupported language: ${lang}`);
  db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, v);
  return v;
}
