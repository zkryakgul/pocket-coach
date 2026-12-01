import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Droplets,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  Utensils,
} from 'lucide-react';
import { t } from '../i18n/core.js';
import { resolveProfile } from '../../shared/profile.js';

function MacroBar({ label, current, target, subtext, colorClass }) {
  const pct = Math.min(100, Math.round((current / target) * 100));
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between text-xs">
        <span className="font-bold text-ink-2">{label}</span>
        <span className="tabular-nums text-ink-2">
          <strong className="text-ink">{Math.round(current)}</strong> / {target}{' '}
          <span className="text-faint">{subtext}</span>
        </span>
      </div>
      <div className="h-2.5 rounded-full bg-surface-2 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${colorClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

const WATER_QUICK_ML = [250, 330, 500, 600];

export default function NutritionView({
  bundle,
  onAddMeal,
  onDeleteMeal,
  onUpdateMetrics,
}) {
  const profile = resolveProfile(bundle?.profile);
  const [manualOpen, setManualOpen] = useState(false);
  const [mealName, setMealName] = useState('');
  const [calories, setCalories] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fat, setFat] = useState('');

  // Custom water ml input + per-action loading indicators
  const [customWaterMl, setCustomWaterMl] = useState('');
  const [busyKey, setBusyKey] = useState(null);
  const [justAddedKey, setJustAddedKey] = useState(null);

  const totals = useMemo(() => {
    return (bundle.nutritionLogs || []).reduce(
      (acc, item) => ({
        calories: acc.calories + (Number(item.calories) || 0),
        protein: acc.protein + (Number(item.protein_g) || 0),
        carbs: acc.carbs + (Number(item.carbs_g) || 0),
        fat: acc.fat + (Number(item.fat_g) || 0),
      }),
      { calories: 0, protein: 0, carbs: 0, fat: 0 }
    );
  }, [bundle.nutritionLogs]);

  const water = Math.round(Number(bundle.metrics?.water_liters || 0) * 1000) / 1000;
  const waterMl = Math.round(water * 1000);
  const waterPct = Math.min(100, Math.round((water / profile.targets.waterTarget) * 100));

  const runWithFeedback = async (key, fn) => {
    setBusyKey(key);
    try {
      await fn();
      setJustAddedKey(key);
      setTimeout(() => {
        setJustAddedKey((prev) => (prev === key ? null : prev));
      }, 900);
    } finally {
      setBusyKey(null);
    }
  };

  const addWaterMl = (deltaMl, key) => {
    const nextLiters = Math.max(0, Math.round((waterMl + deltaMl)) / 1000);
    return runWithFeedback(key, () =>
      onUpdateMetrics({
        date: bundle.date,
        water_liters: nextLiters,
      })
    );
  };

  const handleCustomWaterSubmit = async (e) => {
    e.preventDefault();
    const ml = Math.round(Number(customWaterMl));
    if (!ml || ml <= 0) return;
    setCustomWaterMl('');
    await addWaterMl(ml, 'water-custom');
  };

  const handleResetWater = () =>
    runWithFeedback('water-reset', () =>
      onUpdateMetrics({
        date: bundle.date,
        water_liters: 0,
      })
    );

  const handleManualSubmit = async (e) => {
    e.preventDefault();
    if (!mealName.trim()) return;
    await runWithFeedback('manual-meal', async () => {
      await onAddMeal({
        date: bundle.date,
        meal_name: mealName.trim(),
        calories: Number(calories) || 0,
        protein_g: Number(protein) || 0,
        carbs_g: Number(carbs) || 0,
        fat_g: Number(fat) || 0,
      });
      setMealName('');
      setCalories('');
      setProtein('');
      setCarbs('');
      setFat('');
      setManualOpen(false);
    });
  };

  return (
    <div className="space-y-4">
      {/* Macro Progress Card */}
      <div className="rounded-2xl bg-surface/90 border border-line p-4 space-y-3.5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-ink">{t('nutrition.dailyTargets')}</h2>
            <p className="text-xs text-muted">
              {t('nutrition.priority', profile.targets)}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-xl bg-accent/15 text-accent-ink text-xs font-bold tabular-nums">
            {Math.round(totals.protein)}g P
          </span>
        </div>

        <MacroBar
          label={t('nutrition.proteinPriority')}
          current={totals.protein}
          target={profile.targets.proteinTarget}
          subtext="g"
          colorClass="bg-accent"
        />
        <MacroBar
          label={t('nutrition.calories')}
          current={totals.calories}
          target={profile.targets.caloriesTarget}
          subtext="kcal"
          colorClass="bg-info"
        />

        <div className="grid grid-cols-2 gap-3 pt-1">
          <MacroBar
            label={t('nutrition.carbs')}
            current={totals.carbs}
            target={profile.targets.carbsTarget}
            subtext="g"
            colorClass="bg-warn"
          />
          <MacroBar
            label={t('nutrition.fat')}
            current={totals.fat}
            target={profile.targets.fatTarget}
            subtext="g"
            colorClass="bg-uni"
          />
        </div>
      </div>

      {/* Hydration Tracker with Bottle Presets + Custom ML Input */}
      <div className="rounded-2xl bg-surface/90 border border-line p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-info/15 text-info-ink flex items-center justify-center">
              <Droplets className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-ink">{t('nutrition.water')}</div>
              <div className="text-xs text-muted">{t('nutrition.waterTarget', profile.targets)}</div>
            </div>
          </div>

          <div className="text-right">
            <div className="text-lg font-extrabold text-info-ink tabular-nums leading-tight">
              {water.toFixed(2).replace(/\.?0+$/, '')} L
            </div>
            <div className="text-[11px] text-muted tabular-nums">{waterMl} ml</div>
          </div>
        </div>

        <div className="h-2.5 rounded-full bg-surface-2 overflow-hidden">
          <div
            className="h-full rounded-full bg-info transition-all duration-300"
            style={{ width: `${waterPct}%` }}
          />
        </div>

        {/* Quick Bottle Buttons (250ml, 330ml, 500ml, 600ml) */}
        <div className="grid grid-cols-4 gap-2">
          {WATER_QUICK_ML.map((ml) => {
            const key = `w-${ml}`;
            const isBusy = busyKey === key;
            const isDone = justAddedKey === key;
            return (
              <button
                key={ml}
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => addWaterMl(ml, key)}
                className="py-2.5 rounded-xl bg-info/15 hover:bg-info/25 border border-info/25 text-xs font-extrabold text-info-ink flex items-center justify-center gap-1 active:scale-95 transition-all"
              >
                {isBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : isDone ? (
                  <Check className="w-3.5 h-3.5 text-accent-ink" />
                ) : (
                  `+${ml}ml`
                )}
              </button>
            );
          })}
        </div>

        {/* Custom Milliliter Input + Subtract / Reset */}
        <form onSubmit={handleCustomWaterSubmit} className="flex items-center gap-2">
          <div className="flex-1 flex items-center bg-bg border border-line rounded-xl px-3 py-2 focus-within:border-info">
            <input
              type="number"
              inputMode="numeric"
              min="1"
              max="5000"
              placeholder={t('nutrition.customAmount')}
              value={customWaterMl}
              onChange={(e) => setCustomWaterMl(e.target.value)}
              className="w-full bg-transparent text-xs font-bold text-ink placeholder:text-faint placeholder:font-normal focus:outline-none tabular-nums"
            />
            <span className="text-xs font-semibold text-muted ml-1.5">ml</span>
          </div>

          <button
            type="submit"
            disabled={!customWaterMl || Boolean(busyKey)}
            className="px-3.5 py-2 rounded-xl bg-info hover:bg-info disabled:opacity-40 text-on-accent text-xs font-extrabold flex items-center gap-1 shrink-0 active:scale-95"
          >
            {busyKey === 'water-custom' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <>
                <Plus className="w-3.5 h-3.5 stroke-[2.5]" /> {t('common.add')}
              </>
            )}
          </button>

          {waterMl > 0 && (
            <button
              type="button"
              disabled={Boolean(busyKey)}
              onClick={() => addWaterMl(-250, 'water-minus')}
              title={t('nutrition.minus250')}
              className="px-2.5 py-2 rounded-xl bg-surface-2 hover:bg-surface-3 text-[11px] font-bold text-ink-2 shrink-0 active:scale-95"
            >
              -250
            </button>
          )}

          {waterMl > 0 && (
            <button
              type="button"
              disabled={Boolean(busyKey)}
              onClick={handleResetWater}
              title={t('nutrition.resetWater')}
              className="p-2 rounded-xl bg-surface-2 hover:bg-surface-3 text-muted hover:text-danger-ink shrink-0 active:scale-95"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </form>
      </div>

      {/* One-tap meal presets (from the user profile) */}
      <div className="rounded-2xl bg-surface/90 border border-line p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-ink">{profile.mealPresetsTitle}</h3>
            <p className="text-xs text-muted">{t('nutrition.oneTap')}</p>
          </div>
          <button
            type="button"
            onClick={() => setManualOpen((v) => !v)}
            className="px-3 py-1.5 rounded-xl bg-surface-2 text-xs font-bold text-accent-ink hover:bg-surface-3 active:scale-95"
          >
            {manualOpen ? t('common.close') : t('nutrition.manualMeal')}
          </button>
        </div>

        <div className="accordion-wrap" data-open={manualOpen ? 'true' : 'false'}>
          <div className="accordion-inner">
            <form
              onSubmit={handleManualSubmit}
              className="rounded-xl bg-bg border border-line p-3 space-y-2.5 mt-1"
            >
            <input
              type="text"
              required
              placeholder={t('nutrition.mealName')}
              value={mealName}
              onChange={(e) => setMealName(e.target.value)}
              className="w-full rounded-xl bg-surface border border-line px-3 py-2 text-sm text-ink focus:outline-none focus:border-accent"
            />
            <div className="grid grid-cols-4 gap-2">
              <input
                type="number"
                inputMode="numeric"
                required
                placeholder="kcal"
                value={calories}
                onChange={(e) => setCalories(e.target.value)}
                className="rounded-xl bg-surface border border-line px-2.5 py-2 text-xs text-ink text-center"
              />
              <input
                type="number"
                inputMode="decimal"
                required
                placeholder={t('nutrition.protG')}
                value={protein}
                onChange={(e) => setProtein(e.target.value)}
                className="rounded-xl bg-surface border border-line px-2.5 py-2 text-xs text-ink text-center"
              />
              <input
                type="number"
                inputMode="decimal"
                placeholder={t('nutrition.carbG')}
                value={carbs}
                onChange={(e) => setCarbs(e.target.value)}
                className="rounded-xl bg-surface border border-line px-2.5 py-2 text-xs text-ink text-center"
              />
              <input
                type="number"
                inputMode="decimal"
                placeholder={t('nutrition.fatG')}
                value={fat}
                onChange={(e) => setFat(e.target.value)}
                className="rounded-xl bg-surface border border-line px-2.5 py-2 text-xs text-ink text-center"
              />
            </div>
            <button
              type="submit"
              disabled={busyKey === 'manual-meal'}
              className="w-full py-2.5 rounded-xl bg-accent disabled:opacity-60 text-on-accent text-xs font-extrabold flex items-center justify-center gap-1.5 active:scale-98"
            >
              {busyKey === 'manual-meal' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Kaydediliyor...
                </>
              ) : (
                t('nutrition.saveMeal')
              )}
            </button>
            </form>
          </div>
        </div>

        <div className="space-y-2">
          {profile.mealPresets.map((preset) => {
            const key = `preset-${preset.id}`;
            const isBusy = busyKey === key;
            const isAdded = justAddedKey === key;
            return (
              <div
                key={preset.id}
                className="rounded-xl bg-bg/70 border border-line/90 p-2.5 flex items-center justify-between gap-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-accent/15 text-accent-ink">
                      {preset.tag}
                    </span>
                    <span className="text-xs font-bold text-ink truncate">{preset.name}</span>
                  </div>
                  <div className="text-[11px] text-muted mt-1 tabular-nums">
                    {preset.calories} kcal •{' '}
                    <strong className="text-accent-ink">{preset.protein_g}g P</strong> •{' '}
                    {preset.carbs_g}g {t('macro.c')} • {preset.fat_g}g {t('macro.f')}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    runWithFeedback(key, () =>
                      onAddMeal({
                        date: bundle.date,
                        meal_name: preset.name,
                        calories: preset.calories,
                        protein_g: preset.protein_g,
                        carbs_g: preset.carbs_g,
                        fat_g: preset.fat_g,
                      })
                    )
                  }
                  aria-label={t('nutrition.addNamed', { name: preset.name })}
                  className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 font-bold transition-all active:scale-95 ${
                    isAdded
                      ? 'bg-accent text-on-accent scale-105'
                      : 'bg-accent hover:bg-accent text-on-accent'
                  }`}
                >
                  {isBusy ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : isAdded ? (
                    <Check className="w-5 h-5 stroke-[2.75]" />
                  ) : (
                    <Plus className="w-5 h-5 stroke-[2.5]" />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Logged Meals Today */}
      <div className="rounded-2xl bg-surface/90 border border-line p-4 space-y-2.5">
        <div className="flex items-center gap-2">
          <Utensils className="w-4 h-4 text-accent-ink" />
          <h3 className="text-sm font-bold text-ink">
            {t('nutrition.eatenToday', { n: bundle.nutritionLogs?.length || 0 })}
          </h3>
        </div>

        {!bundle.nutritionLogs?.length ? (
          <p className="text-xs text-faint py-2">{t('nutrition.noMeals')}</p>
        ) : (
          <div className="space-y-2">
            {bundle.nutritionLogs.map((log) => {
              const delKey = `del-${log.id}`;
              const isDeleting = busyKey === delKey;
              return (
                <div
                  key={log.id}
                  className={`flex items-center justify-between gap-2 rounded-xl bg-bg/60 border border-line/80 px-3 py-2 transition-opacity ${
                    isDeleting ? 'opacity-50' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-ink truncate">
                      {log.meal_name}
                    </div>
                    <div className="text-[11px] text-muted tabular-nums">
                      {log.calories} kcal | {log.protein_g}g P | {log.carbs_g}g {t('macro.c')} | {log.fat_g}g {t('macro.f')}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isDeleting}
                    onClick={() => runWithFeedback(delKey, () => onDeleteMeal(log.id))}
                    aria-label={t('nutrition.deleteNamed', { name: log.meal_name })}
                    className="p-2 rounded-lg text-faint hover:text-danger-ink hover:bg-surface-2 active:scale-95"
                  >
                    {isDeleting ? (
                      <Loader2 className="w-4 h-4 animate-spin text-danger-ink" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Foods to Avoid Warning */}
      {profile.avoidFoods?.length > 0 && (
        <div className="rounded-2xl bg-danger/25 border border-danger/25 p-3.5 flex gap-2.5 items-start">
          <AlertTriangle className="w-4 h-4 text-danger-ink shrink-0 mt-0.5" />
          <div className="text-xs text-danger-ink/90 leading-relaxed">
            <strong className="text-danger-ink">{t('nutrition.avoid')}</strong>{' '}
            {profile.avoidFoods.join(' • ')}
          </div>
        </div>
      )}
    </div>
  );
}
