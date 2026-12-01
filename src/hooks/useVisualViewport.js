import { useEffect, useState } from 'react';

function isStandalonePwa() {
  return (
    window.navigator.standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

// Full height the chat shell should cover while the keyboard is closed.
// iOS home-screen apps can report innerHeight (and the fixed-position box)
// shorter than the physical screen when the page itself does not scroll, which
// left an empty band under the bottom nav. In standalone mode the web view
// covers the whole screen, so trust the screen size instead.
function fullAppHeight() {
  const inner = window.innerHeight;
  if (!isStandalonePwa() || !window.screen) return inner;
  const portrait = window.innerWidth < window.innerHeight;
  const { width, height } = window.screen;
  const screenH = portrait ? Math.max(width, height) : Math.min(width, height);
  return Math.max(inner, screenH);
}

// iOS Safari never shrinks the layout viewport for the on-screen keyboard; only
// window.visualViewport does. The chat screen uses these CSS variables:
//   --app-h  height to fill while the keyboard is closed
//   --vv-h   visible height in px (keyboard open)
//   --vv-top how far iOS has panned the visual viewport down
// Returns true while the keyboard (or anything else) eats >120px of the screen.
export function useVisualViewport(enabled = true) {
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    if (!enabled) return undefined;
    const vv = window.visualViewport;
    const root = document.documentElement;

    const update = () => {
      const h = vv ? vv.height : window.innerHeight;
      const top = vv ? vv.offsetTop : 0;
      const kb = window.innerHeight - h > 120;
      root.style.setProperty('--app-h', `${Math.round(fullAppHeight())}px`);
      root.style.setProperty('--vv-h', `${Math.round(h)}px`);
      root.style.setProperty('--vv-top', `${Math.round(top)}px`);
      setKeyboardOpen(kb);
    };

    update();
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      root.style.removeProperty('--app-h');
      root.style.removeProperty('--vv-h');
      root.style.removeProperty('--vv-top');
    };
  }, [enabled]);

  return keyboardOpen;
}
