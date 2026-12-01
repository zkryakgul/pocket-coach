import React, { useEffect, useState } from 'react';
import { Bed, Dumbbell, Footprints, Home, MapPin, Plane, Sparkles, StretchHorizontal, Undo2, X } from 'lucide-react';
import { fmtDate, getLang, t } from '../i18n/core.js';
import { localizeTemplate } from '../../shared/i18n/localize.js';

// Day-first plan controls for the workout tab: week strip, context chip/sheet,
// coach change banner and the manual "change this day" picker.

const KIND_ICON = {
  strength: Dumbbell,
  cardio: Footprints,
  mobility: StretchHorizontal,
  rest: Bed,
};

const locationLabel = (loc) => t(`location.${loc}`);
const LOCATION_ICON = { gym: Dumbbell, home: Home, travel: Plane };

// Equipment the user can toggle at home / on the road (bodyweight is always on).
const EQUIPMENT_OPTIONS = [
  { id: 'dumbbell', labelKey: 'equipment.dumbbell' },
  { id: 'band', labelKey: 'equipment.band' },
  { id: 'bench', labelKey: 'equipment.bench' },
  { id: 'treadmill', labelKey: 'equipment.treadmill' },
];

function addDaysIso(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function dayLabel(date, todayStr, fallback) {
  if (date === todayStr) return t('app.today');
  if (date === addDaysIso(todayStr, 1)) return t('day.tomorrow');
  if (date === addDaysIso(todayStr, -1)) return t('day.yesterday');
  return fallback;
}

function shortTitle(entry) {
  const title = entry.kind === 'rest' ? t('day.rest') : entry.title;
  return title.length > 22 ? `${title.slice(0, 21)}…` : title;
}

export function DayStrip({ week, selectedDate, todayStr, onSelectDate }) {
  if (!week?.length) return null;
  return (
    <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar -mx-1 px-1">
      {week.map((d) => {
        const Icon = KIND_ICON[d.kind] || Dumbbell;
        const active = d.date === selectedDate;
        const shortName = getLang() === 'tr' ? d.shortName : fmtDate(`${d.date}T12:00:00Z`, { weekday: 'short', timeZone: 'UTC' });
        const label = dayLabel(d.date, todayStr, `${shortName} ${Number(d.date.slice(8))}`);
        return (
          <button
            key={d.date}
            type="button"
            onClick={() => onSelectDate(d.date)}
            aria-pressed={active}
            className={`shrink-0 w-[92px] rounded-xl px-2 py-1.5 text-left border transition-all duration-200 active:scale-95 ${
              active
                ? 'bg-accent text-on-accent border-accent'
                : 'bg-surface/90 text-ink-2 border-line'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold">{label}</span>
              {d.changed && (
                <Sparkles className={`w-3 h-3 ${active ? 'text-on-accent' : 'text-accent-ink'}`} aria-label={t('plan.changed')} />
              )}
            </div>
            <div className={`mt-0.5 flex items-start gap-1 text-[10px] leading-tight ${active ? 'text-on-accent' : 'text-muted'}`}>
              <Icon className="w-3 h-3 shrink-0 mt-px" />
              <span className="line-clamp-2">{shortTitle(d)}</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function Sheet({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-t-3xl bg-surface border-t border-line-strong p-4 pb-8 space-y-3"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={title}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-ink">{title}</h3>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="p-1 text-muted">
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ContextChip({ context, todayStr, onPlanAction }) {
  const [open, setOpen] = useState(false);
  const loc = context?.location || 'gym';
  const Icon = LOCATION_ICON[loc] || MapPin;
  const eqText =
    loc === 'gym'
      ? ''
      : (context?.equipment || [])
          .filter((e) => e !== 'bodyweight')
          .map((e) => EQUIPMENT_OPTIONS.find((o) => o.id === e)?.labelKey)
          .filter(Boolean)
          .map((k) => t(k))
          .filter(Boolean)
          .join(', ') || t('equipment.bodyweightOnly');
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-full bg-surface/90 border border-line px-3 py-1 text-xs text-ink-2"
      >
        <Icon className="w-3.5 h-3.5 text-accent-ink" />
        <span className="font-semibold">{locationLabel(loc)}</span>
        {eqText && <span className="text-muted truncate max-w-[160px]">· {eqText}</span>}
        {context?.end_date && <span className="text-faint">· {t('plan.until', { d: context.end_date.slice(5).replace('-', '/') })}</span>}
      </button>
      {open && (
        <ContextSheet context={context} todayStr={todayStr} onClose={() => setOpen(false)} onPlanAction={onPlanAction} />
      )}
    </>
  );
}

function ContextSheet({ context, todayStr, onClose, onPlanAction }) {
  const [location, setLocation] = useState(context?.location || 'gym');
  const [equipment, setEquipment] = useState(() =>
    context?.location && context.location !== 'gym' ? context.equipment || [] : ['dumbbell']
  );
  const [endDate, setEndDate] = useState(context?.location !== 'gym' ? context?.end_date || '' : '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const toggle = (id) => setEquipment((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const save = async () => {
    setBusy(true);
    setMsg('');
    const res = await onPlanAction('/api/plan/context', {
      start_date: todayStr,
      end_date: location === 'gym' ? null : endDate || null,
      location,
      equipment: location === 'gym' ? [] : equipment,
    });
    setBusy(false);
    if (res.ok) {
      const n = res.rebuiltDays?.length || 0;
      setMsg(n ? t('plan.rebuiltDays', { n }) : t('plan.savedDot'));
      setTimeout(onClose, 900);
    } else {
      setMsg(res.error);
      if (res.offline) setTimeout(onClose, 1200);
    }
  };

  return (
    <Sheet title={t('plan.whereAreYou')} onClose={onClose}>
      <div className="grid grid-cols-3 gap-2">
        {['gym', 'home', 'travel'].map((l) => {
          const I = LOCATION_ICON[l];
          return (
            <button
              key={l}
              type="button"
              onClick={() => setLocation(l)}
              aria-pressed={location === l}
              className={`rounded-xl border py-2.5 text-xs font-semibold flex flex-col items-center gap-1 ${
                location === l ? 'bg-accent text-on-accent border-accent' : 'bg-bg text-ink-2 border-line'
              }`}
            >
              <I className="w-4 h-4" />
              {locationLabel(l)}
            </button>
          );
        })}
      </div>
      {location !== 'gym' && (
        <>
          <div className="text-[11px] text-muted">{t('plan.whatEquipment')}</div>
          <div className="flex flex-wrap gap-2">
            {EQUIPMENT_OPTIONS.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => toggle(o.id)}
                aria-pressed={equipment.includes(o.id)}
                className={`rounded-full border px-3 py-1.5 text-xs ${
                  equipment.includes(o.id)
                    ? 'bg-accent/20 text-accent-ink border-accent/50'
                    : 'bg-bg text-muted border-line'
                }`}
              >
                {t(o.labelKey)}
              </button>
            ))}
          </div>
          <label className="flex items-center justify-between gap-3 text-xs text-ink-2">
            {t('plan.untilWhen')}
            <input
              type="date"
              min={todayStr}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="rounded-lg bg-bg border border-line px-2 py-1 text-xs text-ink"
            />
          </label>
          {!endDate && <div className="text-[11px] text-faint">{t('plan.defaultTwoWeeks')}</div>}
        </>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={save}
        className="w-full rounded-xl bg-accent text-on-accent font-bold py-2.5 text-sm disabled:opacity-60"
      >
        {busy ? t('plan.saving') : t('common.save')}
      </button>
      {msg && <div className="text-xs text-accent-ink text-center">{msg}</div>}
      <div className="text-[11px] text-faint text-center">
        {t('plan.contextHint')}
      </div>
    </Sheet>
  );
}

export function PlanChangeBanner({ change, onPlanAction }) {
  const [busy, setBusy] = useState(false);
  if (!change) return null;
  const act = async (kind) => {
    setBusy(true);
    await onPlanAction(`/api/plan/changes/${change.id}/${kind}`);
    setBusy(false);
  };
  return (
    <div className="rounded-2xl border border-accent/30 bg-accent/10 p-3 text-xs text-accent-ink">
      <div className="flex items-start gap-2">
        <Sparkles className="w-4 h-4 text-accent-ink shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="font-semibold">{t('plan.coachUpdated')}</div>
          <div className="text-accent-ink/90 mt-0.5">{change.summary}</div>
          {change.reason && <div className="text-accent-ink/70 mt-0.5">{t('plan.reason', { reason: change.reason })}</div>}
        </div>
      </div>
      <div className="flex justify-end gap-2 mt-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => act('undo')}
          className="inline-flex items-center gap-1 rounded-lg border border-accent/40 px-2.5 py-1 font-semibold"
        >
          <Undo2 className="w-3.5 h-3.5" /> {t('plan.undo')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => act('seen')}
          className="rounded-lg bg-accent text-on-accent px-3 py-1 font-bold"
        >
          {t('common.ok')}
        </button>
      </div>
    </div>
  );
}

export function DayPlanPicker({ date, currentTemplateId, onPlanAction, onClose }) {
  const [templates, setTemplates] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    fetch('/api/plan/templates')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setTemplates(d.templates || []))
      .catch(() => setErr(t('plan.templatesFailed')));
  }, []);
  const pick = async (templateId) => {
    const res = await onPlanAction('/api/plan/day', { date, template_id: templateId });
    if (!res.ok && !res.offline) setErr(res.error);
    else onClose();
  };
  return (
    <Sheet title={t('plan.changeDay')} onClose={onClose}>
      {err && <div className="text-xs text-danger-ink">{err}</div>}
      {!templates && !err && <div className="text-xs text-muted">{t('plan.loading')}</div>}
      <div className="space-y-2">
        {(templates || []).map((raw) => localizeTemplate(raw, getLang())).map((tpl) => {
          const Icon = KIND_ICON[tpl.kind] || Dumbbell;
          return (
            <button
              key={tpl.id}
              type="button"
              onClick={() => pick(tpl.id)}
              className={`w-full flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left ${
                tpl.id === currentTemplateId ? 'border-accent/60 bg-accent/10' : 'border-line bg-bg'
              }`}
            >
              <Icon className="w-4 h-4 text-accent-ink shrink-0" />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-ink">{tpl.title}</div>
                <div className="text-[11px] text-muted truncate">{tpl.subtitle}</div>
              </div>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => pick(null)}
          className="w-full rounded-xl border border-line px-3 py-2 text-xs text-ink-2"
        >
          {t('plan.backToWeekly')}
        </button>
      </div>
      <div className="text-[11px] text-faint text-center">
        {t('plan.customHint')}
      </div>
    </Sheet>
  );
}
