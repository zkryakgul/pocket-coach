import React, { useState } from 'react';
import { Dumbbell, Lock } from 'lucide-react';

export default function PinLockScreen({ onUnlocked }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!pin.trim()) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Hatalı PIN');
        setSubmitting(false);
        return;
      }
      onUnlocked();
    } catch {
      setError('Bağlantı hatası.');
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-bg text-ink flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-3xl bg-surface border border-line p-6 shadow-2xl space-y-5 text-center"
      >
        <img
          src="/icon-192.png?v=2"
          alt=""
          className="w-16 h-16 rounded-2xl border border-accent/30 mx-auto object-cover"
        />

        <div>
          <h1 className="text-xl font-extrabold text-ink">{document.title}</h1>
          <p className="text-xs text-muted mt-1">
            Verilerine ve AI Koçuna erişmek için PIN / şifreni gir (bu cihazda 90 gün açık kalır).
          </p>
        </div>

        <div className="relative">
          <Lock className="w-4 h-4 text-faint absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="password"
            autoComplete="current-password"
            autoFocus
            placeholder="PIN / Şifre"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            className="w-full rounded-2xl bg-bg border border-line pl-10 pr-4 py-3.5 text-center text-lg font-extrabold tracking-wider text-ink focus:outline-none focus:border-accent"
          />
        </div>

        {error && <p className="text-xs font-semibold text-danger-ink">{error}</p>}

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-3.5 rounded-2xl bg-accent hover:bg-accent disabled:opacity-50 text-on-accent font-extrabold text-sm active:scale-98"
        >
          {submitting ? 'Kontrol ediliyor...' : 'Kilidi Aç'}
        </button>
      </form>
    </div>
  );
}
