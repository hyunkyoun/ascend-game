import { useCallback, useEffect, useRef, useState } from 'react';
import { todayKey } from './clock.ts';

export interface ViewportBox {
  /** Visible height in CSS px (shrinks when the on-screen keyboard opens). */
  height: number;
  /** Distance from the layout viewport top to the visible area top. */
  offsetTop: number;
  /** True when the visible area is much shorter than the window (on-screen keyboard open). */
  keyboard: boolean;
}

/** A visual viewport this much shorter than the window means the on-screen keyboard is up. */
const KEYBOARD_THRESHOLD_PX = 120;

function readViewport(): ViewportBox {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (vv) {
    const height = Math.round(vv.height);
    return { height, offsetTop: Math.round(vv.offsetTop), keyboard: window.innerHeight - height > KEYBOARD_THRESHOLD_PX };
  }
  return { height: typeof window !== 'undefined' ? window.innerHeight : 800, offsetTop: 0, keyboard: false };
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
        setBox((b) => (b.height === next.height && b.offsetTop === next.offsetTop && b.keyboard === next.keyboard ? b : next));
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

/** The day a puzzle screen should show: it follows `today` only while the screen isn't busy. */
export function nextActiveDay(activeDay: string, today: string, busy: boolean): string {
  return busy ? activeDay : today;
}

/**
 * The local day for a puzzle route, held back while the screen reports busy (a run in
 * progress, or the results of a run just finished) so midnight never yanks the game away.
 */
export function useDayHold(): { activeDay: string; setBusy: (busy: boolean) => void } {
  const today = useLocalDay();
  const [activeDay, setActiveDay] = useState(today);
  const [busy, setBusyState] = useState(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(() => {
    setActiveDay((d) => nextActiveDay(d, today, busyRef.current));
  }, [today, busy]);
  const setBusy = useCallback((b: boolean) => setBusyState(b), []);
  return { activeDay, setBusy };
}
