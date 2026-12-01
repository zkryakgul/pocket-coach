import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  LineChart,
  Loader2,
  Moon,
  Share,
  Sun,
  SunMoon,
  Sparkles,
  Trash2,
  Utensils,
  WifiOff,
  Zap,
} from 'lucide-react';
import WorkoutView from './components/WorkoutView.jsx';
import RestTimerBar from './components/RestTimerBar.jsx';
import ExportModal from './components/ExportModal.jsx';
import PinLockScreen from './components/PinLockScreen.jsx';
import { setVoiceLang, unlockAudio } from './audio/voiceCues.js';
import { useVisualViewport } from './hooks/useVisualViewport.js';
import { useTheme } from './hooks/useTheme.js';
import { isWorkoutComplete } from './workout/flow.js';
import { LangProvider } from './i18n/index.jsx';
import { localizeBundle } from '../shared/i18n/localize.js';
import { CACHE_KEY, PENDING_KEY, fmtDate, getLang, initialLang, makeLangValue, setActiveLang, t } from './i18n/core.js';

const CoachView = lazy(() => import('./components/CoachView.jsx'));
const NutritionView = lazy(() => import('./components/NutritionView.jsx'));
const MetricsView = lazy(() => import('./components/MetricsView.jsx'));

const TAB_ORDER = ['workout', 'coach', 'nutrition', 'metrics'];
const NAV_ITEMS = [
  { id: 'workout', labelKey: 'nav.workout', Icon: Dumbbell },
  { id: 'coach', labelKey: 'nav.coach', Icon: Bot },
  { id: 'nutrition', labelKey: 'nav.nutrition', Icon: Utensils },
  { id: 'metrics', labelKey: 'nav.metrics', Icon: LineChart },
];
const TR_MONTHS = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const TR_DAYS = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];

function formatHeaderDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (getLang() !== 'tr') return fmtDate(Date.UTC(y, m - 1, d), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${TR_DAYS[wd]} ${d} ${TR_MONTHS[m - 1]}`;
}
const OFFLINE_QUEUE_KEY = 'zek_offline_queue_v1';

function newClientId() {
  try {
    if (crypto?.randomUUID) return crypto.randomUUID();
  } catch {
    // fall through
  }
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const COACH_MODEL_OPTIONS = [
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    shortLabel: '3.8 Flash',
    subtitle: 'Hızlı & ekonomik günlük kayıt',
    frontier: false,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    shortLabel: '4 Hydrogen',
    subtitle: 'Dengeli detaylı analiz & menü',
    frontier: false,
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    shortLabel: '4 Neon',
    subtitle: 'Derin postür & biyomekanik koçu',
    frontier: true,
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    shortLabel: '4 Carbon',
    subtitle: 'Maksimum muhakeme & programlama',
    frontier: true,
  },
];

function readOfflineQueue() {
  try {
    return JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
  } catch {
    return [];
  }
}

function writeOfflineQueue(items) {
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items));
  } catch {
    // storage full
  }
}

function todayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftIsoDate(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function safeStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeStorageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode
  }
}
function safeStorageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // private mode
  }
}

export default function App() {
  const [authState, setAuthState] = useState({ checked: false, locked: false });
  const theme = useTheme();
  // Interface language: the server holds it; the device caches it for the first paint.
  const [lang, setLangState] = useState(() =>
    initialLang({
      cached: safeStorageGet(CACHE_KEY),
      pageLang: document.documentElement.dataset.lang,
      navigatorLang: navigator.language,
    })
  );
  const postLanguage = useCallback(async (next) => {
    try {
      const res = await fetch('/api/settings/language', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: next }),
      });
      if (res.ok) safeStorageRemove(PENDING_KEY);
    } catch {
      // offline: stays pending and is retried when the next bundle arrives
    }
  }, []);
  const switchLang = useCallback(
    (next) => {
      setLangState(next);
      safeStorageSet(CACHE_KEY, next);
      safeStorageSet(PENDING_KEY, '1');
      postLanguage(next);
    },
    [postLanguage]
  );
  const langValue = useMemo(() => makeLangValue(lang, switchLang), [lang, switchLang]);
  setActiveLang(lang);
  setVoiceLang(lang);
  const [focusOpen, setFocusOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(todayIso);
  const [pendingProgramPill, setPendingProgramPill] = useState(null);
  const [overrideProgram, setOverrideProgram] = useState(null);
  const [activeTab, setActiveTab] = useState('workout');
  const isChatLayout = activeTab === 'coach';
  // Coach tab is a chat: pin the whole shell to the visible screen (keyboard-aware)
  const keyboardOpen = useVisualViewport(isChatLayout);
  const [stageFade, setStageFade] = useState('in'); // 'in' | 'out'

  const [bundle, setBundle] = useState(() => {
    try {
      const cached = localStorage.getItem(`zek_bundle_${todayIso()}`);
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(!bundle);
  // Adopt the server's language unless this device has a switch that hasn't reached it yet.
  const serverLang = bundle?.language;
  // Built-in exercise/program text shown in the active language; the raw bundle stays as the server sent it.
  const viewBundle = useMemo(() => localizeBundle(bundle, lang), [bundle, lang]);
  useEffect(() => {
    if (!serverLang) return;
    if (safeStorageGet(PENDING_KEY)) {
      if (serverLang !== lang) postLanguage(lang);
      else safeStorageRemove(PENDING_KEY);
      return;
    }
    if (serverLang !== lang) {
      setLangState(serverLang);
      safeStorageSet(CACHE_KEY, serverLang);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverLang]);
  const [syncState, setSyncState] = useState('idle'); // 'idle' | 'saving' | 'saved' | 'offline'
  const [offlineCount, setOfflineCount] = useState(() => readOfflineQueue().length);
  const [restTimer, setRestTimer] = useState(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [coachModel, setCoachModel] = useState(
    () => localStorage.getItem('zek_coach_model_v2') || 'gemini-3.8-flash'
  );
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [coachHasMessages, setCoachHasMessages] = useState(false);
  const [clearChatSeq, setClearChatSeq] = useState(0);

  const savedTimerRef = useRef(null);
  const savingDelayTimerRef = useRef(null);
  const transitionSeqRef = useRef(0);
  const modelDropdownRef = useRef(null);

  const cacheBundle = (dateStr, data, isOverride = false) => {
    try {
      if (data && !isOverride) {
        localStorage.setItem(`zek_bundle_${dateStr}`, JSON.stringify(data));
      }
    } catch {
      // ignore
    }
  };

  const enqueueOffline = (reqItem) => {
    // A workout snapshot supersedes any older queued snapshot of the same day,
    // so never keep (and later replay) an outdated one.
    const isWorkout = (it) => it.url === '/api/workout' && it.method === 'POST';
    const sameDay = (it) =>
      isWorkout(it) &&
      isWorkout(reqItem) &&
      it.body?.date === reqItem.body?.date &&
      it.body?.program_type === reqItem.body?.program_type;
    const next = [...readOfflineQueue().filter((it) => !sameDay(it)), reqItem];
    writeOfflineQueue(next);
    setOfflineCount(next.length);
    setSyncState('offline');
  };

  // Only show 'Kaydediliyor' in header if request takes >300ms (zero micro-flicker!)
  const markSaving = () => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    if (savingDelayTimerRef.current) clearTimeout(savingDelayTimerRef.current);
    savingDelayTimerRef.current = setTimeout(() => {
      setSyncState('saving');
    }, 300);
  };

  const markSaved = () => {
    if (savingDelayTimerRef.current) clearTimeout(savingDelayTimerRef.current);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    setSyncState('saved');
    savedTimerRef.current = setTimeout(() => setSyncState('idle'), 1300);
  };

  const clearSyncTimers = () => {
    if (savingDelayTimerRef.current) clearTimeout(savingDelayTimerRef.current);
    setSyncState('idle');
  };

  const checkAuth = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      const data = await res.json();
      setAuthState({
        checked: true,
        locked: Boolean(data.required && !data.authenticated),
      });
    } catch {
      setAuthState({ checked: true, locked: false });
    }
  }, []);

  // iOS only lets audio/speech start from a user gesture. Timers fire cues later
  // (often after an await), so keep the audio session unlocked on every tap.
  useEffect(() => {
    // The in-app API key option was removed (Vertex AI via the service account only);
    // drop any key an older version may have left on this phone.
    try {
      localStorage.removeItem('zek_gemini_key');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const onTap = () => unlockAudio();
    window.addEventListener('pointerdown', onTap, { passive: true });
    return () => window.removeEventListener('pointerdown', onTap);
  }, []);

  useEffect(() => {
    checkAuth();
    // Preload lazy tabs right after mount so tab taps never stall
    const preloadTimer = setTimeout(() => {
      import('./components/CoachView.jsx')
        .then((mod) => {
          if (mod.preloadCoachSession) mod.preloadCoachSession();
        })
        .catch(() => {});
      import('./components/NutritionView.jsx').catch(() => {});
      import('./components/MetricsView.jsx').catch(() => {});
    }, 250);
    return () => clearTimeout(preloadTimer);
  }, [checkAuth]);

  const fetchDayData = useCallback(async (dateStr, progOverride) => {
    // today: the phone's date, so the week strip starts at today (server runs in UTC)
    const params = new URLSearchParams({ date: dateStr, today: todayIso() });
    const res = await fetch(`/api/day?${params.toString()}`);
    if (res.status === 401) {
      setAuthState({ checked: true, locked: true });
      return null;
    }
    if (!res.ok) throw new Error('fetch failed');
    return res.json();
  }, []);

  // Once per app start: the server runs the weekly plan review if this ISO week
  // hasn't had one yet (cheap no-op otherwise). Fire and forget.
  const weeklyCheckinStartedRef = useRef(false);
  const runWeeklyCheckinOnce = () => {
    if (weeklyCheckinStartedRef.current) return;
    weeklyCheckinStartedRef.current = true;
    fetch('/api/plan/weekly-checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ today: todayIso() }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(async (d) => {
        if (!d?.ran) return;
        const day = await fetchDayData(selectedDate).catch(() => null);
        if (day) {
          setBundle(day);
          cacheBundle(selectedDate, day);
        }
        const mod = await import('./components/CoachView.jsx').catch(() => null);
        mod?.preloadCoachSession?.(true);
      })
      .catch(() => {});
  };

  // When a workout is finished the server writes the weights actually used back into
  // the plan and the planner adjusts related exercises (once per date, server-side).
  const reviewRequestedRef = useRef(new Set());
  const requestWorkoutReview = (date) => {
    if (reviewRequestedRef.current.has(date)) return;
    reviewRequestedRef.current.add(date);
    fetch(`/api/workout/${date}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ today: todayIso() }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(async (d) => {
        if (!d?.ran) return;
        const mod = await import('./components/CoachView.jsx').catch(() => null);
        mod?.preloadCoachSession?.(true);
      })
      .catch(() => reviewRequestedRef.current.delete(date));
  };
  const yesterdayIso = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const maybeReview = (b) => {
    if (!b?.date) return;
    if (b.date !== todayIso() && b.date !== yesterdayIso()) return;
    if (isWorkoutComplete(b)) requestWorkoutReview(b.date);
  };

  // Initial load on unlock
  useEffect(() => {
    if (!authState.checked || authState.locked) return;
    fetchDayData(selectedDate, overrideProgram)
      .then((data) => {
        if (data) {
          setBundle(data);
          cacheBundle(selectedDate, data, Boolean(overrideProgram));
          runWeeklyCheckinOnce();
          maybeReview(data);
        }
        setLoading(false);
      })
      .catch(() => {
        // Offline start (no signal in the gym): show the last copy saved on this
        // phone; changes go to the offline queue and sync when back online.
        try {
          const cached = localStorage.getItem(`zek_bundle_${selectedDate}`);
          if (cached) setBundle(JSON.parse(cached));
        } catch {
          // no usable cache
        }
        setLoading(false);
        setSyncState('offline');
      });
  }, [authState.checked, authState.locked]);

  const refreshBundleSilently = useCallback(async () => {
    try {
      const data = await fetchDayData(selectedDate, overrideProgram);
      if (data) {
        setBundle(data);
        cacheBundle(selectedDate, data, Boolean(overrideProgram));
      }
    } catch {
      // ignore
    }
  }, [selectedDate, overrideProgram, fetchDayData]);

  const flushOfflineQueue = useCallback(async () => {
    const queue = readOfflineQueue();
    if (queue.length === 0) return;
    setSyncState('saving');
    const remaining = [];
    for (const item of queue) {
      try {
        const res = await fetch(item.url, {
          method: item.method,
          headers: item.body ? { 'Content-Type': 'application/json' } : undefined,
          body: item.body ? JSON.stringify(item.body) : undefined,
        });
        if (!res.ok && res.status >= 500) {
          remaining.push(item);
        }
      } catch {
        remaining.push(item);
      }
    }
    writeOfflineQueue(remaining);
    setOfflineCount(remaining.length);
    if (remaining.length === 0) {
      await refreshBundleSilently();
      markSaved();
    } else {
      setSyncState('offline');
    }
  }, [refreshBundleSilently]);

  useEffect(() => {
    window.addEventListener('online', flushOfflineQueue);
    if (navigator.onLine && readOfflineQueue().length > 0) {
      flushOfflineQueue();
    }
    return () => window.removeEventListener('online', flushOfflineQueue);
  }, [flushOfflineQueue]);

  // Refresh live bundle automatically whenever PWA returns to foreground on iPhone
  useEffect(() => {
    if (!authState.checked || authState.locked) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshBundleSilently();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [authState.checked, authState.locked, refreshBundleSilently]);

  // Close Gemini model dropdown when tapping outside or pressing Escape
  useEffect(() => {
    if (!modelMenuOpen) return;
    const onPointerDown = (e) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target)) {
        setModelMenuOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setModelMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [modelMenuOpen]);

  const handleSelectCoachModel = (id) => {
    setCoachModel(id);
    localStorage.setItem('zek_coach_model_v2', id);
    setModelMenuOpen(false);
  };

  if (!authState.checked) {
    return (
      <div className="min-h-dvh bg-bg text-muted flex items-center justify-center gap-2 text-sm">
        <Loader2 className="w-4 h-4 animate-spin text-accent-ink" />
        <span>{t('app.loading')}</span>
      </div>
    );
  }

  if (authState.locked) {
    return (
      <LangProvider value={langValue}>
        <PinLockScreen
          onUnlocked={() => {
            setAuthState({ checked: true, locked: false });
          }}
        />
      </LangProvider>
    );
  }

  // Silky fade-out -> fetch/swap -> fade-in for Date & Program transitions (ZERO double-render or header flicker!)
  const transitionToDateAndProgram = async (nextDate, nextProgOverride, nextTab = activeTab) => {
    const seq = ++transitionSeqRef.current;
    setPendingProgramPill(nextProgOverride);
    setStageFade('out');

    try {
      const [data] = await Promise.all([
        fetchDayData(nextDate, nextProgOverride),
        wait(135), // let soft fade-out complete smoothly in parallel with network fetch
      ]);
      if (seq !== transitionSeqRef.current) return;

      setSelectedDate(nextDate);
      setOverrideProgram(nextProgOverride);
      if (nextTab !== activeTab) {
        setActiveTab(nextTab);
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
      if (data) {
        setBundle(data);
        cacheBundle(nextDate, data, Boolean(nextProgOverride));
      }
    } catch {
      setSyncState('offline');
    } finally {
      if (seq === transitionSeqRef.current) {
        setPendingProgramPill(null);
        requestAnimationFrame(() => setStageFade('in'));
      }
    }
  };

  const handleChangeDate = (nextDate) => {
    if (nextDate === selectedDate && !overrideProgram) return;
    transitionToDateAndProgram(nextDate, null, activeTab);
  };

  // Plan edits (manual day pick, context, undo, seen). Each carries an op id so an
  // offline replay is applied once.
  const handlePlanAction = async (url, payload = {}) => {
    const body = { ...payload, date: selectedDate, today: todayIso(), op_id: payload.op_id || newClientId() };
    markSaving();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        markSaved();
        return { ok: false, error: data.error || t('app.planUpdateFailed') };
      }
      if (data.bundle) {
        setBundle(data.bundle);
        cacheBundle(selectedDate, data.bundle);
      }
      markSaved();
      return { ok: true, ...data };
    } catch {
      clearSyncTimers();
      enqueueOffline({ url, method: 'POST', body });
      return { ok: false, offline: true, error: t('app.offlineQueued') };
    }
  };

  const handleSelectTab = async (nextTab) => {
    if (nextTab === activeTab) return;
    setModelMenuOpen(false);
    const seq = ++transitionSeqRef.current;
    setStageFade('out');
    await wait(120);
    if (seq !== transitionSeqRef.current) return;
    setActiveTab(nextTab);
    if (nextTab !== 'coach') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setStageFade('in'));
    });
  };

  const handleSaveWorkout = async (payload) => {
    markSaving();
    try {
      const res = await fetch('/api/workout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('save failed');
      const data = await res.json();
      if (data.bundle) {
        setBundle(data.bundle);
        cacheBundle(selectedDate, data.bundle, Boolean(overrideProgram));
        maybeReview(data.bundle);
      }
      markSaved();
    } catch {
      clearSyncTimers();
      enqueueOffline({ url: '/api/workout', method: 'POST', body: payload });
    }
  };

  const handleAddMeal = async (rawPayload) => {
    // One id per meal, kept in the offline queue: a replay can never add it twice
    const payload = { ...rawPayload, client_id: rawPayload.client_id || newClientId() };
    markSaving();
    const tempId = `opt-${Date.now()}`;
    setBundle((prev) =>
      prev
        ? {
            ...prev,
            nutritionLogs: [...(prev.nutritionLogs || []), { id: tempId, ...payload }],
          }
        : prev
    );

    try {
      const body = { ...payload, program: overrideProgram };
      const res = await fetch('/api/nutrition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error('meal failed');
      const data = await res.json();
      if (data.bundle) {
        setBundle(data.bundle);
        cacheBundle(selectedDate, data.bundle, Boolean(overrideProgram));
      }
      markSaved();
    } catch {
      clearSyncTimers();
      enqueueOffline({ url: '/api/nutrition', method: 'POST', body: payload });
    }
  };

  const handleDeleteMeal = async (id) => {
    markSaving();
    setBundle((prev) =>
      prev
        ? {
            ...prev,
            nutritionLogs: (prev.nutritionLogs || []).filter((m) => m.id !== id),
          }
        : prev
    );

    try {
      const params = new URLSearchParams({ date: selectedDate });
      if (overrideProgram) params.set('program', overrideProgram);
      const url = `/api/nutrition/${id}?${params.toString()}`;
      const res = await fetch(url, { method: 'DELETE' });
      if (!res.ok) throw new Error('delete failed');
      const data = await res.json();
      if (data.bundle) {
        setBundle(data.bundle);
        cacheBundle(selectedDate, data.bundle, Boolean(overrideProgram));
      }
      markSaved();
    } catch {
      clearSyncTimers();
      enqueueOffline({ url: `/api/nutrition/${id}`, method: 'DELETE' });
    }
  };

  const handleUpdateMetrics = async (rawPayload) => {
    // Stamp the edit time now: if this request is queued offline and replayed
    // later, the server ignores it for any field edited more recently.
    const payload = { ...rawPayload, updated_at: Date.now() };
    markSaving();
    setBundle((prev) =>
      prev
        ? {
            ...prev,
            metrics: {
              ...prev.metrics,
              ...(payload.water_liters !== undefined ? { water_liters: payload.water_liters } : {}),
              ...(payload.weight_kg !== undefined ? { weight_kg: payload.weight_kg } : {}),
              ...(payload.waist_cm !== undefined ? { waist_cm: payload.waist_cm } : {}),
              ...(payload.steps !== undefined ? { steps: payload.steps } : {}),
            },
          }
        : prev
    );

    try {
      const body = { ...payload, program: overrideProgram };
      const res = await fetch('/api/metrics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error('metrics failed');
      const data = await res.json();
      if (data.bundle) {
        setBundle(data.bundle);
        cacheBundle(selectedDate, data.bundle, Boolean(overrideProgram));
      }
      markSaved();
    } catch {
      clearSyncTimers();
      enqueueOffline({ url: '/api/metrics', method: 'POST', body: payload });
    }
  };

  const startRestTimer = (seconds, label) => {
    setRestTimer({
      totalSec: seconds,
      endTimeMs: Date.now() + seconds * 1000,
      label,
      notified: false,
    });
  };

  const adjustRestTimer = (deltaSec) => {
    setRestTimer((prev) => {
      if (!prev) return null;
      const base = Math.max(Date.now(), prev.endTimeMs);
      return {
        ...prev,
        totalSec: prev.totalSec + deltaSec,
        endTimeMs: base + deltaSec * 1000,
        notified: false,
      };
    });
  };

  const resetRestTimerDuration = (seconds) => {
    setRestTimer((prev) => ({
      totalSec: seconds,
      endTimeMs: Date.now() + seconds * 1000,
      label: prev?.label || t('rest.timer'),
      notified: false,
    }));
  };

  const isToday = selectedDate === todayIso();
  const activeTabIndex = Math.max(0, TAB_ORDER.indexOf(activeTab));
  const activeCoachModelMeta =
    COACH_MODEL_OPTIONS.find((m) => m.id === coachModel) || COACH_MODEL_OPTIONS[0];

  return (
    <LangProvider value={langValue}>
    {/* iOS home-screen apps only paint as far as the document's own height
        (clientHeight = screen - top safe area). The chat shell is fixed, so give
        the document a full-screen-tall canvas or the bottom 62pt stays unpainted. */}
    {isChatLayout && <div aria-hidden="true" className="chat-canvas" />}
    <div
      data-kb={isChatLayout && keyboardOpen ? '1' : undefined}
      className={
        isChatLayout
          ? 'chat-shell bg-bg text-ink flex flex-col overflow-hidden'
          : 'min-h-dvh bg-bg text-ink flex flex-col overflow-x-clip'
      }
    >
      {/* Sticky Mobile Header (Dynamic Island safe-area aware + Gemini Top Model Dropdown on Coach tab) */}
      <header className="sticky top-0 z-30 bg-bg/90 backdrop-blur-md border-b border-line pt-safe">
        <div className="max-w-xl mx-auto px-4 pb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-0.5 -ml-2">
            <button
              type="button"
              onClick={() => handleChangeDate(shiftIsoDate(selectedDate, -1))}
              aria-label={t('app.prevDay')}
              className="w-10 h-10 rounded-full flex items-center justify-center text-muted active:bg-surface-2"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <label className="relative px-1 cursor-pointer min-w-[7.5rem] text-center">
              <div className="font-display text-xl font-bold leading-none text-ink">
                {isToday ? t('app.today') : formatHeaderDate(selectedDate)}
              </div>
              <div className="text-[11px] text-muted tabular-nums mt-0.5">
                {isToday
                  ? formatHeaderDate(selectedDate)
                  : getLang() === 'tr'
                    ? viewBundle?.scheduledProgram?.dayName || ' '
                    : fmtDate(`${selectedDate}T12:00:00Z`, { weekday: 'long', timeZone: 'UTC' })}
              </div>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => e.target.value && handleChangeDate(e.target.value)}
                className="absolute inset-0 opacity-0 cursor-pointer"
                aria-label={t('app.pickDate')}
              />
            </label>
            <button
              type="button"
              onClick={() => handleChangeDate(shiftIsoDate(selectedDate, 1))}
              aria-label={t('app.nextDay')}
              className="w-10 h-10 rounded-full flex items-center justify-center text-muted active:bg-surface-2"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
            {!isToday && (
              <button
                type="button"
                onClick={() => handleChangeDate(todayIso())}
                className="ml-1 h-8 px-3 rounded-full bg-surface-2 text-ink-2 text-xs font-semibold"
              >
                {t('app.backToToday')}
              </button>
            )}
          </div>

          <div className="flex items-center gap-0.5 -mr-2">
            {(syncState !== 'idle' || offlineCount > 0) && (
              <button
                type="button"
                onClick={offlineCount > 0 ? flushOfflineQueue : undefined}
                className={`h-8 px-2.5 rounded-full text-[11px] font-semibold whitespace-nowrap flex items-center gap-1 animate-panel-enter ${
                  syncState === 'offline' || offlineCount > 0
                    ? 'bg-warn/15 text-warn-ink'
                    : syncState === 'saved'
                    ? 'text-accent-ink'
                    : 'text-info-ink'
                }`}
              >
                {syncState === 'offline' || offlineCount > 0 ? (
                  <>
                    <WifiOff className="w-3.5 h-3.5" />
                    <span>{t('app.queue', { n: offlineCount })}</span>
                  </>
                ) : syncState === 'saved' ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>{t('app.saved')}</span>
                  </>
                ) : (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('app.saving')}</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => switchLang(lang === 'tr' ? 'en' : 'tr')}
              aria-label={langValue.t('lang.switchLabel')}
              title={langValue.t('lang.switchLabel')}
              className="w-10 h-10 rounded-full flex items-center justify-center text-muted active:bg-surface-2 text-[12px] font-extrabold tracking-wide"
            >
              {langValue.t('lang.switchTo')}
            </button>
            <button
              type="button"
              onClick={theme.cycle}
              aria-label={t('theme.aria', { mode: t(`theme.${theme.pref}`) })}
              title={t('theme.title', { mode: t(`theme.${theme.pref}`) })}
              className="w-10 h-10 rounded-full flex items-center justify-center text-muted active:bg-surface-2"
            >
              {theme.pref === 'light' ? <Sun className="w-5 h-5" /> : theme.pref === 'dark' ? <Moon className="w-5 h-5" /> : <SunMoon className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={() => setExportOpen(true)}
              aria-label={t('app.export')}
              title={t('app.export')}
              className="w-10 h-10 rounded-full flex items-center justify-center text-muted active:bg-surface-2"
            >
              <Share className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Pinned Gemini-Style Top Model Switcher Bar when on AI Coach tab */}
        {activeTab === 'coach' && (
          <div className="max-w-xl mx-auto px-3.5 pb-2.5 pt-0.5 flex items-center justify-between gap-2 border-t border-line/50">
            {/* Model is picked automatically: Flash for chat, Neon for planning/analysis */}
            <div className="inline-flex items-center gap-1.5 pl-2.5 pr-3 py-1.5 rounded-full bg-surface/95 border border-line-strong/80 text-[11px] font-semibold text-ink-2">
              <Sparkles className="w-3.5 h-3.5 text-accent-ink" />
              <span>{t('coach.autoModel')}</span>
              <span className="text-faint">{t('coach.autoModelHint')}</span>
            </div>

            {coachHasMessages && (
              <button
                type="button"
                onClick={() => setClearChatSeq((s) => s + 1)}
                title={t('coach.clearHistory')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-surface/80 border border-line text-[11px] font-semibold text-muted hover:text-danger-ink active:scale-95 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('coach.clear')}</span>
              </button>
            )}
          </div>
        )}
      </header>

      {/* Main Content with Silky Fade-Out / Fade-In Stage */}
      <main
        className={
          isChatLayout
            ? 'flex-1 min-h-0 max-w-xl w-full mx-auto px-3.5 pt-2 flex flex-col'
            : 'flex-1 max-w-xl w-full mx-auto px-3.5 pt-3.5 pb-36'
        }
      >
        {loading || !bundle ? (
          <div className="py-16 flex items-center justify-center gap-2 text-sm text-muted">
            <Loader2 className="w-4 h-4 animate-spin text-accent-ink" />
            <span>{t('app.loading')}</span>
          </div>
        ) : (
          <div
            className={`smooth-stage ${isChatLayout ? 'flex-1 min-h-0 flex flex-col' : ''}`}
            data-fading={stageFade}
          >
            {activeTab === 'workout' && (
              <WorkoutView
                bundle={viewBundle}
                onSelectDate={handleChangeDate}
                onPlanAction={handlePlanAction}
                todayStr={todayIso()}
                onSaveWorkout={handleSaveWorkout}
                onStartRestTimer={startRestTimer}
                onMediaUpdated={refreshBundleSilently}
                restTimer={restTimer}
                onAdjustRest={adjustRestTimer}
                onSkipRest={() => setRestTimer(null)}
                onFocusChange={setFocusOpen}
              />
            )}

            {activeTab === 'coach' && (
              <Suspense fallback={null}>
                <CoachView
                  activeDate={selectedDate}
                  selectedModel={coachModel}
                  clearChatSignal={clearChatSeq}
                  onMessagesCountChange={(cnt) => setCoachHasMessages(cnt > 0)}
                  onDataMutated={refreshBundleSilently}
                />
              </Suspense>
            )}

            {activeTab === 'nutrition' && (
              <Suspense fallback={null}>
                <NutritionView
                  bundle={viewBundle}
                  onAddMeal={handleAddMeal}
                  onDeleteMeal={handleDeleteMeal}
                  onUpdateMetrics={handleUpdateMetrics}
                />
              </Suspense>
            )}

            {activeTab === 'metrics' && (
              <Suspense fallback={null}>
                <MetricsView
                  bundle={viewBundle}
                  onUpdateMetrics={handleUpdateMetrics}
                  onBundleUpdated={(nextBundle) => {
                    setBundle(nextBundle);
                    cacheBundle(selectedDate, nextBundle, Boolean(overrideProgram));
                  }}
                  onJumpToDate={(date) => {
                    transitionToDateAndProgram(date, null, 'workout');
                  }}
                />
              </Suspense>
            )}
          </div>
        )}
      </main>

      {/* Floating Gym Rest Timer */}
      <RestTimerBar
        timerState={restTimer}
        onAdjust={adjustRestTimer}
        onResetDuration={resetRestTimerDuration}
        onDismiss={() => setRestTimer(null)}
        hidden={focusOpen}
      />

      {/* Bottom navigation: a bar marks the active tab; the label goes full ink */}
      <nav
        aria-label={t('nav.main')}
        hidden={isChatLayout && keyboardOpen}
        className={`${
          isChatLayout ? 'relative shrink-0' : 'fixed bottom-0 left-0 right-0'
        } z-20 bg-bg/92 backdrop-blur-xl border-t border-line pb-safe`}
      >
        <div className="max-w-xl mx-auto relative grid grid-cols-4">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-0 w-1/4 flex justify-center transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{ transform: `translateX(${activeTabIndex * 100}%)` }}
          >
            <div className="h-[3px] w-10 rounded-b-full bg-accent" />
          </div>
          {NAV_ITEMS.map(({ id, labelKey, Icon }) => {
            const label = t(labelKey);
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleSelectTab(id)}
                aria-current={active ? 'page' : undefined}
                className={`relative h-14 flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active ? 'text-ink' : 'text-faint hover:text-muted'
                }`}
              >
                <Icon className="w-[22px] h-[22px]" strokeWidth={active ? 2.4 : 1.9} />
                <span className={`text-[11px] ${active ? 'font-bold' : 'font-medium'}`}>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Export & SQLite Backup Modal */}
      <ExportModal
        isOpen={exportOpen}
        onClose={() => setExportOpen(false)}
        currentDate={selectedDate}
        onRestored={refreshBundleSilently}
      />
    </div>
    </LangProvider>
  );
}
