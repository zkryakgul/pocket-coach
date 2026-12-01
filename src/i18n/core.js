import { normalizeLang } from '../../shared/i18n/lang.js';
import tr from './tr.js';
import en from './en.js';

export const DICTS = { tr, en };
const LOCALES = { tr: 'tr-TR', en: 'en-US' };
export const CACHE_KEY = 'app_lang';
export const PENDING_KEY = 'app_lang_pending';

/**
 * Language before the bundle arrives: the device's last choice, else the language the
 * server wrote into the page (<html data-lang>), else a Turkish browser, else English.
 */
export function initialLang({ cached, pageLang, navigatorLang } = {}) {
  for (const v of [cached, pageLang]) {
    const c = String(v ?? '').toLowerCase();
    if (c === 'tr' || c === 'en') return c;
  }
  return String(navigatorLang ?? '').toLowerCase().startsWith('tr') ? 'tr' : 'en';
}

const warned = new Set();
export function translate(dict, key, vars) {
  const v = dict[key];
  if (v === undefined) {
    if (!warned.has(key)) {
      warned.add(key);
      if (typeof console !== 'undefined') console.warn(`[i18n] missing key: ${key}`);
    }
    return key;
  }
  return typeof v === 'function' ? v(vars || {}) : v;
}

export function makeLangValue(lang, setLang = () => {}) {
  const l = normalizeLang(lang);
  const dict = DICTS[l];
  const locale = LOCALES[l];
  return {
    lang: l,
    locale,
    setLang,
    t: (key, vars) => translate(dict, key, vars),
    fmtNum: (n, opts) => Number(n).toLocaleString(locale, opts),
    fmtDate: (d, opts) => new Date(d).toLocaleDateString(locale, opts),
  };
}

// The app re-renders top-down on a language switch (no memoised components), so
// components and helpers read the active language from here; App sets it on render.
let active = makeLangValue('en');
export function setActiveLang(lang) {
  if (active.lang !== lang) active = makeLangValue(lang);
}
export const getLang = () => active.lang;
export const t = (key, vars) => active.t(key, vars);
export const fmtNum = (n, opts) => active.fmtNum(n, opts);
export const fmtDate = (d, opts) => active.fmtDate(d, opts);
