import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronUp,
  Flame,
  History,
  ImagePlus,
  Info,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Sparkles,
  Square,
  Sun,
  Trash2,
  TrendingUp,
  Users,
  Youtube,
} from 'lucide-react';
import { getLang, t } from '../i18n/core.js';
import { localizedWarmups } from '../../shared/i18n/localize.js';
import { YOUTUBE_TUTORIALS } from '../../shared/programData.js';
import { ContextChip, DayPlanPicker, DayStrip, PlanChangeBanner, dayLabel } from './PlanControls.jsx';
import { useWakeLock } from '../hooks/useWakeLock.js';
import { createCueTracker, unlockAudio } from '../audio/voiceCues.js';
import { estimateMinutes, restAfterSet } from '../workout/flow.js';
import FocusMode from './FocusMode.jsx';

const HOLD_PREP_SEC = 5; // time to put the phone down and get into position

function formatPrevSets(prev) {
  if (!prev || !prev.sets?.length) return null;
  return prev.sets
    .map((s) => {
      if (s.duration_sec > 0) {
        return s.duration_sec >= 180 && s.duration_sec % 60 === 0
          ? t('unit.minShort', { n: s.duration_sec / 60 })
          : t('unit.secShort', { n: s.duration_sec });
      }
      if (s.weight_kg > 0) {
        return `${s.weight_kg}kg×${s.reps}`;
      }
      return t('unit.reps', { n: s.reps });
    })
    .join(', ');
}

function earnedOverloadUpgrade(ex, prev) {
  if (!ex.repTargetTop || !prev?.sets?.length) return false;
  if (prev.sets.length < ex.sets) return false;
  return prev.sets.every((s) => Number(s.reps || 0) >= ex.repTargetTop);
}

function buildInitialSetMap(programDef, existingLogs, previousExercises) {
  const map = {};
  if (!programDef) return map;

  for (const ex of programDef.exercises) {
    const saved = existingLogs.filter((l) => l.exercise_name === ex.name);
    if (saved.length > 0) {
      map[ex.name] = saved.map((l, idx) => {
        const done = Boolean(l.completed);
        return {
          set_number: idx + 1,
          weight_kg: l.weight_kg ?? ex.defaultWeight ?? 0,
          reps: l.reps ?? ex.defaultReps ?? 0,
          duration_sec: l.duration_sec ?? ex.defaultDurationSec ?? 0,
          completed: done,
          leftDone: done,
          rightDone: done,
        };
      });
      continue;
    }

    const prev = previousExercises?.[ex.name]?.sets || [];
    const rows = [];
    for (let i = 0; i < ex.sets; i++) {
      const prevSet = prev[i] || prev[prev.length - 1];
      rows.push({
        set_number: i + 1,
        weight_kg:
          ex.mode === 'weight_reps'
            ? prevSet?.weight_kg ?? ex.defaultWeight ?? 10
            : 0,
        reps:
          ex.mode === 'weight_reps' || ex.mode === 'reps_only'
            ? prevSet?.reps ?? ex.defaultReps ?? 10
            : 0,
        duration_sec:
          ex.mode === 'duration_sec'
            ? prevSet?.duration_sec ?? ex.defaultDurationSec ?? 30
            : 0,
        completed: false,
        leftDone: false,
        rightDone: false,
      });
    }
    map[ex.name] = rows;
  }
  return map;
}

