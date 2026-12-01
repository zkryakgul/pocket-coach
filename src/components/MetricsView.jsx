import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Camera,
  Check,
  Footprints,
  Loader2,
  Ruler,
  Scale,
  Sparkles,
  Trash2,
  TrendingDown,
} from 'lucide-react';
import { t } from '../i18n/core.js';
import { resolveProfile } from '../../shared/profile.js';
import CoachMarkdown from './CoachMarkdown.jsx';

async function compressPosturePhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const maxDim = 960;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function WeightSvgChart({ points, profile }) {
  const validPoints = (points || []).filter(
    (p) => p.weight_kg !== null && p.weight_kg !== undefined
  );

  if (validPoints.length === 0) {
    return (
      <div className="h-40 flex items-center justify-center text-xs text-faint">
        {t('metrics.noWeight')}
      </div>
    );
  }

  const w = 360;
  const h = 155;
  const padX = 28;
  const padY = 24;

  // Compute 7-entry moving average to smooth out daily water fluctuations
  const movingAvg = validPoints.map((_, idx) => {
    const slice = validPoints.slice(Math.max(0, idx - 6), idx + 1);
    const sum = slice.reduce((acc, s) => acc + Number(s.weight_kg), 0);
    return Math.round((sum / slice.length) * 100) / 100;
  });

  const weights = validPoints.map((p) => Number(p.weight_kg));
  const minW = Math.min(...weights, profile.baselineWeightKg - 2) - 0.6;
  const maxW = Math.max(...weights, profile.baselineWeightKg) + 0.6;
  const range = Math.max(1, maxW - minW);

  const toX = (idx) =>
    validPoints.length === 1
      ? w / 2
      : padX + (idx / (validPoints.length - 1)) * (w - padX * 2);
  const toY = (val) => h - padY - ((val - minW) / range) * (h - padY * 2);

  const pathD = validPoints
    .map(
      (p, idx) =>
        `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(p.weight_kg).toFixed(1)}`
    )
    .join(' ');

  const avgPathD = movingAvg
    .map((avg, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(avg).toFixed(1)}`)
    .join(' ');

  const baselineY = toY(profile.baselineWeightKg);

  return (
    <div className="space-y-1.5">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-44 overflow-visible">
        {/* Baseline 84kg dashed line */}
        <line
          x1={padX}
          y1={baselineY}
          x2={w - padX}
          y2={baselineY}
          stroke="var(--c-faint)"
          strokeDasharray="4 4"
          strokeWidth="1"
        />
        <text x={w - padX} y={baselineY - 5} textAnchor="end" className="fill-muted text-[9px]">
          {t('metrics.baselineLine', { kg: profile.baselineWeightKg })}
        </text>

        {/* 7-Day Moving Average Smooth Line */}
        {validPoints.length > 2 && (
          <path
            d={avgPathD}
            fill="none"
            stroke="var(--c-info)"
            strokeWidth="2"
            strokeDasharray="5 3"
            strokeLinecap="round"
          />
        )}

        {/* Daily Weight Polyline */}
        {validPoints.length > 1 && (
          <path
            d={pathD}
            fill="none"
            stroke="var(--c-ink)"
            strokeWidth="2.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Data points */}
        {validPoints.map((p, idx) => {
          const cx = toX(idx);
          const cy = toY(p.weight_kg);
          const showLabel = idx === 0 || idx === validPoints.length - 1 || validPoints.length <= 6;
          return (
            <g key={p.date}>
              <circle
                cx={cx}
                cy={cy}
                r="4.5"
                className="fill-accent stroke-on-accent"
                strokeWidth="2"
              />
              {showLabel && (
                <>
                  <text
                    x={cx}
                    y={cy - 9}
                    textAnchor="middle"
                    className="fill-accent-ink text-[10px] font-bold"
                  >
                    {p.weight_kg}
                  </text>
                  <text
                    x={cx}
                    y={h - 4}
                    textAnchor="middle"
                    className="fill-faint text-[9px]"
                  >
                    {p.date.slice(5)}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>

      {validPoints.length > 2 && (
        <div className="flex items-center justify-center gap-4 text-[10px] text-muted">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-1 rounded bg-accent inline-block" /> {t('metrics.dailyWeigh')}
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-1 rounded bg-info inline-block" /> {t('metrics.trend7')}
          </span>
        </div>
      )}
    </div>
  );
}

export default function MetricsView({
  bundle,
  onUpdateMetrics,
  onJumpToDate,
  onBundleUpdated,
}) {
  const profile = resolveProfile(bundle?.profile);
  const [weightInput, setWeightInput] = useState('');
  const [waistInput, setWaistInput] = useState('');
  const [stepsInput, setStepsInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');

  // Posture photo state
  const photoInputRef = useRef(null);
  const [viewType, setViewType] = useState('side');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [analyzingId, setAnalyzingId] = useState(null);
  const [analysisError, setAnalysisError] = useState('');

  useEffect(() => {
    setWeightInput(
      bundle.metrics?.weight_kg !== null && bundle.metrics?.weight_kg !== undefined
        ? String(bundle.metrics.weight_kg)
        : ''
    );
    setWaistInput(
      bundle.metrics?.waist_cm !== null && bundle.metrics?.waist_cm !== undefined
        ? String(bundle.metrics.waist_cm)
        : ''
    );
    setStepsInput(bundle.metrics?.steps ? String(bundle.metrics.steps) : '');
  }, [bundle.date, bundle.metrics?.weight_kg, bundle.metrics?.waist_cm, bundle.metrics?.steps]);

  const weightEntries = useMemo(
    () => (bundle.weightHistory || []).filter((x) => x.weight_kg !== null),
    [bundle.weightHistory]
  );

  const latestWeight =
    weightEntries.length > 0
      ? weightEntries[weightEntries.length - 1].weight_kg
      : profile.baselineWeightKg;

  const diffKg = Math.round((latestWeight - profile.baselineWeightKg) * 10) / 10;
  const bmi =
    Math.round((latestWeight / Math.pow(profile.heightCm / 100, 2)) * 10) / 10;

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onUpdateMetrics({
        date: bundle.date,
        weight_kg: weightInput === '' ? null : Number(weightInput),
        waist_cm: waistInput === '' ? null : Number(waistInput),
        steps: stepsInput === '' ? 0 : Number(stepsInput),
      });
      setSavedMsg(t('metrics.savedCheck'));
      setTimeout(() => setSavedMsg(''), 2000);
    } finally {
      setSaving(false);
    }
  };

  const posturePhotos = bundle.posturePhotos || [];
  const latestPhoto = posturePhotos[0] || null;
  const earliestSameViewPhoto =
    latestPhoto
      ? [...posturePhotos]
          .reverse()
          .find((p) => p.view_type === latestPhoto.view_type && p.id !== latestPhoto.id) || null
      : null;

  const handlePhotoSelect = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingPhoto(true);
    setAnalysisError('');
    try {
      const dataUrl = await compressPosturePhoto(file);
      const res = await fetch('/api/posture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: bundle.date,
          view_type: viewType,
          imageDataUrl: dataUrl,
        }),
      });
      const data = await res.json();
      if (data.bundle && onBundleUpdated) {
        onBundleUpdated(data.bundle);
      }
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleAnalyzePosture = async (photoId, compareWithId) => {
    setAnalyzingId(photoId);
    setAnalysisError('');
    try {
      const res = await fetch(`/api/posture/${photoId}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ compareWithId, date: bundle.date }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('metrics.analysisFailed'));
      if (data.bundle && onBundleUpdated) {
        onBundleUpdated(data.bundle);
      }
    } catch (err) {
      setAnalysisError(err.message);
    } finally {
      setAnalyzingId(null);
    }
  };

  const handleDeletePhoto = async (photoId) => {
    const res = await fetch(
      `/api/posture/${photoId}?date=${encodeURIComponent(bundle.date)}`,
      { method: 'DELETE' }
    );
    const data = await res.json();
    if (data.bundle && onBundleUpdated) {
      onBundleUpdated(data.bundle);
    }
  };

  return (
    <div className="space-y-4">
      {/* Summary KPI Cards */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="rounded-2xl bg-surface/90 border border-line p-3">
          <div className="text-[11px] text-muted">{t('metrics.currentWeight')}</div>
          <div className="text-lg font-extrabold text-ink tabular-nums mt-0.5">
            {latestWeight} <span className="text-xs font-normal text-muted">kg</span>
          </div>
          <div className="text-[10px] text-accent-ink font-semibold">{t('metrics.bmi', { bmi })}</div>
        </div>

        <div className="rounded-2xl bg-surface/90 border border-line p-3">
          <div className="text-[11px] text-muted">{t('metrics.totalChange')}</div>
          <div
            className={`text-lg font-extrabold tabular-nums mt-0.5 ${
              diffKg <= 0 ? 'text-accent-ink' : 'text-warn-ink'
            }`}
          >
            {diffKg > 0 ? `+${diffKg}` : diffKg} kg
          </div>
          <div className="text-[10px] text-muted">{t('metrics.weeklyTarget', { kg: profile.weeklyLossTargetKg?.[1] ?? 0.5 })}</div>
        </div>

        <div className="rounded-2xl bg-surface/90 border border-line p-3">
          <div className="text-[11px] text-muted">{t('metrics.stepsToday')}</div>
          <div className="text-lg font-extrabold text-info-ink tabular-nums mt-0.5">
            {bundle.metrics?.steps || 0}
          </div>
          <div className="text-[10px] text-muted">{t('metrics.stepsTarget', { k: Math.round(profile.targets.stepsTarget / 1000) })}</div>
        </div>
      </div>

      {/* Daily Weight, Waist & Steps Input Form */}
      <form
        onSubmit={handleSave}
        className="rounded-2xl bg-surface/90 border border-line p-4 space-y-3"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-ink">{t('metrics.logTitle', { date: bundle.date })}</h2>
          {savedMsg && <span className="text-xs font-semibold text-accent-ink">{savedMsg}</span>}
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <label className="space-y-1 block">
            <span className="text-[11px] text-muted flex items-center gap-1">
              <Scale className="w-3.5 h-3.5 text-accent-ink" /> {t('metrics.weightKg')}
            </span>
            <input
              type="number"
              inputMode="decimal"
              step="0.1"
              placeholder={String(profile.baselineWeightKg)}
              value={weightInput}
              onChange={(e) => setWeightInput(e.target.value)}
              className="w-full rounded-xl bg-bg border border-line px-2.5 py-2.5 text-sm font-bold text-ink focus:outline-none focus:border-accent"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] text-muted flex items-center gap-1">
              <Ruler className="w-3.5 h-3.5 text-uni-ink" /> {t('metrics.waistCm')}
            </span>
            <input
              type="number"
              inputMode="decimal"
              step="0.5"
              placeholder={t('metrics.optional')}
              value={waistInput}
              onChange={(e) => setWaistInput(e.target.value)}
              className="w-full rounded-xl bg-bg border border-line px-2.5 py-2.5 text-sm font-bold text-ink placeholder:text-faint placeholder:font-normal focus:outline-none focus:border-accent"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-[11px] text-muted flex items-center gap-1">
              <Footprints className="w-3.5 h-3.5 text-info-ink" /> {t('metrics.steps')}
            </span>
            <input
              type="number"
              inputMode="numeric"
              step="100"
              placeholder="8500"
              value={stepsInput}
              onChange={(e) => setStepsInput(e.target.value)}
              className="w-full rounded-xl bg-bg border border-line px-2.5 py-2.5 text-sm font-bold text-ink focus:outline-none focus:border-accent"
            />
          </label>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="w-full py-2.5 rounded-xl bg-accent hover:bg-accent disabled:opacity-60 text-on-accent text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-98"
        >
          {saving ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" /> {t('metrics.saving')}
            </>
          ) : savedMsg ? (
            <>
              <Check className="w-4 h-4" /> {t('app.saved')}
            </>
          ) : (
            t('metrics.save')
          )}
        </button>
      </form>

      {/* Weight History Trend Chart */}
      <div className="rounded-2xl bg-surface/90 border border-line p-4">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <TrendingDown className="w-4 h-4 text-accent-ink" />
            <h3 className="text-sm font-bold text-ink">{t('metrics.trendTitle')}</h3>
          </div>
          <span className="text-[11px] text-muted">{t('metrics.heightBaseline', { cm: profile.heightCm, kg: profile.baselineWeightKg })}</span>
        </div>
        <WeightSvgChart profile={profile} points={bundle.weightHistory} />
      </div>

      {/* Posture & Side-Profile Check-in + Gemini 4 Neon Before/After Comparison */}
      <div className="rounded-2xl bg-surface/90 border border-line p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-ink">
              {t('metrics.postureTitle')}
            </h3>
            <p className="text-xs text-muted">
              {t('metrics.postureHint')}
            </p>
          </div>

          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handlePhotoSelect}
          />
          <button
            type="button"
            disabled={uploadingPhoto}
            onClick={() => photoInputRef.current?.click()}
            className="px-3 py-2 rounded-xl bg-uni hover:bg-uni disabled:opacity-50 text-on-accent text-xs font-extrabold flex items-center gap-1.5 shrink-0 active:scale-95"
          >
            {uploadingPhoto ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Camera className="w-4 h-4" />
            )}
            {t('metrics.addPhoto')}
          </button>
        </div>

        <div className="flex gap-1.5">
          {[
            { id: 'side', label: t('metrics.viewSide') },
            { id: 'front', label: t('metrics.viewFront') },
            { id: 'back', label: t('metrics.viewBack') },
          ].map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => setViewType(v.id)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition-colors ${
                viewType === v.id
                  ? 'bg-uni/20 text-uni-ink border-uni/40'
                  : 'bg-bg text-muted border-line'
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>

        {latestPhoto ? (
          <div className="space-y-3 pt-1">
            {/* Before vs Current Side-by-Side Comparison when 2+ photos exist */}
            {earliestSameViewPhoto ? (
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-muted text-center">
                    {t('metrics.firstPhoto', { date: earliestSameViewPhoto.date })}
                  </div>
                  <img
                    src={earliestSameViewPhoto.imageUrl}
                    alt={t('metrics.firstPhotoAlt')}
                    className="w-full h-48 object-cover rounded-xl bg-bg border border-line"
                  />
                </div>
                <div className="space-y-1">
                  <div className="text-[11px] font-bold text-accent-ink text-center">
                    {t('metrics.latestPhoto', { date: latestPhoto.date })}
                  </div>
                  <img
                    src={latestPhoto.imageUrl}
                    alt={t('metrics.latestPhotoAlt')}
                    className="w-full h-48 object-cover rounded-xl bg-bg border border-accent/40"
                  />
                </div>
              </div>
            ) : (
              <div className="relative">
                <img
                  src={latestPhoto.imageUrl}
                  alt={t('metrics.photoAlt')}
                  className="w-full max-h-64 object-contain rounded-xl bg-bg border border-line"
                />
                <button
                  type="button"
                  onClick={() => handleDeletePhoto(latestPhoto.id)}
                  title={t('metrics.deletePhoto')}
                  className="absolute top-2 right-2 p-2 rounded-xl bg-bg/80 text-ink-2 hover:text-danger-ink"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={analyzingId === latestPhoto.id}
              onClick={() =>
                handleAnalyzePosture(latestPhoto.id, earliestSameViewPhoto?.id)
              }
              className="w-full py-2.5 rounded-xl bg-uni disabled:opacity-50 text-on-accent text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-md active:scale-98"
            >
              {analyzingId === latestPhoto.id ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> {t('metrics.analysing')}
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  {earliestSameViewPhoto
                    ? t('metrics.compare')
                    : t('metrics.analyse')}
                </>
              )}
            </button>

            {analysisError && (
              <p className="text-xs text-danger-ink font-medium">{analysisError}</p>
            )}

            {latestPhoto.ai_summary && (
              <div className="rounded-xl bg-bg border border-uni/30 p-3.5">
                <div className="text-[11px] font-extrabold text-uni-ink mb-1.5">
                  {t('metrics.analysisTitle')}
                </div>
                <CoachMarkdown content={latestPhoto.ai_summary} />
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-faint py-1">
            {t('metrics.noPhotos')}
          </p>
        )}
      </div>

      {/* Weekly Schedule Reference */}
      <div className="rounded-2xl bg-surface/90 border border-line p-4 space-y-2.5">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-accent-ink" />
          <h3 className="text-sm font-bold text-ink">{t('metrics.next7')}</h3>
        </div>
        <div className="space-y-1.5">
          {(bundle.week || []).map((item) => {
            const isTodayPlan = bundle.date === item.date;
            return (
              <button
                key={item.date}
                type="button"
                onClick={() => onJumpToDate(item.date)}
                className={`w-full text-left rounded-xl px-3 py-2 border flex items-center justify-between gap-2 transition-colors ${
                  isTodayPlan
                    ? 'bg-accent/10 border-accent/40'
                    : 'bg-bg/60 border-line/80 hover:border-line-strong'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-ink">
                    {item.dayName} {Number(item.date.slice(8))} — <span className="text-accent-ink">{item.title}</span>
                  </div>
                  <div className="text-[11px] text-muted truncate">{item.subtitle}</div>
                </div>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-surface-2 text-ink-2 shrink-0">
                  {['strength', 'cardio', 'mobility', 'rest'].includes(item.kind) ? t(`kind.${item.kind}`) : item.kind}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
