import React, { useEffect, useRef, useState } from 'react';
import { Timer, Plus, X, Volume2, VolumeX, Music } from 'lucide-react';
import { createCueTracker, getCueMode, nextCueMode, setCueMode, unlockAudio } from '../audio/voiceCues.js';

export default function RestTimerBar({ timerState, onAdjust, onResetDuration, onDismiss, hidden = false }) {
  const [remainingSec, setRemainingSec] = useState(0);
  const [cueMode, setCueModeState] = useState(getCueMode);
  const voiceOn = cueMode !== 'off';
  const fireCueRef = useRef(createCueTracker());

  useEffect(() => {
    if (!timerState?.endTimeMs) return;

    const tick = () => {
      const diff = Math.max(0, Math.ceil((timerState.endTimeMs - Date.now()) / 1000));
      setRemainingSec(diff);
      if (timerState.notified) return;
      // last 5 seconds spoken aloud, gong at zero (phone is usually out of sight)
      fireCueRef.current('rest', diff);
      if (diff === 0) timerState.notified = true;
    };

    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [timerState]);

  // Stay mounted while hidden (focus mode shows its own ring) so the spoken cues keep firing.
  if (!timerState || hidden) return null;

  const pct =
    timerState.totalSec > 0
      ? Math.min(100, Math.max(0, ((timerState.totalSec - remainingSec) / timerState.totalSec) * 100))
      : 100;

  const mins = Math.floor(remainingSec / 60);
  const secs = String(remainingSec % 60).padStart(2, '0');
  const isDone = remainingSec === 0;

  return (
    <div className="fixed left-0 right-0 z-30 px-3 pointer-events-none animate-timer-bar" style={{ bottom: 'calc(4rem + max(1rem, env(safe-area-inset-bottom)))' }}>
      <div className="max-w-xl mx-auto pointer-events-auto rounded-2xl border border-line-strong bg-surface/95 backdrop-blur-md shadow-xl shadow-black/30 overflow-hidden">
        <div className="h-1 w-full bg-surface-2">
          <div
            className={`h-full transition-all duration-300 ${
              isDone ? 'bg-warn' : 'bg-info'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>

        <div className="p-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isDone
                  ? 'bg-warn/20 text-warn-ink animate-pulse'
                  : 'bg-accent/20 text-accent-ink'
              }`}
            >
              {isDone ? <Volume2 className="w-5 h-5" /> : <Timer className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <div className="text-[11px] uppercase tracking-wider text-muted truncate">
                {isDone ? 'Dinlenme Bitti! Sıradaki Set' : timerState.label || 'Dinlenme Sayacı'}
              </div>
              <div className="font-display text-[26px] font-bold tabular-nums text-ink leading-none">
                {mins}:{secs}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                unlockAudio();
                setCueModeState(setCueMode(nextCueMode(cueMode)));
              }}
              aria-label={`Uyarı sesi: ${cueMode === 'voice' ? 'sesli' : cueMode === 'music' ? 'müzik modu' : 'sessiz'}`}
              className={`p-2 rounded-xl active:scale-95 ${
                voiceOn
                  ? 'bg-accent/20 text-accent-ink'
                  : 'bg-surface-2 text-faint'
              }`}
            >
              {cueMode === 'voice' ? <Volume2 className="w-4 h-4" /> : cueMode === 'music' ? <Music className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => onResetDuration(60)}
              className="px-2.5 py-2 rounded-xl bg-surface-2 hover:bg-surface-3 text-xs font-semibold text-ink-2 active:scale-95"
            >
              60s
            </button>
            <button
              type="button"
              onClick={() => onResetDuration(90)}
              className="px-2.5 py-2 rounded-xl bg-surface-2 hover:bg-surface-3 text-xs font-semibold text-ink-2 active:scale-95"
            >
              90s
            </button>
            <button
              type="button"
              onClick={() => onAdjust(15)}
              className="px-2.5 py-2 rounded-xl bg-accent/20 hover:bg-accent/30 text-xs font-semibold text-accent-ink flex items-center gap-0.5 active:scale-95"
            >
              <Plus className="w-3.5 h-3.5" />
              15s
            </button>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Sayacı kapat"
              className="p-2 rounded-xl bg-surface-2 hover:bg-surface-3 text-muted hover:text-ink active:scale-95"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
