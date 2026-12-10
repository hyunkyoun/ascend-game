import { useLayoutEffect, useRef } from 'react';
import { zoneForAltitude } from '@ascend/engine';
import { formatScore, formatTimeLeft, URGENT_MS } from './format.ts';

interface TimerProps {
  running: boolean;
  timeLeftMs: () => number;
  onUrgent?: () => void;
}

/**
 * Paints the clock every animation frame straight into the DOM (no React re-render per frame).
 * Screen readers are told about it via the polite live region in GameScreen, not per tick.
 */
export function Timer({ running, timeLeftMs, onUrgent }: TimerProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const urgentCb = useRef(onUrgent);
  urgentCb.current = onUrgent;

  // Layout effect: the first paint already shows the right number.
  useLayoutEffect(() => {
    let raf = 0;
    let lastText = '';
    let wasUrgent = boxRef.current?.classList.contains('is-urgent') ?? false;
    const paint = () => {
      const ms = timeLeftMs();
      const text = formatTimeLeft(ms);
      if (text !== lastText && textRef.current) {
        textRef.current.textContent = text;
        lastText = text;
      }
      const urgent = running && ms < URGENT_MS;
      if (urgent !== wasUrgent) {
        boxRef.current?.classList.toggle('is-urgent', urgent);
        if (urgent) urgentCb.current?.();
        wasUrgent = urgent;
      }
      if (running) raf = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(raf);
  }, [running, timeLeftMs]);

  return (
    <div ref={boxRef} className="hud-timer" role="timer" aria-label="Time left in seconds">
      {/* Text is written by the rAF loop above; React never renders children here. */}
      <span ref={textRef} className="hud-timer__value" data-testid="timer" />
    </div>
  );
}

export function ScoreStat({ score }: { score: number }) {
  return (
    <div className="hud-stat hud-stat--score">
      <span className="hud-stat__value" data-testid="score">
        {formatScore(score)}
      </span>
      <span className="hud-stat__label">score</span>
    </div>
  );
}

export function AltitudeStat({ altitude }: { altitude: number }) {
  return (
    <div className="hud-stat hud-stat--alt">
      <span className="hud-stat__value" data-testid="altitude">
        {altitude}
      </span>
      <span className="hud-stat__label">{zoneForAltitude(altitude).name.toLowerCase()}</span>
    </div>
  );
}
