import { useCallback, useEffect, useState } from 'react';

const KEY = 'zek-theme'; // 'system' | 'light' | 'dark'
const ORDER = ['system', 'light', 'dark'];
const BAR = { light: '#f4f2ec', dark: '#0e0e0c' };

function readPref() {
  try {
    const v = localStorage.getItem(KEY);
    return ORDER.includes(v) ? v : 'system';
  } catch {
    return 'system';
  }
}

function systemDark() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
}

/** Applies the preference to <html data-theme> and the browser bar colour. */
export function applyTheme(pref) {
  const root = document.documentElement;
  const resolved = pref === 'system' ? (systemDark() ? 'dark' : 'light') : pref;
  if (pref === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', pref);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', BAR[resolved]);
  return resolved;
}

export function useTheme() {
  const [pref, setPref] = useState(readPref);
  const [resolved, setResolved] = useState(() => (typeof document === 'undefined' ? 'dark' : applyTheme(readPref())));

  useEffect(() => {
    setResolved(applyTheme(pref));
    try {
      localStorage.setItem(KEY, pref);
    } catch {
      // private mode: the choice just isn't remembered
    }
    if (pref !== 'system' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setResolved(applyTheme('system'));
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [pref]);

  const cycle = useCallback(() => setPref((p) => ORDER[(ORDER.indexOf(p) + 1) % ORDER.length]), []);
  return { pref, resolved, setPref, cycle };
}
