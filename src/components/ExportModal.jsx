import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Database,
  Download,
  FileText,
  Share2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { t } from '../i18n/core.js';

export default function ExportModal({ isOpen, onClose, currentDate, onRestored }) {
  const dialogRef = useRef(null);
  const restoreInputRef = useRef(null);

  const [mode, setMode] = useState('gemini'); // 'gemini' | 'sqlite'
  const [range, setRange] = useState('day'); // 'day' | 'week'
  const [markdown, setMarkdown] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dbStats, setDbStats] = useState(null);
  const [restoreStatus, setRestoreStatus] = useState('');

  // Open/close native <dialog> using showModal() per modern-web-guidance
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  // Mandatory Safari / older browser light-dismiss fallback when closedBy is unsupported
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    let cleanupFallback = null;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const handleBackdropClick = (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) {
          dialog.close();
        }
      };
      dialog.addEventListener('click', handleBackdropClick);
      cleanupFallback = () => dialog.removeEventListener('click', handleBackdropClick);
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      if (cleanupFallback) cleanupFallback();
    };
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    if (mode === 'gemini') {
      setLoading(true);
      fetch(`/api/export/coach?date=${encodeURIComponent(currentDate)}&range=${range}`)
        .then((r) => r.json())
        .then((d) => setMarkdown(d.markdown || ''))
        .finally(() => setLoading(false));
    } else {
      fetch('/api/backup/stats')
        .then((r) => r.json())
        .then((s) => setDbStats(s));
    }
  }, [isOpen, mode, range, currentDate]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(markdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Fitness Coach Sync (${currentDate})`,
          text: markdown,
        });
      } catch {
        // user cancelled share sheet
      }
    } else {
      handleCopy();
    }
  };

  const handleDownloadMarkdown = () => {
    const blob = new Blob([markdown], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gemini-coach-sync-${currentDate}-${range}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setRestoreStatus(t('export.restoring'));
    const res = await fetch('/api/backup/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const data = await res.json();
    if (!res.ok) {
      setRestoreStatus(t('export.restoreError', { msg: data.error || t('export.restoreFailed') }));
      return;
    }
    setDbStats(data.stats);
    setRestoreStatus(t('export.restored'));
    onRestored();
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby="export-dialog-title"
      className="m-auto w-[calc(100%-1.5rem)] max-w-lg rounded-3xl bg-surface border border-line-strong text-ink p-0 shadow-2xl open:flex open:flex-col max-h-[88vh]"
    >
      {/* Header */}
      <div className="p-4 border-b border-line flex items-center justify-between">
        <h1 id="export-dialog-title" className="text-base font-extrabold text-ink">
          {t('export.title')}
        </h1>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label={t('common.close')}
          className="p-2 rounded-xl bg-surface-2 text-ink-2 hover:text-ink"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Two Main Export Options Selector */}
      <div className="p-3 bg-bg/60 border-b border-line grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setMode('gemini')}
          className={`py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
            mode === 'gemini'
              ? 'bg-accent text-on-accent shadow-md'
              : 'bg-surface text-ink-2 border border-line'
          }`}
        >
          <Sparkles className="w-4 h-4" />
          {t('export.tabText')}
        </button>
        <button
          type="button"
          onClick={() => setMode('sqlite')}
          className={`py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
            mode === 'sqlite'
              ? 'bg-info text-on-accent shadow-md'
              : 'bg-surface text-ink-2 border border-line'
          }`}
        >
          <Database className="w-4 h-4" />
          {t('export.tabDb')}
        </button>
      </div>

      {/* Body */}
      <div key={mode} className="p-4 overflow-y-auto space-y-4 animate-panel-enter">
        {mode === 'gemini' ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">{t('export.range')}</span>
              <div className="flex gap-1.5 bg-bg p-1 rounded-xl border border-line">
                <button
                  type="button"
                  onClick={() => setRange('day')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    range === 'day'
                      ? 'bg-surface-2 text-accent-ink'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {t('export.selectedDay', { d: currentDate.slice(5) })}
                </button>
                <button
                  type="button"
                  onClick={() => setRange('week')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    range === 'week'
                      ? 'bg-surface-2 text-accent-ink'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {t('export.last7')}
                </button>
              </div>
            </div>

            <pre className="rounded-2xl bg-bg border border-line p-3.5 text-[11px] leading-relaxed font-mono text-accent-ink overflow-x-auto max-h-64 whitespace-pre-wrap">
              {loading ? t('export.preparing') : markdown}
            </pre>

            <div className="grid grid-cols-1 gap-2.5">
              <button
                type="button"
                onClick={handleCopy}
                className="w-full py-3.5 rounded-2xl bg-accent hover:bg-accent text-on-accent font-extrabold text-sm flex items-center justify-center gap-2 active:scale-98"
              >
                {copied ? <Check className="w-5 h-5" /> : <Copy className="w-5 h-5" />}
                {copied ? t('export.copied') : t('export.copy')}
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleShare}
                  className="py-2.5 rounded-xl bg-surface-2 hover:bg-surface-3 text-xs font-bold text-ink-2 flex items-center justify-center gap-1.5"
                >
                  <Share2 className="w-4 h-4 text-accent-ink" />
                  {t('export.share')}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadMarkdown}
                  className="py-2.5 rounded-xl bg-surface-2 hover:bg-surface-3 text-xs font-bold text-ink-2 flex items-center justify-center gap-1.5"
                >
                  <FileText className="w-4 h-4 text-info-ink" />
                  {t('export.download')}
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="space-y-4">
            <div className="rounded-2xl bg-bg border border-line p-4 space-y-2">
              <div className="text-xs font-bold text-info-ink uppercase tracking-wider">
                {t('export.dbStatus')}
              </div>
              {dbStats ? (
                <div className="grid grid-cols-2 gap-2 text-xs text-ink-2 pt-1">
                  <div className="bg-surface rounded-xl p-2.5 border border-line">
                    {t('export.statSessions')} <strong className="text-ink">{dbStats.sessions}</strong>
                  </div>
                  <div className="bg-surface rounded-xl p-2.5 border border-line">
                    {t('export.statSets')} <strong className="text-ink">{dbStats.sets}</strong>
                  </div>
                  <div className="bg-surface rounded-xl p-2.5 border border-line">
                    {t('export.statMeals')} <strong className="text-ink">{dbStats.meals}</strong>
                  </div>
                  <div className="bg-surface rounded-xl p-2.5 border border-line">
                    {t('export.statSize')}{' '}
                    <strong className="text-ink">
                      {Math.max(1, Math.round((dbStats.fileSizeBytes || 0) / 1024))} KB
                    </strong>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-faint">{t('app.loading')}</div>
              )}
            </div>

            {/* Direct SQLite Download Link */}
            <a
              href="/api/backup/sqlite"
              download
              className="w-full py-3.5 rounded-2xl bg-info hover:bg-info text-on-accent font-extrabold text-sm flex items-center justify-center gap-2 active:scale-98"
            >
              <Download className="w-5 h-5" />
              {t('export.dbDownload')}
            </a>

            {/* Restore SQLite Backup */}
            <div className="pt-2 border-t border-line space-y-2">
              <input
                ref={restoreInputRef}
                type="file"
                accept=".sqlite,.db,.sqlite3,application/vnd.sqlite3,application/octet-stream"
                className="hidden"
                onChange={handleRestoreUpload}
              />
              <button
                type="button"
                onClick={() => restoreInputRef.current?.click()}
                className="w-full py-3 rounded-2xl bg-surface-2 hover:bg-surface-3 text-ink-2 font-bold text-xs flex items-center justify-center gap-2 border border-line-strong"
              >
                <Upload className="w-4 h-4 text-warn-ink" />
                {t('export.dbRestore')}
              </button>
              {restoreStatus && (
                <p className="text-xs text-center font-semibold text-accent-ink">
                  {restoreStatus}
                </p>
              )}
              <p className="text-[11px] text-muted leading-relaxed text-center">
                {t('export.dbNoteBefore')}
                <code>.sqlite</code>
                {t('export.dbNoteAfter')}
              </p>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