function ExecutionStyleBanner({ ex }) {
  const type = ex.executionType || 'bilateral';

  if (type === 'unilateral') {
    return (
      <div className="rounded-xl bg-uni/12 border border-uni/30 px-3 py-2 space-y-1">
        <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-uni-ink uppercase tracking-wide">
          <ArrowLeftRight className="w-3.5 h-3.5 text-uni-ink shrink-0" />
          <span>{ex.executionBadge || t('exec.unilateral')}</span>
        </div>
        {ex.executionNote && (
          <p className="text-xs text-uni-ink/90 leading-relaxed">{ex.executionNote}</p>
        )}
      </div>
    );
  }

  if (type === 'alternating') {
    return (
      <div className="rounded-xl bg-warn/12 border border-warn/30 px-3 py-2 space-y-1">
        <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-warn-ink uppercase tracking-wide">
          <Repeat className="w-3.5 h-3.5 text-warn-ink shrink-0" />
          <span>{ex.executionBadge || t('exec.alternating')}</span>
        </div>
        {ex.executionNote && (
          <p className="text-xs text-warn-ink/90 leading-relaxed">{ex.executionNote}</p>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl bg-accent/8 border border-accent/20 px-3 py-1.5 flex items-start gap-2">
      <Users className="w-3.5 h-3.5 text-accent-ink shrink-0 mt-0.5" />
      <p className="text-[11px] text-ink-2 leading-snug">
        <strong className="text-accent-ink">{ex.executionBadge || t('exec.bilateral')}:</strong>{' '}
        {ex.executionNote || t('exec.bilateralNote')}
      </p>
    </div>
  );
}

export default function WorkoutView({
  bundle,
  onSelectDate,
  onPlanAction,
  todayStr,
  onSaveWorkout,
  onStartRestTimer,
  onMediaUpdated,
  restTimer,
  onAdjustRest,
  onSkipRest,
  onFocusChange,
}) {
  const activeProgramName = bundle.activeProgramType || bundle.plan?.title || t('nav.workout');
  // The day's plan comes from the server (coach-adjustable); same shape as the old static programs.
  const programDef = bundle.plan || { title: activeProgramName, subtitle: '', hasWarmup: false, restSecondsDefault: 60, exercises: [] };
  const [pickerOpen, setPickerOpen] = useState(false);
  const [focusOpen, setFocusOpen] = useState(false);
  const [openCard, setOpenCard] = useState(null);
  const openFocus = () => {
    unlockAudio(); // inside the tap, so iOS lets the later cues play
    setFocusOpen(true);
    onFocusChange?.(true);
  };
  const closeFocus = () => {
    setFocusOpen(false);
    onFocusChange?.(false);
  };
  useEffect(() => {
    setFocusOpen(false);
    onFocusChange?.(false);
  }, [bundle.date]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onFocusChange?.(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Re-init the cards when the plan's exercises change (e.g. a context swap keeps the title)
  const planSignature = (programDef.exercises || []).map((e) => `${e.slug}:${e.sets}`).join('|');
  const isPastDay = Boolean(todayStr && bundle.date < todayStr);

  // Keep iPhone screen awake while viewing Workout tab!
  const wakeLock = useWakeLock(true);

  const [warmupOpen, setWarmupOpen] = useState(false);
  const [warmupCheckedItems, setWarmupCheckedItems] = useState({});
  const [warmupCompleted, setWarmupCompleted] = useState(false);
  const [notes, setNotes] = useState('');
  // Edit timestamps (ms) sent with every snapshot. The server only applies an
  // exercise / warmup / notes change that is newer than what it stores, so a
  // late or replayed snapshot can never undo newer work.
  const exerciseTsRef = useRef({});
  const warmupTsRef = useRef(0);
  const notesTsRef = useRef(0);
  const lastTsRef = useRef(0);
  const nextTs = () => {
    const now = Math.max(Date.now(), lastTsRef.current + 1);
    lastTsRef.current = now;
    return now;
  };
  const touchExercise = (name) => {
    exerciseTsRef.current = { ...exerciseTsRef.current, [name]: nextTs() };
  };
  const [setsByExercise, setSetsByExercise] = useState({});
  const [expandedGifSlug, setExpandedGifSlug] = useState(null);
  const [savingStatus, setSavingStatus] = useState('');
  const fileInputRef = useRef(null);
  const [uploadingSlug, setUploadingSlug] = useState(null);

  // Active Exercise Hold Timer (for Plank, Side Plank, 30s stretches!)
  const [holdTimer, setHoldTimer] = useState(null);
  const [holdDisplay, setHoldDisplay] = useState(null);
  const holdOnCompleteRef = useRef(null);

  useEffect(() => {
    setWarmupCompleted(Boolean(bundle.session?.warmup_completed));
    setNotes(bundle.session?.notes || '');
    const loadedTs = {};
    for (const l of bundle.exerciseLogs || []) {
      loadedTs[l.exercise_name] = Math.max(loadedTs[l.exercise_name] || 0, Number(l.updated_at_ms) || 0);
    }
    exerciseTsRef.current = loadedTs;
    warmupTsRef.current = Number(bundle.session?.warmup_updated_at) || 0;
    notesTsRef.current = Number(bundle.session?.notes_updated_at) || 0;
    setSetsByExercise(
      buildInitialSetMap(programDef, bundle.exerciseLogs || [], bundle.previousExercises || {})
    );
    setWarmupCheckedItems({});
  }, [bundle.date, activeProgramName, bundle.session?.id, planSignature]);

  // Tick Active Hold Timer (3s get-ready lead-in + duration countdown)
  useEffect(() => {
    if (!holdTimer) {
      setHoldDisplay(null);
      return;
    }

    const fireCue = createCueTracker();
    const tick = () => {
      const now = Date.now();
      if (now < holdTimer.activeStartMs) {
        const prepLeft = Math.ceil((holdTimer.activeStartMs - now) / 1000);
        setHoldDisplay({ phase: 'prep', sec: prepLeft });
        fireCue('prep', prepLeft, { prepTotalSec: holdTimer.prepSec, prepSay: holdTimer.prepSay });
        return;
      }
      const left = Math.max(0, Math.ceil((holdTimer.endMs - now) / 1000));
      setHoldDisplay({ phase: 'go', sec: left });
      if (left === holdTimer.durationSec) {
        fireCue('start', left);
      } else {
        fireCue('go', left);
      }
      if (left === 0) {
        const cb = holdOnCompleteRef.current;
        holdOnCompleteRef.current = null;
        setHoldTimer(null);
        if (cb) cb();
      }
    };

    tick();
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [holdTimer]);

  // opts.prepSec: longer lead-in (e.g. switching sides); opts.prepSay: what the lead-in announces
  const startHoldTimer = (key, durationSec, onFinish, { prepSec = HOLD_PREP_SEC, prepSay } = {}) => {
    if (holdTimer?.key === key) {
      holdOnCompleteRef.current = null;
      setHoldTimer(null);
      return;
    }
    unlockAudio(); // must run inside the tap so iOS allows speech + gong later
    const now = Date.now();
    const prepMs = prepSec * 1000;
    holdOnCompleteRef.current = onFinish;
    setHoldTimer({
      key,
      durationSec,
      prepSec,
      prepSay,
      activeStartMs: now + prepMs,
      endMs: now + prepMs + durationSec * 1000,
    });
  };

  const completionStats = useMemo(() => {
    let total = 0;
    let done = 0;
    for (const ex of programDef.exercises) {
      const rows = setsByExercise[ex.name] || [];
      total += rows.length;
      done += rows.filter((r) => r.completed).length;
    }
    return { total, done };
  }, [programDef, setsByExercise]);

  const persistSnapshot = async (nextSetsMap, nextWarmup, nextNotes) => {
    const flatSets = [];
    for (const ex of programDef.exercises) {
      const rows = nextSetsMap[ex.name] || [];
      rows.forEach((r, idx) => {
        flatSets.push({
          exercise_name: ex.name,
          set_number: idx + 1,
          weight_kg: ex.mode === 'weight_reps' ? Number(r.weight_kg) || 0 : null,
          reps:
            ex.mode === 'weight_reps' || ex.mode === 'reps_only'
              ? Number(r.reps) || 0
              : null,
          duration_sec: ex.mode === 'duration_sec' ? Number(r.duration_sec) || 0 : null,
          completed: Boolean(r.completed),
        });
      });
    }

    setSavingStatus(t('metrics.saving'));
    await onSaveWorkout({
      date: bundle.date,
      program_type: activeProgramName,
      warmup_completed: nextWarmup,
      warmup_updated_at: warmupTsRef.current,
      notes: nextNotes,
      notes_updated_at: notesTsRef.current,
      exercise_updated_at: { ...exerciseTsRef.current },
      sets: flatSets,
    });
    setSavingStatus(t('metrics.savedCheck'));
    setTimeout(() => setSavingStatus(''), 1800);
  };

  const updateSetField = (exName, idx, field, value) => {
    setSetsByExercise((prev) => {
      const rows = [...(prev[exName] || [])];
      rows[idx] = { ...rows[idx], [field]: value };
      const next = { ...prev, [exName]: rows };
      touchExercise(exName);
      if (rows[idx].completed) {
        persistSnapshot(next, warmupCompleted, notes);
      }
      return next;
    });
  };

  const toggleSetCompleted = (ex, idx, forceTrue = false) => {
    setSetsByExercise((prev) => {
      const rows = [...(prev[ex.name] || [])];
      const nextCompleted = forceTrue ? true : !rows[idx].completed;
      rows[idx] = {
        ...rows[idx],
        completed: nextCompleted,
        leftDone: nextCompleted,
        rightDone: nextCompleted,
      };
      const next = { ...prev, [ex.name]: rows };
      touchExercise(ex.name);
      persistSnapshot(next, warmupCompleted, notes);
      if (nextCompleted && restAfterSet(programDef.exercises || [], next)) {
        onStartRestTimer(
          ex.restSec || programDef.restSecondsDefault || 75,
          t('workout.restLabel', { name: ex.label || ex.name, n: idx + 1 })
        );
      }
      return next;
    });
  };

  const toggleUnilateralSide = (ex, idx, side, forceTrue = false) => {
    setSetsByExercise((prev) => {
      const rows = [...(prev[ex.name] || [])];
      const cur = rows[idx];
      const wasCompleted = Boolean(cur.completed);
      const nextLeft =
        side === 'left' ? (forceTrue ? true : !cur.leftDone) : Boolean(cur.leftDone);
      const nextRight =
        side === 'right' ? (forceTrue ? true : !cur.rightDone) : Boolean(cur.rightDone);
      const nowCompleted = nextLeft && nextRight;

      rows[idx] = {
        ...cur,
        leftDone: nextLeft,
        rightDone: nextRight,
        completed: nowCompleted,
      };
      const next = { ...prev, [ex.name]: rows };
      if (wasCompleted !== nowCompleted) touchExercise(ex.name);

      if (wasCompleted !== nowCompleted) {
        persistSnapshot(next, warmupCompleted, notes);
      }
      if (!wasCompleted && nowCompleted && restAfterSet(programDef.exercises || [], next)) {
        onStartRestTimer(
          ex.restSec || programDef.restSecondsDefault || 75,
          t('workout.restLabelBoth', { name: ex.label || ex.name, n: idx + 1 })
        );
      }
      return next;
    });
  };

  const addSetRow = (ex) => {
    setSetsByExercise((prev) => {
      const rows = [...(prev[ex.name] || [])];
      const last = rows[rows.length - 1] || {
        weight_kg: ex.defaultWeight || 10,
        reps: ex.defaultReps || 10,
        duration_sec: ex.defaultDurationSec || 30,
      };
      rows.push({
        set_number: rows.length + 1,
        weight_kg: last.weight_kg,
        reps: last.reps,
        duration_sec: last.duration_sec,
        completed: false,
        leftDone: false,
        rightDone: false,
      });
      touchExercise(ex.name);
      return { ...prev, [ex.name]: rows };
    });
  };

  const removeLastSetRow = (ex) => {
    setSetsByExercise((prev) => {
      const rows = [...(prev[ex.name] || [])];
      if (rows.length <= 1) return prev;
      rows.pop();
      const next = { ...prev, [ex.name]: rows };
      touchExercise(ex.name);
      persistSnapshot(next, warmupCompleted, notes);
      return next;
    });
  };

  const toggleWarmupDone = () => {
    const next = !warmupCompleted;
    warmupTsRef.current = nextTs();
    setWarmupCompleted(next);
    persistSnapshot(setsByExercise, next, notes);
  };

  const toggleWarmupSubItem = (key, forceTrue = false) => {
    setWarmupCheckedItems((p) => ({ ...p, [key]: forceTrue ? true : !p[key] }));
  };

  const handleUploadClick = (slug) => {
    setUploadingSlug(slug);
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !uploadingSlug) return;
    await fetch(`/api/exercises/${encodeURIComponent(uploadingSlug)}/media`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'image/gif' },
      body: file,
    });
    setUploadingSlug(null);
    onMediaUpdated();
  };

  const handleResetMedia = async (slug) => {
    await fetch(`/api/exercises/${encodeURIComponent(slug)}/media`, { method: 'DELETE' });
    onMediaUpdated();
  };

  const getMediaUrl = (slug, defaultGif) => bundle.customMedia?.[slug] || defaultGif;

  const renderHoldButton = (timerKey, seconds, label, onDone) => {
    const isRunning = holdTimer?.key === timerKey;
    return (
      <button
        type="button"
        onClick={() => startHoldTimer(timerKey, Number(seconds) || 30, onDone)}
        className={`px-2.5 py-2 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1 transition-all active:scale-95 ${
          isRunning
            ? holdDisplay?.phase === 'prep'
              ? 'bg-warn text-on-accent animate-pulse'
              : 'bg-info text-on-accent'
            : 'bg-info/15 hover:bg-info/25 text-info-ink border border-info/30'
        }`}
      >
        {isRunning ? (
          <>
            <Square className="w-3 h-3 fill-current" />
            <span className="tabular-nums">
              {holdDisplay?.phase === 'prep'
                ? t('workout.getReady', { n: holdDisplay.sec })
                : t('unit.secShort', { n: holdDisplay?.sec ?? seconds })}
            </span>
          </>
        ) : (
          <>
            <Play className="w-3 h-3 fill-current" />
            <span>{label}</span>
          </>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-4">
      {focusOpen && (
        <FocusMode
          plan={programDef}
          date={bundle.date}
          setsByExercise={setsByExercise}
          previousExercises={bundle.previousExercises || {}}
          warmupCompleted={warmupCompleted}
          onToggleWarmup={toggleWarmupDone}
          updateSetField={updateSetField}
          completeSet={toggleSetCompleted}
          completeSide={toggleUnilateralSide}
          addSet={addSetRow}
          removeLastSet={removeLastSetRow}
          startHold={startHoldTimer}
          holdTimer={holdTimer}
          holdDisplay={holdDisplay}
          restTimer={restTimer}
          onStartRest={onStartRestTimer}
          onAdjustRest={onAdjustRest}
          onSkipRest={onSkipRest}
          notes={notes}
          onNotesChange={(v) => {
            notesTsRef.current = nextTs();
            setNotes(v);
          }}
          onSaveNotes={() => persistSnapshot(setsByExercise, warmupCompleted, notes)}
          getMediaUrl={getMediaUrl}
          onClose={closeFocus}
        />
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/gif,image/webp,image/png,image/jpeg"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Where am I training + the week, day by day */}
      <div className="space-y-2">
        <ContextChip context={bundle.context} todayStr={todayStr} onPlanAction={onPlanAction} />
        <DayStrip week={bundle.week} selectedDate={bundle.date} todayStr={todayStr} onSelectDate={onSelectDate} />
      </div>

      <PlanChangeBanner change={bundle.pendingChange} onPlanAction={onPlanAction} />
      {pickerOpen && (
        <DayPlanPicker
          date={bundle.date}
          currentTemplateId={bundle.plan?.templateId}
          onPlanAction={onPlanAction}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {/* Today card: what is on, how long, and the one button that starts the guided flow */}
      <section className="rounded-3xl bg-surface border border-line p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
            {dayLabel(bundle.date, todayStr, bundle.plan?.dayName || bundle.scheduledProgram?.dayName)}
          </span>
          <div className="flex items-center gap-1">
            {savingStatus && <span className="text-[11px] font-medium text-accent-ink mr-1">{savingStatus}</span>}
            {wakeLock.supported && (
              <button
                type="button"
                onClick={wakeLock.toggle}
                aria-pressed={wakeLock.enabled}
                aria-label={wakeLock.enabled ? t('wake.onAria') : t('wake.offAria')}
                className={`h-8 px-2.5 rounded-full text-[11px] font-semibold flex items-center gap-1 transition-colors ${
                  wakeLock.enabled ? 'bg-warn/15 text-warn-ink' : 'bg-surface-2 text-muted'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                {wakeLock.enabled ? t('wake.on') : t('wake.off')}
              </button>
            )}
          </div>
        </div>
        <h2 className="font-display text-[34px] leading-[1.02] font-bold text-ink mt-1.5 text-balance">{programDef.title}</h2>
        {programDef.subtitle && <p className="text-sm text-muted mt-1">{programDef.subtitle}</p>}
        {programDef.exercises.length > 0 && (
          <p className="text-sm text-ink-2 mt-2 tabular-nums">
            {t('workout.overview', { n: programDef.exercises.length, sets: completionStats.total, min: estimateMinutes(programDef) })}
          </p>
        )}
        {programDef.reason && programDef.source !== 'template' && (
          <p className="mt-3 text-sm text-ink-2 border-l-2 border-accent pl-3">
            <span className="font-semibold">{t('workout.coachNote')}</span> {programDef.reason}
          </p>
        )}

        {completionStats.total > 0 && (
          <div className="mt-4">
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-muted">{t('workout.progress')}</span>
              <span className="font-display text-lg font-bold tabular-nums text-ink">
                {t('workout.setsDone', { done: completionStats.done, total: completionStats.total })}
              </span>
            </div>
            <div className="mt-1.5 h-2 rounded-full bg-surface-3 overflow-hidden">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-500"
                style={{ width: `${(completionStats.done / completionStats.total) * 100}%` }}
              />
            </div>
          </div>
        )}

        {programDef.exercises.length > 0 && !isPastDay && (
          <button
            type="button"
            onClick={openFocus}
            className="mt-5 w-full h-16 rounded-2xl bg-accent text-on-accent font-display text-2xl font-bold uppercase tracking-wide flex items-center justify-center gap-2 active:brightness-95"
          >
            <Play className="w-5 h-5 fill-current" />
            {completionStats.done === 0
              ? t('workout.start')
              : completionStats.done === completionStats.total
                ? t('workout.summary')
                : t('workout.resume')}
          </button>
        )}
        {programDef.exercises.length === 0 && (
          <p className="mt-3 text-sm text-ink-2">{t('workout.restDay')}</p>
        )}
        {!isPastDay && onPlanAction && (
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="mt-2 w-full h-11 rounded-2xl text-sm font-semibold text-muted flex items-center justify-center gap-1.5 active:bg-surface-2"
          >
            <Repeat className="w-4 h-4" /> {t('workout.changeToday')}
          </button>
        )}
      </section>

      {programDef.exercises.length > 0 && (
        <h3 className="px-1 pt-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
          {t('workout.exercisesHeader')}
        </h3>
      )}

      {/* Collapsible Warmup Section (8 min Posture Prep) */}
      {programDef.hasWarmup && (
        <div className="rounded-2xl bg-surface/90 border border-line overflow-hidden">
          <div className="p-3.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setWarmupOpen((o) => !o)}
              className="flex items-center gap-2.5 text-left flex-1 min-w-0"
            >
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  warmupCompleted
                    ? 'bg-accent text-on-accent'
                    : 'bg-warn/15 text-warn-ink'
                }`}
              >
                <Flame className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-ink truncate">
                  {t('warmup.title')}
                </div>
                <div className="text-xs text-muted">
                  {t('warmup.moves', { n: 4 })} • {warmupOpen ? t('warmup.hide') : t('warmup.show')}
                </div>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-muted shrink-0 transition-transform duration-250 ${
                  warmupOpen ? 'rotate-180' : 'rotate-0'
                }`}
              />
            </button>

            <button
              type="button"
              onClick={toggleWarmupDone}
              className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 transition-all active:scale-95 ${
                warmupCompleted
                  ? 'bg-accent text-on-accent'
                  : 'bg-surface-2 text-ink-2 border border-line-strong'
              }`}
            >
              <Check className="w-4 h-4" />
              {warmupCompleted ? t('warmup.done') : t('warmup.complete')}
            </button>
          </div>

          <div className="accordion-wrap" data-open={warmupOpen ? 'true' : 'false'}>
            <div className="accordion-inner">
              <div className="border-t border-line p-3 space-y-2.5 bg-bg/40">
              {localizedWarmups(getLang()).map((w) => {
                const isUni = w.executionType === 'unilateral';
                const leftDone = Boolean(warmupCheckedItems[`${w.slug}:L`]);
                const rightDone = Boolean(warmupCheckedItems[`${w.slug}:R`]);
                const bothDone = Boolean(warmupCheckedItems[w.slug]);

                return (
                  <div
                    key={w.slug}
                    className="rounded-xl bg-surface border border-line/90 p-2.5 space-y-2"
                  >
                    <div className="flex gap-3 items-center">
                      <img
                        src={getMediaUrl(w.slug, w.defaultGif)}
                        alt={w.englishName}
                        loading="lazy"
                        onClick={() =>
                          setExpandedGifSlug(expandedGifSlug === w.slug ? null : w.slug)
                        }
                        className="w-20 h-20 rounded-xl object-contain bg-white p-1 shrink-0 cursor-pointer border border-line-strong/60"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-info/15 text-info-ink font-semibold">
                            {w.postureTag}
                          </span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                              isUni
                                ? 'bg-uni/20 text-uni-ink'
                                : 'bg-accent/15 text-accent-ink'
                            }`}
                          >
                            {w.executionLabel}
                          </span>
                          {YOUTUBE_TUTORIALS[w.slug] && (
                            <a
                              href={YOUTUBE_TUTORIALS[w.slug]}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-danger/15 hover:bg-danger/25 border border-danger/30 text-[10px] font-bold text-danger-ink"
                            >
                              <Youtube className="w-3 h-3" /> {t('workout.video')}
                            </a>
                          )}
                        </div>
                        <div className="text-xs font-bold text-ink mt-1">{w.label || w.name}</div>
                        <div className="text-[11px] text-accent-ink font-semibold">
                          {w.prescription}
                        </div>
                        <div className="text-[11px] text-muted leading-snug mt-0.5">
                          {w.cue}
                        </div>
                      </div>

                      {!isUni && (
                        <button
                          type="button"
                          onClick={() => toggleWarmupSubItem(w.slug)}
                          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                            bothDone
                              ? 'bg-accent text-on-accent'
                              : 'bg-surface-2 text-muted'
                          }`}
                        >
                          <Check className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    {isUni && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <div className="flex gap-1">
                          {renderHoldButton(`wu-${w.slug}-L`, 30, t('unit.secShort', { n: 30 }), () =>
                            toggleWarmupSubItem(`${w.slug}:L`, true)
                          )}
                          <button
                            type="button"
                            onClick={() => toggleWarmupSubItem(`${w.slug}:L`)}
                            className={`flex-1 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition-all ${
                              leftDone
                                ? 'bg-accent text-on-accent'
                                : 'bg-surface-2 text-ink-2'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5" />
                            {t('side.left')}
                          </button>
                        </div>

                        <div className="flex gap-1">
                          {renderHoldButton(`wu-${w.slug}-R`, 30, t('unit.secShort', { n: 30 }), () =>
                            toggleWarmupSubItem(`${w.slug}:R`, true)
                          )}
                          <button
                            type="button"
                            onClick={() => toggleWarmupSubItem(`${w.slug}:R`)}
                            className={`flex-1 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition-all ${
                              rightDone
                                ? 'bg-accent text-on-accent'
                                : 'bg-surface-2 text-ink-2'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5" />
                            {t('side.right')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Rest Day State */}
      {programDef.exercises.length === 0 && (
        <div className="rounded-2xl bg-surface/90 border border-line p-6 text-center space-y-2">
          <Sparkles className="w-8 h-8 text-accent-ink mx-auto" />
          <h3 className="text-base font-bold text-ink">{t('workout.restWeighTitle')}</h3>
          <p className="text-xs text-muted max-w-sm mx-auto leading-relaxed">
            {t('workout.restWeighBefore')}
            <strong>{t('workout.restWeighTab')}</strong>
            {t('workout.restWeighAfter')}
          </p>
        </div>
      )}

      {/* Exercise Cards */}
      {programDef.exercises.map((ex, exIndex) => {
        const rows = setsByExercise[ex.name] || [];
        const prev = bundle.previousExercises?.[ex.name];
        const prevText = formatPrevSets(prev);
        const readyToLevelUp = earnedOverloadUpgrade(ex, prev);
        const allDone = rows.length > 0 && rows.every((r) => r.completed);
        const isOpen = openCard === ex.slug;
        const doneCount = rows.filter((r) => r.completed).length;
        const hasCustomMedia = Boolean(bundle.customMedia?.[ex.slug]);
        const isUnilateral = ex.executionType === 'unilateral';
        const isShortHold = ex.mode === 'duration_sec' && (ex.defaultDurationSec || 0) <= 300;
        const [leftLabel, rightLabel] = ex.sideLabels || [t('side.left'), t('side.right')];

        return (
          <div
            key={`${activeProgramName}-${ex.slug}-${exIndex}`}
            style={{ animationDelay: `${Math.min(exIndex, 5) * 35}ms` }}
            className="animate-card-cascade rounded-2xl border border-line bg-surface transition-colors overflow-hidden"
          >
            {/* Compact row; tap to open the full editor for this exercise */}
            <button
              type="button"
              onClick={() => setOpenCard(isOpen ? null : ex.slug)}
              aria-expanded={isOpen}
              className="w-full p-3 flex items-center gap-3 text-left"
            >
              <img
                src={getMediaUrl(ex.slug, ex.defaultGif)}
                alt=""
                loading="lazy"
                decoding="async"
                className="w-14 h-14 rounded-xl object-contain bg-white shrink-0"
              />
              <span className="flex-1 min-w-0">
                <span className="block text-[15px] font-semibold text-ink leading-snug truncate">{ex.label || ex.name}</span>
                <span className="block text-sm text-muted truncate">{ex.targetText}</span>
              </span>
              <span
                className={`h-8 min-w-8 px-2 rounded-full flex items-center justify-center text-xs font-bold tabular-nums shrink-0 ${
                  allDone ? 'bg-accent text-on-accent' : doneCount > 0 ? 'bg-surface-3 text-ink' : 'bg-surface-2 text-muted'
                }`}
              >
                {allDone ? <Check className="w-4 h-4" strokeWidth={3} /> : `${doneCount}/${rows.length}`}
              </span>
              <ChevronDown className={`w-4 h-4 text-faint shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
            </button>

            <div className="accordion-wrap" data-open={isOpen ? 'true' : 'false'}>
            <div className="accordion-inner">
            <div className="px-3.5 pb-3 space-y-2">
              <img
                src={getMediaUrl(ex.slug, ex.defaultGif)}
                alt={ex.englishName}
                loading="lazy"
                className="w-full max-h-64 object-contain rounded-2xl bg-white"
              />
              <div className="flex items-center gap-1.5 text-xs">
                {ex.postureTag && <span className="text-muted mr-auto">{ex.postureTag}</span>}
                {!ex.postureTag && <span className="mr-auto" />}
                {YOUTUBE_TUTORIALS[ex.slug] && (
                  <a
                    href={YOUTUBE_TUTORIALS[ex.slug]}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-8 px-3 rounded-full bg-surface-2 font-semibold text-ink-2 flex items-center gap-1"
                  >
                    <Youtube className="w-3.5 h-3.5" /> {t('workout.video')}
                  </a>
                )}
                {hasCustomMedia && (
                  <button
                    type="button"
                    onClick={() => handleResetMedia(ex.slug)}
                    title={t('media.reset')}
                    aria-label={t('media.reset')}
                    className="h-8 w-8 rounded-full bg-surface-2 text-muted flex items-center justify-center"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleUploadClick(ex.slug)}
                  title={t('media.uploadTitle')}
                  aria-label={t('media.uploadAria')}
                  className="h-8 w-8 rounded-full bg-surface-2 text-muted flex items-center justify-center"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Execution Mode Banner + Form Cue + Progressive Overload */}
            <div className="px-3.5 pb-3 space-y-2">
              <ExecutionStyleBanner ex={ex} />

              <div className="rounded-xl bg-bg/70 border border-line/90 px-3 py-2 flex items-start gap-2">
                <Info className="w-4 h-4 text-info-ink shrink-0 mt-0.5" />
                <p className="text-xs text-ink-2 leading-relaxed">{ex.cue}</p>
              </div>

              {(prevText || ex.nextGoal) && (
                <div className="rounded-xl bg-warn/10 border border-warn/25 px-3 py-2 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    {prevText ? (
                      <div className="flex items-center gap-1.5 text-warn-ink">
                        <History className="w-3.5 h-3.5 text-warn-ink shrink-0" />
                        <span>
                          <strong>{t('workout.previous', { d: prev.date.slice(5) })}</strong> {prevText}
                        </span>
                      </div>
                    ) : (
                      <span className="text-warn-ink/90 font-medium">{t('workout.firstLog')}</span>
                    )}
                    {ex.nextGoal && (
                      <span className="text-[11px] font-bold text-accent-ink">{ex.nextGoal}</span>
                    )}
                  </div>

                  {readyToLevelUp && (
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-accent-ink pt-0.5">
                      <TrendingUp className="w-3.5 h-3.5 text-accent-ink shrink-0" />
                      <span>
                        {t('workout.levelUp')}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Set Rows */}
            <div className="border-t border-line/80 bg-bg/40 p-3 space-y-2">
              {rows.map((row, idx) => {
                const oneSideStarted =
                  isUnilateral && (row.leftDone || row.rightDone) && !row.completed;

                return (
                  <div
                    key={idx}
                    className={`rounded-xl p-2 transition-colors space-y-2 ${
                      row.completed
                        ? 'bg-accent/10 border border-accent/25'
                        : oneSideStarted
                        ? 'bg-uni/10 border border-uni/30'
                        : 'bg-surface/70 border border-transparent'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <div className="w-8 text-center text-xs font-bold text-muted shrink-0">
                        S{idx + 1}
                      </div>

                      {ex.mode === 'weight_reps' && (
                        <>
                          <div className="flex-1 flex items-center bg-bg border border-line rounded-xl px-2.5 py-2">
                            <input
                              type="number"
                              inputMode="decimal"
                              step="0.5"
                              aria-label={t('workout.ariaWeight', { name: ex.label || ex.name, n: idx + 1 })}
                              value={row.weight_kg}
                              onChange={(e) =>
                                updateSetField(ex.name, idx, 'weight_kg', e.target.value)
                              }
                              className="w-full bg-transparent text-center text-sm font-bold text-ink focus:outline-none tabular-nums"
                            />
                            <span className="text-[11px] text-muted font-medium ml-1">kg</span>
                          </div>

                          <div className="flex-1 flex items-center bg-bg border border-line rounded-xl px-2.5 py-2">
                            <input
                              type="number"
                              inputMode="numeric"
                              aria-label={t('workout.ariaReps', { name: ex.label || ex.name, n: idx + 1 })}
                              value={row.reps}
                              onChange={(e) =>
                                updateSetField(ex.name, idx, 'reps', e.target.value)
                              }
                              className="w-full bg-transparent text-center text-sm font-bold text-ink focus:outline-none tabular-nums"
                            />
                            <span className="text-[11px] text-muted font-medium ml-1">
                              {isUnilateral
                                ? t('unit.perSide')
                                : ex.executionType === 'alternating'
                                ? t('unit.rounds')
                                : t('unit.repsShort')}
                            </span>
                          </div>
                        </>
                      )}

                      {ex.mode === 'reps_only' && (
                        <div className="flex-1 flex items-center bg-bg border border-line rounded-xl px-3 py-2">
                          <input
                            type="number"
                            inputMode="numeric"
                            aria-label={t('workout.ariaReps', { name: ex.label || ex.name, n: idx + 1 })}
                            value={row.reps}
                            onChange={(e) =>
                              updateSetField(ex.name, idx, 'reps', e.target.value)
                            }
                            className="w-full bg-transparent text-center text-sm font-bold text-ink focus:outline-none tabular-nums"
                          />
                          <span className="text-xs text-muted font-medium ml-1">
                            {ex.executionType === 'alternating'
                              ? t('unit.roundsBoth')
                              : t('unit.repsWord')}
                          </span>
                        </div>
                      )}

                      {ex.mode === 'duration_sec' && (
                        <div className="flex-1 flex items-center bg-bg border border-line rounded-xl px-3 py-2">
                          <input
                            type="number"
                            inputMode="numeric"
                            aria-label={t('workout.ariaDuration', { name: ex.label || ex.name, n: idx + 1 })}
                            value={row.duration_sec}
                            onChange={(e) =>
                              updateSetField(ex.name, idx, 'duration_sec', e.target.value)
                            }
                            className="w-full bg-transparent text-center text-sm font-bold text-ink focus:outline-none tabular-nums"
                          />
                          <span className="text-xs text-muted font-medium ml-1">
                            {isUnilateral ? t('unit.secPerSide') : t('unit.sec')}
                          </span>
                        </div>
                      )}

                      {!isUnilateral && isShortHold &&
                        renderHoldButton(
                          `${ex.slug}-${idx}`,
                          row.duration_sec,
                          t('workout.startHold'),
                          () => toggleSetCompleted(ex, idx, true)
                        )}

                      {!isUnilateral && (
                        <button
                          type="button"
                          onClick={() => toggleSetCompleted(ex, idx)}
                          aria-label={t('workout.ariaComplete', { name: ex.label || ex.name, n: idx + 1 })}
                          className={`w-12 h-11 rounded-xl flex items-center justify-center shrink-0 font-bold transition-all active:scale-95 ${
                            row.completed
                              ? 'bg-accent text-on-accent'
                              : 'bg-surface-2 text-ink-2 hover:bg-surface-3'
                          }`}
                        >
                          <Check className="w-5 h-5 stroke-[2.5]" />
                        </button>
                      )}
                    </div>

                    {/* Split Left & Right Check Buttons (+ Hold Timers for Side Plank / Stretches) */}
                    {isUnilateral && (
                      <div className="grid grid-cols-2 gap-2 pl-10">
                        <div className="flex gap-1">
                          {isShortHold &&
                            renderHoldButton(
                              `${ex.slug}-${idx}-L`,
                              row.duration_sec,
                              `${row.duration_sec}s`,
                              () => toggleUnilateralSide(ex, idx, 'left', true)
                            )}
                          <button
                            type="button"
                            onClick={() => toggleUnilateralSide(ex, idx, 'left')}
                            className={`flex-1 py-2.5 px-2.5 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1 transition-all active:scale-95 ${
                              row.leftDone
                                ? 'bg-accent text-on-accent'
                                : 'bg-surface-2 text-ink-2 hover:bg-surface-3'
                            }`}
                          >
                            <Check className="w-4 h-4 stroke-[2.5]" />
                            1. {leftLabel}
                          </button>
                        </div>

                        <div className="flex gap-1">
                          {isShortHold &&
                            renderHoldButton(
                              `${ex.slug}-${idx}-R`,
                              row.duration_sec,
                              `${row.duration_sec}s`,
                              () => toggleUnilateralSide(ex, idx, 'right', true)
                            )}
                          <button
                            type="button"
                            onClick={() => toggleUnilateralSide(ex, idx, 'right')}
                            className={`flex-1 py-2.5 px-2.5 rounded-xl text-xs font-extrabold flex items-center justify-center gap-1 transition-all active:scale-95 ${
                              row.rightDone
                                ? 'bg-accent text-on-accent'
                                : row.leftDone
                                ? 'bg-uni text-on-accent animate-pulse'
                                : 'bg-surface-2 text-ink-2 hover:bg-surface-3'
                            }`}
                          >
                            <Check className="w-4 h-4 stroke-[2.5]" />
                            2. {rightLabel}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => addSetRow(ex)}
                  className="text-xs font-semibold text-accent-ink hover:text-accent-ink flex items-center gap-1 px-2 py-1.5 rounded-lg"
                >
                  <Plus className="w-3.5 h-3.5" /> {t('workout.addSet')}
                </button>
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeLastSetRow(ex)}
                    className="text-xs text-faint hover:text-danger-ink flex items-center gap-1 px-2 py-1.5 rounded-lg"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> {t('workout.removeSet')}
                  </button>
                )}
              </div>
            </div>
            </div>
            </div>
          </div>
        );
      })}

      {/* Workout Notes Card */}
      <div className="rounded-2xl bg-surface/90 border border-line p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <label htmlFor="session-notes" className="text-sm font-bold text-ink">
            {t('workout.notesTitle')}
          </label>
          <button
            type="button"
            onClick={() => persistSnapshot(setsByExercise, warmupCompleted, notes)}
            className="px-3 py-1.5 rounded-xl bg-accent/20 text-accent-ink text-xs font-bold hover:bg-accent/30 active:scale-95"
          >
            {t('workout.saveNote')}
          </button>
        </div>
        <textarea
          id="session-notes"
          rows={2}
          value={notes}
          onChange={(e) => {
            notesTsRef.current = nextTs();
            setNotes(e.target.value);
          }}
          onBlur={() => persistSnapshot(setsByExercise, warmupCompleted, notes)}
          placeholder={t('workout.notesPlaceholder')}
          className="w-full rounded-xl bg-bg border border-line p-3 text-sm text-ink placeholder:text-faint focus:outline-none focus:border-accent"
        />
      </div>
    </div>
  );
}
