import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Expand,
  Flame,
  ListOrdered,
  Minus,
  Music,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
  X,
  Youtube,
} from 'lucide-react';
import { fmtNum, getLang, t } from '../i18n/core.js';
import { localizedWarmups } from '../../shared/i18n/localize.js';
import { WARMUP_EXERCISES } from '../../shared/programData.js';
import { buzz, getCueMode, nextCueMode, nextUpPhrase, phrase, say, setCueMode, unlockAudio } from '../audio/voiceCues.js';
import {
  findResumePoint,
  formatClock,
  formatKg,
  nextPointAfter,
  openSetIndex,
  sessionSummary,
  warmupPlan,
  weightStep,
  sessionElapsedSec,
  videoUrlFor,
  warmupAfterStep,
} from '../workout/flow.js';

// Lead-in between chained warm-up stretches: time to switch sides / get back in position
const WARMUP_SWITCH_SEC = 10;
// Rest between warm-up sets and moves (same rest timer as the working sets; +/-15 and skip work)
const WARMUP_REST_SEC = 30;
// Get-ready lead-in when a timed stretch starts on its own after a rest
const WARMUP_AFTER_REST_PREP_SEC = 5;

// 'music' keeps the user's music playing (tones instead of speech); see voiceCues.js
const cueLabel = (mode) => t(`cueShort.${mode}`);

const startKey = (date) => `zek-focus-start-${date}`;
const endKey = (date) => `zek-focus-end-${date}`;

function readStoredMs(key) {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

function readStart(date) {
  try {
    const v = Number(localStorage.getItem(startKey(date)));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** "Sol" -> "Sol taraf"; custom labels like "Sol Önde" stay as they are. */
// Warm-up steps carry 'Sol'/'Sağ' from the prescription parser; show them in the active language.
function sideWord(s) {
  return s === 'Sol' ? t('side.left') : s === 'Sağ' ? t('side.right') : s;
}

function sideName(label) {
  return /^(sol|sağ|left|right)$/i.test(label) ? t('side.named', { label }) : label;
}

function sideOf(row) {
  if (!row) return 'left';
  return row.leftDone ? 'right' : 'left';
}

/** Big +/- control. The middle is a real input so odd values (17.5 kg) can be typed. */
function Stepper({ label, unit, value, step, min = 0, onChange, decimal = false }) {
  const num = Number(value) || 0;
  const set = (v) => onChange(Math.max(min, Math.round(v * 100) / 100));
  return (
    <div className="flex-1 min-w-0">
      <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted mb-1.5 text-center">{label}</div>
      <div className="flex items-stretch rounded-2xl bg-surface border border-line overflow-hidden">
        <button
          type="button"
          onClick={() => set(num - step)}
          aria-label={t('stepper.decrease', { label })}
          className="w-14 shrink-0 flex items-center justify-center text-ink-2 active:bg-surface-3 transition-colors"
        >
          <Minus className="w-5 h-5" />
        </button>
        <label className="flex-1 min-w-0 flex flex-col items-center justify-center py-2">
          <input
            type="text"
            inputMode={decimal ? 'decimal' : 'numeric'}
            value={decimal ? formatKg(value) : String(value ?? '')}
            onChange={(e) => {
              const raw = e.target.value.replace(',', '.');
              if (raw === '') return onChange(0);
              const v = Number(raw);
              if (Number.isFinite(v)) onChange(v);
            }}
            onFocus={(e) => e.target.select()}
            aria-label={label}
            className="w-full bg-transparent text-center font-display text-[40px] leading-none font-bold tabular-nums text-ink outline-none"
          />
          <span className="text-[11px] text-faint font-medium -mt-0.5">{unit}</span>
        </label>
        <button
          type="button"
          onClick={() => set(num + step)}
          aria-label={t('stepper.increase', { label })}
          className="w-14 shrink-0 flex items-center justify-center text-ink-2 active:bg-surface-3 transition-colors"
        >
          <Plus className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
}

function ExecBadge({ ex }) {
  const type = ex.executionType || 'bilateral';
  if (type === 'unilateral') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-uni/15 text-uni-ink px-2 py-0.5 text-[11px] font-semibold">
        <ArrowLeftRight className="w-3 h-3" /> {t('focus.oneSide')}
      </span>
    );
  }
  if (type === 'alternating') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-warn/15 text-warn-ink px-2 py-0.5 text-[11px] font-semibold">
        <Repeat className="w-3 h-3" /> {t('focus.alternating')}
      </span>
    );
  }
  return null;
}

function VideoLink({ item, variant = 'chip' }) {
  const href = videoUrlFor(item);
  if (!href) return null;
  const cls =
    variant === 'light'
      ? 'h-11 px-4 rounded-full bg-white text-black font-semibold flex items-center gap-2'
      : 'h-10 px-3.5 rounded-full bg-surface-2 text-ink text-sm font-semibold inline-flex items-center gap-1.5 active:bg-surface-3';
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className={cls}>
      <Youtube className="w-4 h-4 text-[#ff0033]" /> {t('focus.openVideo')}
    </a>
  );
}

/** "Up next" card on the rest screen: tap it to preview the move, or open its video. */
function UpNextCard({ item, src, detail, onPreview }) {
  const name = item.label || item.name;
  return (
    <div className="mt-6 rounded-2xl bg-surface border border-line p-3 text-left">
      <button
        type="button"
        onClick={onPreview}
        aria-label={t('focus.previewNext', { name })}
        className="w-full flex items-center gap-3 text-left rounded-xl active:opacity-80"
      >
        <img src={src} alt="" className="w-16 h-16 rounded-xl object-contain bg-white shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">{t('focus.upNext')}</div>
          <div className="font-display text-xl font-bold leading-tight truncate">{name}</div>
          <div className="text-sm text-ink-2 tabular-nums truncate">{detail}</div>
        </div>
        <Expand className="w-4 h-4 text-muted shrink-0" aria-hidden="true" />
      </button>
      <div className="mt-2.5 flex justify-end">
        <VideoLink item={item} />
      </div>
    </div>
  );
}

