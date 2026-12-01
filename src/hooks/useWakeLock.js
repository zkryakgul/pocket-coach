import { useCallback, useEffect, useRef, useState } from 'react';

// Fallback for when the Screen Wake Lock API is missing or refuses (iOS often does
// after the app comes back from another app): a tiny looping, muted, silent
// (no audio track) inline video. A playing video keeps the screen on, and with no
// audio track it never takes over the user's music.
let fallbackVideo = null;

function getFallbackVideo() {
  if (fallbackVideo || typeof document === 'undefined') return fallbackVideo;
  const v = document.createElement('video');
  v.src = '/keep-awake.mp4';
  v.muted = true;
  v.loop = true;
  v.playsInline = true;
  v.setAttribute('muted', '');
  v.setAttribute('playsinline', '');
  v.setAttribute('aria-hidden', 'true');
  v.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0.01;pointer-events:none;z-index:-1';
  document.body.appendChild(v);
  fallbackVideo = v;
  return v;
}

function startFallback() {
  const v = getFallbackVideo();
  if (!v || !v.paused) return;
  v.play().catch(() => {});
}

function stopFallback() {
  if (fallbackVideo && !fallbackVideo.paused) fallbackVideo.pause();
}

export function useWakeLock(shouldKeepAwake = true) {
  const apiSupported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const supported = typeof document !== 'undefined';
  const [enabled, setEnabled] = useState(() => {
    try {
      const saved = localStorage.getItem('zek_wakelock');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [active, setActive] = useState(false);
  const sentinelRef = useRef(null);

  const releaseLock = useCallback(async () => {
    stopFallback();
    if (sentinelRef.current) {
      try {
        await sentinelRef.current.release();
      } catch {
        // ignore
      }
      sentinelRef.current = null;
    }
    setActive(false);
  }, []);

  const requestLock = useCallback(async () => {
    if (!enabled || !shouldKeepAwake) {
      await releaseLock();
      return;
    }
    if (document.visibilityState !== 'visible') return;
    if (sentinelRef.current && !sentinelRef.current.released) {
      setActive(true);
      return;
    }
    if (!apiSupported) {
      startFallback();
      setActive(true);
      return;
    }
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      sentinelRef.current = sentinel;
      stopFallback();
      setActive(true);
      sentinel.addEventListener('release', () => {
        if (sentinelRef.current === sentinel) sentinelRef.current = null;
        setActive(false);
      });
    } catch {
      // Refused (no gesture, low power mode, iOS quirk): keep the screen on with the video
      startFallback();
      setActive(true);
    }
  }, [apiSupported, enabled, shouldKeepAwake, releaseLock]);

  // iOS drops the lock whenever the app leaves the screen (Music app, Control Center,
  // home screen) and often refuses to re-grant it from visibilitychange alone
  // (NotAllowedError without a user gesture). So also retry on every tap, on
  // focus/pageshow, and on a slow heartbeat while the page is visible. A tap is also
  // what lets the fallback video start playing again after it was paused.
  useEffect(() => {
    requestLock();
    const retry = () => {
      if (document.visibilityState !== 'visible') return;
      if (sentinelRef.current && !sentinelRef.current.released) return;
      requestLock();
    };
    document.addEventListener('visibilitychange', retry);
    window.addEventListener('focus', retry);
    window.addEventListener('pageshow', retry);
    document.addEventListener('pointerdown', retry, { capture: true, passive: true });
    document.addEventListener('touchend', retry, { capture: true, passive: true });
    const heartbeat = setInterval(retry, 15000);
    return () => {
      document.removeEventListener('visibilitychange', retry);
      window.removeEventListener('focus', retry);
      window.removeEventListener('pageshow', retry);
      document.removeEventListener('pointerdown', retry, { capture: true });
      document.removeEventListener('touchend', retry, { capture: true });
      clearInterval(heartbeat);
      releaseLock();
    };
  }, [requestLock, releaseLock]);

  const toggle = () => {
    setEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('zek_wakelock', String(next));
      } catch {
        // private mode
      }
      return next;
    });
  };

  return { supported, enabled, active, toggle };
}
