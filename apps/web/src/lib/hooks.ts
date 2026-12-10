import { useEffect, useState } from 'react';
import { todayKey } from './clock.ts';

export interface ViewportBox {
  /** Visible height in CSS px (shrinks when the on-screen keyboard opens). */
  height: number;
  /** Distance from the layout viewport top to the visible area top. */
  offsetTop: number;
}

function readViewport(): ViewportBox {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (vv) return { height: Math.round(vv.height), offsetTop: Math.round(vv.offsetTop) };
  return { height: typeof window !== 'undefined' ? window.innerHeight : 800, offsetTop: 0 };
}

/**
 * Tracks window.visualViewport so overlays can sit inside the area the on-screen keyboard
 * leaves visible (iOS Safari doesn't resize the layout viewport for the keyboard).
 */
export function useVisualViewport(): ViewportBox {
  const [box, setBox] = useState(readViewport);
  useEffect(() => {
    const vv = window.visualViewport;
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const next = readViewport();
        setBox((b) => (b.height === next.height && b.offsetTop === next.offsetTop ? b : next));
      });
    };
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return box;
}

/**
 * Today's local date key, re-read whenever the player comes back to the tab (visibility,
 * focus, back/forward cache). It deliberately does not tick on a timer, so a results screen
 * being looked at across midnight isn't yanked away; the next visit picks up the new day.
 */
export function useLocalDay(): string {
  const [day, setDay] = useState(todayKey);
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      const t = todayKey();
      setDay((d) => (d === t ? d : t));
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
    };
  }, []);
  return day;
}