/** Small preview of a move (current or next): animation, name, target, cue and video. */
function MovePreview({ preview, onClose }) {
  const { item, src, detail } = preview;
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-10 bg-black/75 flex items-center justify-center p-4 animate-panel-enter"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={item.label || item.name}
    >
      <div className="w-full max-w-sm rounded-3xl bg-surface border border-line p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <img src={src} alt={item.englishName || item.name} className="w-full h-[min(45vh,340px)] rounded-2xl bg-white object-contain" />
        <div className="mt-3 font-display text-2xl font-bold leading-tight">{item.label || item.name}</div>
        {detail && <div className="mt-0.5 text-sm text-ink-2 tabular-nums">{detail}</div>}
        {item.cue && <p className="mt-2 text-sm leading-snug text-ink-2 line-clamp-4">{item.cue}</p>}
        <div className="mt-4 flex items-center justify-between gap-2">
          <VideoLink item={item} />
          <button type="button" onClick={onClose} className="h-10 px-4 rounded-full bg-ink text-bg text-sm font-semibold">
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
}

function RestRing({ remaining, total }) {
  const r = 88;
  const c = 2 * Math.PI * r;
  const frac = total > 0 ? Math.min(1, Math.max(0, remaining / total)) : 0;
  return (
    <div className="relative w-[220px] h-[220px] mx-auto">
      <svg viewBox="0 0 200 200" className="w-full h-full -rotate-90" aria-hidden="true">
        <circle cx="100" cy="100" r={r} fill="none" stroke="var(--c-surface-3)" strokeWidth="10" />
        <circle
          cx="100"
          cy="100"
          r={r}
          fill="none"
          stroke="var(--c-info)"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - frac)}
          style={{ transition: 'stroke-dashoffset 250ms linear' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-info-ink">{t('focus.rest')}</div>
        <div className="font-display text-[64px] leading-none font-bold tabular-nums text-ink" role="timer" aria-live="off">
          {formatClock(remaining)}
        </div>
      </div>
    </div>
  );
}

/** Rendered into <body>: the tab content sits in an animated (transformed) box, which would trap position:fixed. */
export default function FocusMode(props) {
  return createPortal(<FocusModeInner {...props} />, document.body);
}

function FocusModeInner({
  plan,
  date,
  setsByExercise,
  previousExercises,
  warmupCompleted,
  onToggleWarmup,
  updateSetField,
  completeSet,
  completeSide,
  addSet,
  removeLastSet,
  startHold,
  holdTimer,
  holdDisplay,
  restTimer,
  onStartRest,
  onAdjustRest,
  onSkipRest,
  notes,
  onNotesChange,
  onSaveNotes,
  getMediaUrl,
  onClose,
}) {
  const exercises = plan.exercises || [];
  const [cursor, setCursor] = useState(() => findResumePoint(exercises, setsByExercise) || { exIndex: 0, setIndex: 0 });
  const [showWarmup, setShowWarmup] = useState(() => Boolean(plan.hasWarmup && !warmupCompleted && sessionSummary(exercises, setsByExercise).setsDone === 0));
  const [finished, setFinished] = useState(() => exercises.length > 0 && !findResumePoint(exercises, setsByExercise));
  const [listOpen, setListOpen] = useState(false);
  // null | { item, src, detail }: the move shown in the preview modal
  const [preview, setPreview] = useState(null);
  const [cueOpen, setCueOpen] = useState(false);
  const [cueMode, setCueModeState] = useState(getCueMode);
  const [now, setNow] = useState(Date.now());
  const pendingAdvance = useRef(null);
  const restWasRunning = useRef(false);
  const [startedAt] = useState(() => {
    const saved = readStart(date);
    if (saved) return saved;
    const now = Date.now();
    try {
      localStorage.setItem(startKey(date), String(now));
    } catch {
      // not remembered across reloads
    }
    return now;
  });

  // The session clock stops when the summary shows up and stays stopped across reopenings.
  const [endedAt, setEndedAt] = useState(() => (finished ? readStoredMs(endKey(date)) ?? Date.now() : null));
  useEffect(() => {
    if (finished) {
      setEndedAt((cur) => {
        const end = cur ?? Date.now();
        try {
          localStorage.setItem(endKey(date), String(end));
        } catch {
          // not remembered across reloads
        }
        return end;
      });
      // A finished workout has nothing to rest for.
      if (restTimer) onSkipRest();
    } else {
      setEndedAt(null);
      try {
        localStorage.removeItem(endKey(date));
      } catch {
        // ignore
      }
    }
  }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps

  const ex = exercises[cursor.exIndex];
  const rows = (ex && setsByExercise[ex.name]) || [];
  const row = rows[cursor.setIndex];
  const prev = ex ? previousExercises?.[ex.name] : null;
  const summary = useMemo(() => sessionSummary(exercises, setsByExercise), [exercises, setsByExercise]);

  // 4 Hz clock for rest + elapsed time
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  // no page scroll behind the overlay
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // Advance once the parent state reflects the completed set.
  useEffect(() => {
    if (pendingAdvance.current === null) return;
    const from = pendingAdvance.current;
    const fromRow = (setsByExercise[exercises[from]?.name] || [])[cursor.setIndex];
    if (fromRow && !fromRow.completed) {
      // unilateral: only one side is done; stay and cue the other side
      pendingAdvance.current = null;
      say(sideName((exercises[from]?.sideLabels || [t('side.left'), t('side.right')])[1]));
      return;
    }
    pendingAdvance.current = null;
    const next = nextPointAfter(exercises, setsByExercise, from);
    if (!next) {
      setFinished(true);
      say(phrase('workoutDone'));
      return;
    }
    setCursor({ exIndex: next.exIndex, setIndex: next.setIndex });
  }, [setsByExercise]); // eslint-disable-line react-hooks/exhaustive-deps

  const restRemaining = restTimer?.endTimeMs ? Math.max(0, Math.ceil((restTimer.endTimeMs - now) / 1000)) : 0;
  const resting = Boolean(restTimer) && restRemaining > 0 && !finished;

  // When a rest runs out, say what is next (the gong itself comes from the rest timer).
  useEffect(() => {
    if (resting) {
      restWasRunning.current = true;
      return;
    }
    if (!restWasRunning.current) return;
    restWasRunning.current = false;
    if (!ex || finished || showWarmup) return;
    const timer = setTimeout(() => {
      const firstOfExercise = rows.slice(0, cursor.setIndex).every((r) => !r.completed);
      say(
        nextUpPhrase({
          exerciseName: ex.label || ex.name,
          setNumber: cursor.setIndex + 1,
          totalSets: rows.length,
          newExercise: firstOfExercise && cursor.setIndex === 0,
          side: ex.executionType === 'unilateral' ? sideOf(row) : null,
        })
      );
    }, 1400);
    return () => clearTimeout(timer);
  }, [resting]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!exercises.length) {
    return (
      <div className="fixed inset-0 z-50 bg-bg text-ink flex flex-col items-center justify-center p-6 text-center">
        <p className="text-muted">{t('focus.noExercises')}</p>
        <button type="button" onClick={onClose} className="mt-4 px-5 py-3 rounded-2xl bg-surface-2 font-semibold">
          {t('common.close')}
        </button>
      </div>
    );
  }

  const goTo = (exIndex, setIndex) => {
    const r = setsByExercise[exercises[exIndex].name] || [];
    setCursor({ exIndex, setIndex: setIndex ?? openSetIndex(r) });
    setFinished(false);
    setShowWarmup(false);
    setListOpen(false);
    setCueOpen(false);
  };

  const step = weightStep(ex, row?.weight_kg);
  const isUni = ex.executionType === 'unilateral';
  const side = sideOf(row);
  const [leftLabel, rightLabel] = ex.sideLabels || [t('side.left'), t('side.right')];
  const holdKeyBase = `${ex.slug}-${cursor.setIndex}`;
  const holdKey = isUni ? `${holdKeyBase}-${side === 'left' ? 'L' : 'R'}` : holdKeyBase;
  const holding = holdTimer?.key === holdKey;

  const carryWeightForward = () => {
    if (ex.mode !== 'weight_reps' || !row) return;
    rows.forEach((r, i) => {
      if (i > cursor.setIndex && !r.completed && Number(r.weight_kg) !== Number(row.weight_kg)) {
        updateSetField(ex.name, i, 'weight_kg', row.weight_kg);
      }
    });
  };

  const markDone = () => {
    unlockAudio();
    buzz(35);
    carryWeightForward();
    pendingAdvance.current = cursor.exIndex;
    if (isUni) completeSide(ex, cursor.setIndex, side);
    else completeSet(ex, cursor.setIndex);
  };

  const startTimed = () => {
    unlockAudio();
    const sec = Number(row?.duration_sec) || ex.defaultDurationSec || 30;
    const idx = cursor.setIndex;
    const exAtStart = ex;
    const sideAtStart = side;
    startHold(holdKey, sec, () => {
      pendingAdvance.current = cursor.exIndex;
      if (isUni) completeSide(exAtStart, idx, sideAtStart, true);
      else completeSet(exAtStart, idx, true);
    });
  };

  const undoSet = () => {
    // toggling a completed set un-completes it (no rest starts)
    completeSet(ex, cursor.setIndex);
  };

  const cycleCueMode = () => {
    unlockAudio();
    const next = setCueMode(nextCueMode(cueMode));
    setCueModeState(next);
    if (next === 'voice') say(phrase('voiceMode'));
    else if (next === 'music') say(phrase('musicMode')); // plays the chime: music keeps going
  };

  const elapsed = sessionElapsedSec(startedAt, endedAt, now);
  const media = getMediaUrl(ex.slug, ex.defaultGif);
  const nextPoint = resting ? { exIndex: cursor.exIndex, setIndex: cursor.setIndex } : null;
  const nextEx = nextPoint ? exercises[nextPoint.exIndex] : null;
  const nextRow = nextEx ? (setsByExercise[nextEx.name] || [])[nextPoint.setIndex] : null;

  const setSummary = (r, e = ex) => {
    if (!r) return '';
    if (e.mode === 'weight_reps') return `${formatKg(r.weight_kg)} kg × ${r.reps}`;
    if (e.mode === 'reps_only') return t('unit.reps', { n: r.reps });
    return t('unit.secSpaced', { n: r.duration_sec });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-bg text-ink flex flex-col"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      role="dialog"
      aria-modal="true"
      aria-label={t('focus.aria')}
    >
      {/* Top bar */}
      <div className="w-full max-w-xl mx-auto px-4 pt-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('focus.close')}
            className="w-11 h-11 -ml-1.5 rounded-full flex items-center justify-center text-ink-2 active:bg-surface-2"
          >
            <X className="w-6 h-6" />
          </button>
          <button
            type="button"
            onClick={() => setListOpen(true)}
            className="flex-1 min-w-0 text-left"
            aria-label={t('focus.list')}
          >
            <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted truncate">{plan.title}</div>
            <div className="text-sm font-semibold text-ink-2 tabular-nums">
              {t('focus.progressLine', { done: summary.setsDone, total: summary.setsTotal, time: formatClock(elapsed) })}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setListOpen(true)}
            aria-label={t('focus.list')}
            className="w-11 h-11 rounded-full flex items-center justify-center text-ink-2 active:bg-surface-2"
          >
            <ListOrdered className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={cycleCueMode}
            aria-label={t('cue.ariaTap', { mode: cueLabel(cueMode) })}
            className={`h-9 px-2.5 -mr-1 rounded-full flex items-center gap-1 text-[11px] font-semibold active:bg-surface-2 ${
              cueMode === 'off' ? 'text-faint bg-surface-2' : cueMode === 'music' ? 'text-info-ink bg-info/15' : 'text-ink-2 bg-surface-2'
            }`}
          >
            {cueMode === 'voice' ? <Volume2 className="w-4 h-4" /> : cueMode === 'music' ? <Music className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            {cueLabel(cueMode)}
          </button>
        </div>
        {/* one segment per exercise */}
        <div className="flex gap-1 mt-2" aria-hidden="true">
          {exercises.map((e, i) => {
            const r = setsByExercise[e.name] || [];
            const done = r.filter((x) => x.completed).length;
            const frac = r.length ? done / r.length : 0;
            return (
              <div key={`${e.slug}-${i}`} className="h-1.5 flex-1 rounded-full bg-surface-3 overflow-hidden">
                <div
                  className={`h-full rounded-full ${i === cursor.exIndex && !finished ? 'bg-ink' : 'bg-accent'}`}
                  style={{ width: `${Math.max(i === cursor.exIndex && !finished ? 12 : 0, frac * 100)}%` }}
                />
              </div>
            );
          })}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        <div className="w-full max-w-xl mx-auto px-4 pb-4">
          {showWarmup ? (
            <WarmupStep
              key="warmup"
              getMediaUrl={getMediaUrl}
              startHold={startHold}
              holdTimer={holdTimer}
              holdDisplay={holdDisplay}
              resting={resting}
              restRemaining={restRemaining}
              restTotal={restTimer?.totalSec || WARMUP_REST_SEC}
              onStartRest={onStartRest}
              onSkipRest={onSkipRest}
              onPreview={setPreview}
              onDone={() => {
                if (!warmupCompleted) onToggleWarmup();
                setShowWarmup(false);
                say(nextUpPhrase({ exerciseName: ex.label || ex.name, setNumber: 1, totalSets: rows.length, newExercise: true }));
              }}
              onSkip={() => setShowWarmup(false)}
            />
          ) : finished ? (
            <FinishStep
              key="finish"
              summary={summary}
              elapsed={elapsed}
              notes={notes}
              onNotesChange={onNotesChange}
              onSaveNotes={onSaveNotes}
              onClose={onClose}
            />
          ) : resting ? (
            <div key="rest" className="pt-6 text-center animate-step-rise">
              <RestRing remaining={restRemaining} total={restTimer.totalSec} />
              <UpNextCard
                item={nextEx}
                src={getMediaUrl(nextEx.slug, nextEx.defaultGif)}
                detail={`Set ${nextPoint.setIndex + 1}/${(setsByExercise[nextEx.name] || []).length} · ${setSummary(nextRow, nextEx)}`}
                onPreview={() =>
                  setPreview({ item: nextEx, src: getMediaUrl(nextEx.slug, nextEx.defaultGif), detail: nextEx.targetText })
                }
              />
              <p className="mt-3 text-xs text-faint">{t('focus.restHint')}</p>
            </div>
          ) : (
            <div key={`ex-${cursor.exIndex}`} className="pt-4 animate-step-slide">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
                <span>
                  {t('focus.exerciseN', { n: cursor.exIndex + 1, total: exercises.length })}
                </span>
                {ex.postureTag && <span className="text-faint">· {ex.postureTag}</span>}
              </div>
              <h1 className="font-display text-[34px] leading-[1.02] font-bold mt-1 text-balance">{ex.label || ex.name}</h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-ink-2">
                <span className="font-semibold">{ex.targetText}</span>
                <ExecBadge ex={ex} />
              </div>

              <button
                type="button"
                onClick={() => setPreview({ item: ex, src: media, detail: ex.targetText })}
                className="mt-4 w-full rounded-3xl bg-white overflow-hidden border border-line flex items-center justify-center"
                aria-label={t('focus.enlarge')}
              >
                <img src={media} alt={ex.englishName || ex.name} className="w-full h-[min(30vh,240px)] object-contain" />
              </button>
              <div className="mt-2 flex justify-end">
                <VideoLink item={ex} />
              </div>

              {ex.cue && (
                <button type="button" onClick={() => setCueOpen((o) => !o)} className="mt-3 text-left w-full">
                  <p className={`text-[15px] leading-snug text-ink-2 ${cueOpen ? '' : 'line-clamp-2'}`}>{ex.cue}</p>
                  {isUni && cueOpen && ex.executionNote && (
                    <p className="mt-1 text-sm text-uni-ink">{ex.executionNote}</p>
                  )}
                </button>
              )}

              {prev?.sets?.length > 0 && (
                <div className="mt-3 flex items-baseline gap-2 text-sm">
                  <RotateCcw className="w-3.5 h-3.5 text-faint shrink-0 translate-y-0.5" />
                  <span className="text-muted">{t('focus.lastTime')}</span>
                  <span className="text-ink-2 tabular-nums truncate">
                    {prev.sets.map((s) => setSummary(s)).join(' · ')}
                  </span>
                </div>
              )}

              {/* set chips */}
              <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label={t('focus.sets')}>
                {rows.map((r, i) => {
                  const active = i === cursor.setIndex;
                  return (
                    <button
                      key={i}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setCursor({ exIndex: cursor.exIndex, setIndex: i })}
                      className={`h-12 min-w-12 px-3 rounded-2xl border text-sm font-semibold tabular-nums flex items-center gap-1.5 transition-colors ${
                        active
                          ? 'border-ink bg-ink text-bg'
                          : r.completed
                            ? 'border-accent bg-accent/25 text-ink'
                            : 'border-line bg-surface text-ink-2'
                      }`}
                    >
                      {r.completed ? <Check className="w-4 h-4" /> : null}
                      <span>{i + 1}</span>
                      {r.completed && <span className="font-normal opacity-80 hidden min-[380px]:inline">{setSummary(r)}</span>}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => addSet(ex)}
                  aria-label={t('focus.addSetAria')}
                  className="h-12 w-12 rounded-2xl border border-dashed border-line-strong text-muted flex items-center justify-center"
                >
                  <Plus className="w-4 h-4" />
                </button>
                {rows.length > 1 && !rows[rows.length - 1].completed && (
                  <button
                    type="button"
                    onClick={() => {
                      if (cursor.setIndex >= rows.length - 1) setCursor({ exIndex: cursor.exIndex, setIndex: rows.length - 2 });
                      removeLastSet(ex);
                    }}
                    aria-label={t('focus.removeSetAria')}
                    className="h-12 w-12 rounded-2xl border border-dashed border-line-strong text-muted flex items-center justify-center"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Thumb zone */}
      {(!showWarmup || resting) && !finished && (
        <div className="w-full max-w-xl mx-auto px-4 pt-3 pb-4 border-t border-line bg-bg">
          {resting ? (
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onAdjustRest(-15)}
                className="h-16 rounded-2xl bg-surface-2 font-display text-xl font-bold active:bg-surface-3"
              >
                −15
              </button>
              <button
                type="button"
                onClick={() => onAdjustRest(15)}
                className="h-16 rounded-2xl bg-surface-2 font-display text-xl font-bold active:bg-surface-3"
              >
                +15
              </button>
              <button
                type="button"
                onClick={onSkipRest}
                className="h-16 rounded-2xl bg-ink text-bg font-semibold flex items-center justify-center gap-1.5 active:opacity-90"
              >
                {t('focus.skip')} <SkipForward className="w-4 h-4" />
              </button>
            </div>
          ) : row?.completed ? (
            <div key={`done-${cursor.exIndex}-${cursor.setIndex}`} className="space-y-2 animate-panel-enter">
              <div className="flex gap-3">
                {ex.mode === 'weight_reps' && (
                  <Stepper label={t('focus.weight')} unit="kg" decimal value={row.weight_kg} step={step} onChange={(v) => updateSetField(ex.name, cursor.setIndex, 'weight_kg', v)} />
                )}
                {(ex.mode === 'weight_reps' || ex.mode === 'reps_only') && (
                  <Stepper label={t('focus.reps')} unit={t('unit.repsWord')} value={row.reps} step={1} onChange={(v) => updateSetField(ex.name, cursor.setIndex, 'reps', v)} />
                )}
                {ex.mode === 'duration_sec' && (
                  <Stepper label={t('focus.duration')} unit={t('unit.seconds')} value={row.duration_sec} step={5} onChange={(v) => updateSetField(ex.name, cursor.setIndex, 'duration_sec', v)} />
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={undoSet} className="h-14 rounded-2xl bg-surface-2 font-semibold text-ink-2 active:bg-surface-3">
                  {t('plan.undo')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = nextPointAfter(exercises, setsByExercise, cursor.exIndex);
                    if (next) setCursor({ exIndex: next.exIndex, setIndex: next.setIndex });
                    else setFinished(true);
                  }}
                  className="h-14 rounded-2xl bg-ink text-bg font-semibold active:opacity-90"
                >
                  {t('focus.goNext')}
                </button>
              </div>
            </div>
          ) : (
            <div key={`set-${cursor.exIndex}-${cursor.setIndex}`} className="space-y-3 animate-panel-enter">
              {ex.mode !== 'duration_sec' ? (
                <div className="flex gap-3">
                  {ex.mode === 'weight_reps' && (
                    <Stepper label={t('focus.weight')} unit="kg" decimal value={row?.weight_kg} step={step} onChange={(v) => updateSetField(ex.name, cursor.setIndex, 'weight_kg', v)} />
                  )}
                  <Stepper
                    label={ex.executionType === 'alternating' ? t('focus.repsTotal') : isUni ? t('focus.repsPerSide') : t('focus.reps')}
                    unit={t('unit.repsWord')}
                    value={row?.reps}
                    step={1}
                    onChange={(v) => updateSetField(ex.name, cursor.setIndex, 'reps', v)}
                  />
                </div>
              ) : holding ? (
                <div className="text-center py-1">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
                    {holdDisplay?.phase === 'prep' ? t('focus.getReady') : isUni ? sideName(side === 'left' ? leftLabel : rightLabel) : t('focus.keepGoing')}
                  </div>
                  <div className={`font-display text-[72px] leading-none font-bold tabular-nums ${holdDisplay?.phase === 'prep' ? 'text-warn-ink' : 'text-ink'}`}>
                    {holdDisplay?.phase === 'prep' ? holdDisplay.sec : formatClock(holdDisplay?.sec ?? row.duration_sec)}
                  </div>
                </div>
              ) : (
                <Stepper label={t('focus.duration')} unit={t('unit.seconds')} value={row?.duration_sec} step={5} onChange={(v) => updateSetField(ex.name, cursor.setIndex, 'duration_sec', v)} />
              )}

              {isUni && (
                <div className="flex gap-2 text-sm" aria-label={t('focus.sideStatus')}>
                  {[
                    ['left', leftLabel, row?.leftDone],
                    ['right', rightLabel, row?.rightDone],
                  ].map(([key, label, done]) => (
                    <div
                      key={key}
                      className={`flex-1 h-9 rounded-xl flex items-center justify-center gap-1.5 font-semibold ${
                        done ? 'bg-accent/25 text-ink' : key === side ? 'bg-uni/15 text-uni-ink' : 'bg-surface-2 text-faint'
                      }`}
                    >
                      {done && <Check className="w-4 h-4" />}
                      {label}
                    </div>
                  ))}
                </div>
              )}

              {ex.mode === 'duration_sec' ? (
                holding ? (
                  <button
                    type="button"
                    onClick={() => startHold(holdKey)}
                    className="w-full h-16 rounded-2xl bg-surface-2 text-ink font-display text-2xl font-bold flex items-center justify-center gap-2 active:bg-surface-3"
                  >
                    <Square className="w-5 h-5 fill-current" /> {t('focus.stop')}
                  </button>
                ) : (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={startTimed}
                      className="flex-1 h-16 rounded-2xl bg-accent text-on-accent font-display text-2xl font-bold flex items-center justify-center gap-2 active:brightness-95"
                    >
                      <Play className="w-5 h-5 fill-current" />
                      {isUni ? t('focus.startSide', { side: side === 'left' ? leftLabel : rightLabel }) : t('workout.startHold')}
                    </button>
                    <button
                      type="button"
                      onClick={markDone}
                      aria-label={t('focus.completeNoTimer')}
                      className="w-16 h-16 rounded-2xl bg-surface-2 text-ink-2 flex items-center justify-center active:bg-surface-3"
                    >
                      <Check className="w-6 h-6" />
                    </button>
                  </div>
                )
              ) : (
                <button
                  type="button"
                  onClick={markDone}
                  className="w-full h-16 rounded-2xl bg-accent text-on-accent font-display text-2xl font-bold uppercase tracking-wide flex items-center justify-center gap-2 active:brightness-95"
                >
                  <Check className="w-6 h-6" strokeWidth={3} />
                  {isUni ? t('focus.sideDone', { side: sideName(side === 'left' ? leftLabel : rightLabel) }) : t('focus.completeSet')}
                </button>
              )}

              <div className="flex justify-between">
                <button
                  type="button"
                  disabled={cursor.exIndex === 0}
                  onClick={() => goTo(cursor.exIndex - 1)}
                  className="h-10 px-2 -ml-2 flex items-center gap-1 text-sm font-medium text-muted disabled:opacity-30"
                >
                  <ChevronLeft className="w-4 h-4" /> {t('focus.prev')}
                </button>
                <button
                  type="button"
                  disabled={cursor.exIndex === exercises.length - 1}
                  onClick={() => goTo(cursor.exIndex + 1)}
                  className="h-10 px-2 -mr-2 flex items-center gap-1 text-sm font-medium text-muted disabled:opacity-30"
                >
                  {t('focus.nextExercise')} <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Exercise list sheet */}
      {listOpen && (
        <div className="fixed inset-0 z-10 flex flex-col justify-end bg-black/50" onClick={() => setListOpen(false)}>
          <div
            className="w-full max-w-xl mx-auto bg-surface rounded-t-3xl border-t border-line p-4 max-h-[80vh] overflow-y-auto"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 1rem)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-line-strong mx-auto mb-3" />
            <div className="font-display text-xl font-bold mb-2">{plan.title}</div>
            <ol className="divide-y divide-line">
              {plan.hasWarmup && (
                <li>
                  <button type="button" onClick={() => { setShowWarmup(true); setFinished(false); setListOpen(false); }} className="w-full py-3 flex items-center gap-3 text-left">
                    <span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${warmupCompleted ? 'bg-accent text-on-accent' : 'bg-surface-2 text-warn-ink'}`}>
                      {warmupCompleted ? <Check className="w-4 h-4" /> : <Flame className="w-4 h-4" />}
                    </span>
                    <span className="flex-1 font-semibold">{t('focus.warmup')}</span>
                    <span className="text-sm text-muted">{t('unit.minSpaced', { n: 8 })}</span>
                  </button>
                </li>
              )}
              {exercises.map((e, i) => {
                const r = setsByExercise[e.name] || [];
                const done = r.filter((x) => x.completed).length;
                const all = r.length > 0 && done === r.length;
                return (
                  <li key={`${e.slug}-${i}`}>
                    <button type="button" onClick={() => goTo(i)} className="w-full py-3 flex items-center gap-3 text-left">
                      <span
                        className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-sm font-bold ${
                          all ? 'bg-accent text-on-accent' : i === cursor.exIndex ? 'bg-ink text-bg' : 'bg-surface-2 text-ink-2'
                        }`}
                      >
                        {all ? <Check className="w-4 h-4" /> : i + 1}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block font-semibold truncate">{e.label || e.name}</span>
                        <span className="block text-sm text-muted truncate">{e.targetText}</span>
                      </span>
                      <span className="text-sm tabular-nums text-muted">
                        {done}/{r.length}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <button
              type="button"
              onClick={() => { setFinished(true); setShowWarmup(false); setListOpen(false); }}
              className="mt-3 w-full h-12 rounded-2xl bg-surface-2 font-semibold text-ink-2"
            >
              {t('focus.finish')}
            </button>
          </div>
        </div>
      )}

      {/* Move preview (current exercise or the one up next) */}
      {preview && <MovePreview preview={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

/**
 * Guided warm-up: one move at a time with the same layout as a working set
 * (big animation, cue, set/side chips) and the shared hold timer for timed moves
 * (spoken countdown + gong). Rep moves are ticked off per set.
 */
function WarmupStep({
  getMediaUrl,
  startHold,
  holdTimer,
  holdDisplay,
  resting,
  restRemaining,
  restTotal,
  onStartRest,
  onSkipRest,
  onPreview,
  onDone,
  onSkip,
}) {
  const [moveIdx, setMoveIdx] = useState(0);
  const [stepIdx, setStepIdx] = useState(0);
  const warmups = localizedWarmups(getLang());
  const w = warmups[moveIdx];
  const plan = useMemo(() => warmupPlan(w), [w]);
  const step = plan.steps[stepIdx];
  const holdKey = `warmup:${w.slug}:${stepIdx}`;
  const holding = holdTimer?.key === holdKey;
  const isUni = w.executionType === 'unilateral';
  const media = getMediaUrl(w.slug, w.defaultGif);
  // What happens when the rest that is running now ends: 'autoStart' the next timed set,
  // 'announceSet' the next rep set, 'announce' the next move, or nothing.
  const afterRest = useRef(null);
  const wasResting = useRef(false);

  const restFor = (label) => onStartRest(WARMUP_REST_SEC, label);

  const goNextMove = ({ rest = false } = {}) => {
    if (moveIdx >= WARMUP_EXERCISES.length - 1) {
      onDone();
      return;
    }
    const next = warmups[moveIdx + 1];
    setMoveIdx(moveIdx + 1);
    setStepIdx(0);
    if (rest) {
      afterRest.current = 'announce';
      restFor(t('workout.restLabel', { name: w.label || w.name, n: plan.sets }));
    } else {
      say(phrase('upNext', { name: next.label || next.name }));
    }
  };

  // Ends a step and returns what follows it: 'switch' (other side, same set), 'rest' or 'nextMove'.
  const finishStep = (idx) => {
    buzz([60, 60, 60]);
    const after = warmupAfterStep(plan, idx);
    if (after === 'nextMove') {
      goNextMove({ rest: true });
      return after;
    }
    setStepIdx(idx + 1);
    if (after === 'rest') {
      afterRest.current = plan.sec ? 'autoStart' : 'announceSet';
      restFor(t('workout.restLabel', { name: w.label || w.name, n: plan.steps[idx].set }));
    }
    return after;
  };

  // Sides of one set run back to back with a get-ready lead-in, so the phone can stay on
  // the floor; between sets the regular rest timer runs and the next set starts by itself.
  const runStep = (idx, chained = false, prepSec = WARMUP_SWITCH_SEC) => {
    const st = plan.steps[idx];
    const opts = chained
      ? {
          prepSec,
          prepSay: st.side && st.set === plan.steps[idx - 1]?.set ? phrase('switchSide', { side: sideWord(st.side) }) : phrase('setGetInPosition', { n: st.set }),
        }
      : undefined;
    startHold(
      `warmup:${w.slug}:${idx}`,
      plan.sec,
      () => {
        if (finishStep(idx) === 'switch') setTimeout(() => runStep(idx + 1, true), 0);
      },
      opts
    );
  };
  const startTimed = () => {
    unlockAudio();
    runStep(stepIdx);
  };

  // When the rest ends (or is skipped), carry on like the working sets do.
  useEffect(() => {
    if (resting) {
      wasResting.current = true;
      return;
    }
    if (!wasResting.current) return;
    wasResting.current = false;
    const action = afterRest.current;
    afterRest.current = null;
    if (!action) return;
    // let the end-of-rest gong ring first
    const timer = setTimeout(() => {
      if (action === 'autoStart' && plan.sec) runStep(stepIdx, true, WARMUP_AFTER_REST_PREP_SEC);
      else if (action === 'announce') say(phrase('upNext', { name: w.label || w.name }));
      else if (action === 'announceSet') say(phrase('setGetInPosition', { n: step?.set }));
    }, 1200);
    return () => clearTimeout(timer);
  }, [resting]); // eslint-disable-line react-hooks/exhaustive-deps

  const leaveRest = () => {
    afterRest.current = null;
    if (resting) onSkipRest();
  };

  const stepLabel = (st) => (st.side ? `${st.set}·${sideWord(st.side)}` : `Set ${st.set}`);

  if (resting) {
    const detail = step?.side ? `Set ${step.set}/${plan.sets} · ${sideName(sideWord(step.side))}` : `Set ${step?.set}/${plan.sets}`;
    return (
      <div key="wu-rest" className="pt-6 text-center animate-step-rise">
        <RestRing remaining={restRemaining} total={restTotal} />
        <UpNextCard
          item={w}
          src={media}
          detail={stepIdx === 0 ? w.prescription : detail}
          onPreview={() => onPreview({ item: w, src: media, detail: w.prescription })}
        />
        <p className="mt-3 text-xs text-faint">{t('focus.restHint')}</p>
        <button
          type="button"
          onClick={() => {
            leaveRest();
            onSkip();
          }}
          className="mt-4 h-10 px-4 rounded-full text-sm font-semibold text-muted active:bg-surface-2"
        >
          {t('focus.skipWarmup')}
        </button>
      </div>
    );
  }

  return (
    <div key={`wu-${moveIdx}`} className="pt-4 animate-step-slide">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
        <Flame className="w-3.5 h-3.5 text-warn-ink" />
        <span>
          {t('focus.warmupN', { n: moveIdx + 1, total: WARMUP_EXERCISES.length })}
        </span>
        {w.postureTag && <span className="text-faint">· {w.postureTag}</span>}
      </div>
      <h1 className="font-display text-[34px] leading-[1.02] font-bold mt-1 text-balance">{w.label || w.name}</h1>
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-ink-2">
        <span className="font-semibold">{w.prescription}</span>
        <ExecBadge ex={w} />
      </div>

      <button
        type="button"
        onClick={() => onPreview({ item: w, src: media, detail: w.prescription })}
        className="mt-4 w-full rounded-3xl bg-white overflow-hidden border border-line flex items-center justify-center"
        aria-label={t('focus.enlarge')}
      >
        <img src={media} alt={w.englishName || w.name} className="w-full h-[min(30vh,240px)] object-contain" />
      </button>
      <div className="mt-2 flex justify-end">
        <VideoLink item={w} />
      </div>
      {w.cue && <p className="mt-3 text-[15px] leading-snug text-ink-2">{w.cue}</p>}

      <div className="mt-4 flex flex-wrap gap-2" aria-label={t('focus.steps')}>
        {plan.steps.map((st, i) => (
          <button
            key={i}
            type="button"
            onClick={() => !holdTimer && setStepIdx(i)}
            className={`h-11 px-3 rounded-2xl border text-sm font-semibold tabular-nums flex items-center gap-1.5 ${
              i === stepIdx ? 'border-ink bg-ink text-bg' : i < stepIdx ? 'border-accent bg-accent/25 text-ink' : 'border-line bg-surface text-ink-2'
            }`}
          >
            {i < stepIdx && <Check className="w-4 h-4" />}
            {stepLabel(st)}
          </button>
        ))}
      </div>

      <div className="mt-4">
        {plan.sec ? (
          holding ? (
            <div className="text-center py-1">
              <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
                {holdDisplay?.phase === 'prep' ? `${t('focus.getReady')}${step?.side ? ` · ${sideName(sideWord(step.side))}` : ''}` : step?.side ? sideName(sideWord(step.side)) : t('focus.keepGoing')}
              </div>
              <div className={`font-display text-[72px] leading-none font-bold tabular-nums ${holdDisplay?.phase === 'prep' ? 'text-warn-ink' : 'text-ink'}`}>
                {holdDisplay?.phase === 'prep' ? holdDisplay.sec : formatClock(holdDisplay?.sec ?? plan.sec)}
              </div>
            </div>
          ) : (
            <div className="text-center py-1">
              <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">{step?.side ? sideName(sideWord(step.side)) : t('focus.duration')}</div>
              <div className="font-display text-[72px] leading-none font-bold tabular-nums text-ink">{formatClock(plan.sec)}</div>
            </div>
          )
        ) : (
          <div className="text-center py-1">
            <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">{step?.side ? sideName(sideWord(step.side)) : `Set ${step?.set}/${plan.sets}`}</div>
            <div className="font-display text-[72px] leading-none font-bold tabular-nums text-ink">
              {plan.reps}
              <span className="text-2xl text-muted font-semibold ml-1">{t('unit.repsWord')}</span>
            </div>
          </div>
        )}
      </div>

      <div className="mt-4">
        {plan.sec ? (
          holding ? (
            <button
              type="button"
              onClick={() => startHold(holdKey)}
              className="w-full h-16 rounded-2xl bg-surface-2 text-ink font-display text-2xl font-bold flex items-center justify-center gap-2 active:bg-surface-3"
            >
              <Square className="w-5 h-5 fill-current" /> {t('focus.stop')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => startTimed()}
              className="w-full h-16 rounded-2xl bg-accent text-on-accent font-display text-2xl font-bold flex items-center justify-center gap-2 active:brightness-95"
            >
              <Play className="w-5 h-5 fill-current" />
              {isUni && step?.side ? t('focus.startSide', { side: sideWord(step.side) }) : t('workout.startHold')}
            </button>
          )
        ) : (
          <button
            type="button"
            onClick={() => {
              unlockAudio();
              finishStep(stepIdx);
            }}
            className="w-full h-16 rounded-2xl bg-accent text-on-accent font-display text-2xl font-bold uppercase tracking-wide flex items-center justify-center gap-2 active:brightness-95"
          >
            <Check className="w-6 h-6" strokeWidth={3} /> {t('focus.setDone')}
          </button>
        )}
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => {
            if (holding) startHold(holdKey);
            leaveRest();
            goNextMove();
          }}
          className="h-12 rounded-2xl bg-surface-2 text-ink-2 font-semibold flex items-center justify-center gap-1.5"
        >
          <SkipForward className="w-4 h-4" /> {t('focus.skipMove')}
        </button>
        <button
          type="button"
          onClick={() => {
            if (holding) startHold(holdKey);
            leaveRest();
            onSkip();
          }}
          className="h-12 rounded-2xl text-muted font-medium"
        >
          {t('focus.skipWarmup')}
        </button>
      </div>
    </div>
  );
}

function FinishStep({ summary, elapsed, notes, onNotesChange, onSaveNotes, onClose }) {
  const [saved, setSaved] = useState(false);
  const allDone = summary.setsDone === summary.setsTotal;
  return (
    <div className="pt-8 animate-step-rise">
      <div className="w-16 h-16 rounded-full bg-accent text-on-accent flex items-center justify-center">
        <Check className="w-8 h-8" strokeWidth={3} />
      </div>
      <h1 className="font-display text-[40px] leading-none font-bold mt-4">{allDone ? t('focus.doneTitle') : t('focus.partialTitle')}</h1>
      <p className="mt-2 text-ink-2">
        {allDone ? t('focus.doneBody') : t('focus.partialBody', { n: summary.setsTotal - summary.setsDone })}
      </p>
      <dl className="mt-6 grid grid-cols-3 gap-2">
        {[
          ['Set', `${summary.setsDone}/${summary.setsTotal}`],
          [t('focus.volume'), summary.volumeKg ? `${fmtNum(summary.volumeKg)} kg` : '—'],
          [t('focus.duration'), formatClock(elapsed)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-2xl bg-surface border border-line p-3">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">{k}</dt>
            <dd className="font-display text-2xl font-bold tabular-nums mt-0.5">{v}</dd>
          </div>
        ))}
      </dl>
      <label className="block mt-6">
        <span className="text-sm font-semibold text-ink-2">{t('focus.noteForCoach')}</span>
        <textarea
          value={notes}
          onChange={(e) => {
            setSaved(false);
            onNotesChange(e.target.value);
          }}
          rows={3}
          placeholder={t('focus.notePlaceholder')}
          className="mt-1.5 w-full rounded-2xl bg-surface border border-line p-3 text-[15px] text-ink placeholder:text-faint outline-none focus:border-ink"
        />
      </label>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => {
            onSaveNotes();
            setSaved(true);
          }}
          className="h-14 rounded-2xl bg-surface-2 font-semibold text-ink-2"
        >
          {saved ? t('focus.noteSaved') : t('focus.saveNote')}
        </button>
        <button type="button" onClick={onClose} className="h-14 rounded-2xl bg-ink text-bg font-semibold">
          {t('common.close')}
        </button>
      </div>
    </div>
  );
}
