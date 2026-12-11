import { useEffect, useRef, useState } from 'react';
import { tween } from '../anim.ts';
import type { RunEvent } from '@ascend/engine';
import { useCamEffect, useScene } from '../Layer.tsx';
import { progress } from '../rng.ts';

type Expr = 'idle' | 'happy' | 'oops' | 'rest';

interface Props {
  altitude: number;
  status: 'ready' | 'running' | 'ended';
  lastEvent: RunEvent | null;
  eventSeq: number;
}

const INK = '#3a1e3a';
const CAP = '#4b2a4f';

function Face({ expr }: { expr: Expr }) {
  switch (expr) {
    case 'happy':
      return (
        <g>
          <path d="M35.5 57 Q40 50.5 44.5 57" stroke={INK} strokeWidth={2.6} fill="none" strokeLinecap="round" />
          <path d="M55.5 57 Q60 50.5 64.5 57" stroke={INK} strokeWidth={2.6} fill="none" strokeLinecap="round" />
          <path d="M43.5 62 Q50 72 56.5 62 Z" fill={INK} />
          <path d="M46.5 66.3 Q50 69 53.5 66.3 Q50 64.6 46.5 66.3 Z" fill="#ff7d6b" />
        </g>
      );
    case 'oops':
      return (
        <g>
          <path d="M36.5 52 L43.5 56 L36.5 60" stroke={INK} strokeWidth={2.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M63.5 52 L56.5 56 L63.5 60" stroke={INK} strokeWidth={2.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M44.5 66 Q47.2 63.4 50 66 Q52.8 68.6 55.5 66" stroke={INK} strokeWidth={2.2} fill="none" strokeLinecap="round" />
        </g>
      );
    case 'rest':
      return (
        <g>
          <path d="M35.5 55.5 Q40 60 44.5 55.5" stroke={INK} strokeWidth={2.6} fill="none" strokeLinecap="round" />
          <path d="M55.5 55.5 Q60 60 64.5 55.5" stroke={INK} strokeWidth={2.6} fill="none" strokeLinecap="round" />
          <path d="M45 64 Q50 68.5 55 64" stroke={INK} strokeWidth={2.2} fill="none" strokeLinecap="round" />
        </g>
      );
    default:
      return (
        <g>
          <ellipse cx={40} cy={56} rx={3.7} ry={4.8} fill={INK} />
          <ellipse cx={60} cy={56} rx={3.7} ry={4.8} fill={INK} />
          <circle cx={41.3} cy={54.2} r={1.4} fill="#fff" />
          <circle cx={61.3} cy={54.2} r={1.4} fill="#fff" />
          <path d="M45 64 Q50 68.5 55 64" stroke={INK} strokeWidth={2.2} fill="none" strokeLinecap="round" />
        </g>
      );
  }
}

function Arm({ side }: { side: 'l' | 'r' }) {
  return (
    <svg width="100%" height="100%" viewBox="0 0 24 12" style={{ display: 'block', transform: side === 'r' ? 'scaleX(-1)' : undefined }} aria-hidden>
      <rect x={1} y={1} width={22} height={10} rx={5} fill="#ffb24f" stroke="#e0773a" strokeWidth={1.4} />
      <circle cx={6} cy={6} r={3.2} fill="#ffd28a" />
    </svg>
  );
}

/**
 * The Lantern sprite: a soft paper-lantern creature with stubby arms and a tuft.
 * Screen-fixed in the lower-middle third; the world moves past it.
 */
export function LanternSprite({ altitude, status, lastEvent, eventSeq }: Props) {
  const { geo, reduced, uid } = useScene();
  const { S, cx, baseY } = geo;
  const W = S;
  const H = S * 1.2;
  const left = cx - W / 2;
  const top = baseY - H * 0.9; // feet (svg y 108/120) on the origin line

  const [expr, setExpr] = useState<Expr>(status === 'ended' ? 'rest' : 'idle');
  const glowRef = useRef<HTMLDivElement>(null);
  const flareRef = useRef<HTMLDivElement>(null);
  const flickRef = useRef<HTMLDivElement>(null);
  const reactRef = useRef<HTMLDivElement>(null);
  const armL = useRef<HTMLDivElement>(null);
  const armR = useRef<HTMLDivElement>(null);
  const coreRef = useRef<SVGEllipseElement>(null);
  const sparks = useRef<(HTMLDivElement | null)[]>([]);
  const embers = useRef<(HTMLDivElement | null)[]>([]);
  const exprTimer = useRef<number | undefined>(undefined);

  // glow strengthens with altitude (camera-driven, no re-render)
  useCamEffect(
    glowRef,
    (el, v) => {
      const t = progress(v, 0, 34);
      el.style.opacity = (0.32 + 0.68 * t).toFixed(3);
      el.style.transform = `scale(${(0.78 + 0.5 * t).toFixed(3)})`;
    },
    [],
  );
  useCamEffect(
    coreRef,
    (el, v) => {
      el.style.opacity = (0.35 + 0.6 * progress(v, 0, 30)).toFixed(3);
    },
    [],
  );

  // Warm up the reaction path (keyframe building, WAAPI, JIT) once the
  // scene is idle, with no-op animations, so the first real reaction isn't a long task.
  useEffect(() => {
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      const noop = { duration: 0.001 };
      if (flareRef.current) tween(flareRef.current, { opacity: [0, 0], scale: [1, 1] }, noop);
      if (flickRef.current) tween(flickRef.current, { opacity: [1, 1] }, noop);
      if (reactRef.current) tween(reactRef.current, { x: [0, 0], y: [0, 0], scaleX: [1, 1], scaleY: [1, 1], rotate: [0, 0] }, noop);
      if (armL.current) tween(armL.current, { rotate: [-30, -30] }, noop);
      if (armR.current) tween(armR.current, { rotate: [30, 30] }, noop);
      for (const el of [...embers.current, ...sparks.current]) {
        tween(el, { opacity: [0, 0], x: [0, 0], y: [0, 0], scale: [1, 1], rotate: [0, 0] }, noop);
      }
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    const t = w.requestIdleCallback ? w.requestIdleCallback(run, { timeout: 800 }) : window.setTimeout(run, 200);
    return () => {
      cancelled = true;
      if (!w.requestIdleCallback) window.clearTimeout(t);
    };
  }, []);

  useEffect(() => {
    if (status === 'ended') setExpr('rest');
    else if (status === 'ready') setExpr('idle');
  }, [status]);

  // react to run events
  const seen = useRef(eventSeq);
  useEffect(() => {
    if (eventSeq === seen.current) return;
    seen.current = eventSeq;
    const ev = lastEvent;
    if (!ev) return;
    const body = reactRef.current;
    const flick = flickRef.current;
    const flare = flareRef.current;
    if (!body || !flick || !flare) return;
    window.clearTimeout(exprTimer.current);
    const setFor = (e: Expr, ms: number, after: Expr = 'idle') => {
      setExpr(e);
      exprTimer.current = window.setTimeout(() => setExpr(after), ms);
    };

    if (ev.kind === 'accepted') {
      const combo = ev.comboStreak >= 2;
      const k = combo ? Math.min(1 + (ev.comboStreak - 2) * 0.12, 1.5) : 1;
      setFor('happy', combo ? 900 : 650);
      if (reduced) {
        tween(flare, { opacity: [0, combo ? 0.9 : 0.6, 0] }, { duration: 0.7, ease: 'easeOut' });
        return;
      }
      tween(flare, { opacity: [0, 1, 0], scale: [0.8, combo ? 1.9 * k : 1.35, combo ? 2.2 : 1.5] }, { duration: combo ? 0.9 : 0.6, ease: 'easeOut' });
      tween(
        body,
        combo
          ? { y: [0, -S * 0.5 * k, -S * 0.08, 0], scaleY: [1, 1.14, 0.94, 1], scaleX: [1, 0.9, 1.05, 1], rotate: [0, -10, 8, 0] }
          : { y: [0, -S * 0.24, 0], scaleY: [1, 1.08, 0.96, 1], scaleX: [1, 0.94, 1.03, 1] },
        { duration: combo ? 0.85 : 0.55, ease: 'easeOut' },
      );
      const up = combo ? 70 : 55;
      if (armL.current) tween(armL.current, { rotate: [-30, up, up, -30] }, { duration: combo ? 0.9 : 0.6, times: [0, 0.25, 0.7, 1] });
      if (armR.current) tween(armR.current, { rotate: [30, -up, -up, 30] }, { duration: combo ? 0.9 : 0.6, times: [0, 0.25, 0.7, 1] });
      embers.current.forEach((el, i) => {
        if (!el) return;
        const dx = (i - 2) * S * 0.09;
        tween(el, { opacity: [0, 1, 0], y: [0, S * (0.55 + (i % 3) * 0.18)], x: [0, dx] }, { duration: 0.9 + (i % 2) * 0.2, delay: i * 0.04, ease: 'easeOut' });
      });
      if (combo) {
        sparks.current.forEach((el, i) => {
          if (!el) return;
          const a = (i / sparks.current.length) * Math.PI * 2 - Math.PI / 2;
          const r = S * 0.95 * k;
          tween(
            el,
            { opacity: [0, 1, 0], x: [0, Math.cos(a) * r], y: [0, Math.sin(a) * r], scale: [0.4, 1.2, 0.6], rotate: [0, 90] },
            { duration: 0.75, delay: 0.05, ease: 'easeOut' },
          );
        });
      }
    } else if (ev.kind === 'rejected') {
      setFor('oops', 700, status === 'ended' ? 'rest' : 'idle');
      if (reduced) {
        tween(flick, { opacity: [1, 0.45, 1] }, { duration: 0.6 });
        return;
      }
      tween(body, { rotate: [0, -14, 11, -7, 4, 0], x: [0, -S * 0.05, S * 0.05, -S * 0.03, 0] }, { duration: 0.6, ease: 'easeInOut' });
      tween(flick, { opacity: [1, 0.2, 0.95, 0.3, 0.85, 1] }, { duration: 0.65, ease: 'linear' });
      if (armL.current) tween(armL.current, { rotate: [-30, -60, -30] }, { duration: 0.5 });
      if (armR.current) tween(armR.current, { rotate: [30, 60, 30] }, { duration: 0.5 });
    } else if (ev.kind === 'ended') {
      setExpr('rest');
      if (reduced) return;
      tween(body, { y: [-S * 0.12, 0], scaleY: [1.04, 0.97, 1] }, { duration: 1.1, ease: 'easeOut' });
      tween(flick, { opacity: [1, 0.8, 1] }, { duration: 1.2 });
    }
  }, [eventSeq, lastEvent, reduced, S, status]);

  useEffect(() => () => window.clearTimeout(exprTimer.current), []);

  const floating = altitude > 0;
  const bobClass = status === 'ended' ? (floating ? 'is-ended' : 'is-ground') : floating ? 'is-floating' : 'is-ground';
  const glow = S * 3.6;

  return (
    <div className="as-sprite" style={{ left, top, width: W, height: H }}>
      <div ref={flickRef} className="as-sprite-light" style={{ left: W / 2 - glow / 2, top: H * 0.47 - glow / 2, width: glow, height: glow }}>
        <div ref={glowRef} className="as-sprite-glow" />
        <div ref={flareRef} className="as-sprite-flare" />
      </div>
      <div className={`as-sprite-bob ${bobClass}`}>
        <div ref={reactRef} className="as-sprite-react">
          <div ref={armL} className="as-sprite-arm as-sprite-arm-l" style={{ left: W * -0.06, top: H * 0.5, width: W * 0.2, height: W * 0.1 }}>
            <Arm side="l" />
          </div>
          <div ref={armR} className="as-sprite-arm as-sprite-arm-r" style={{ left: W * 0.86, top: H * 0.5, width: W * 0.2, height: W * 0.1 }}>
            <Arm side="r" />
          </div>
          <svg width={W} height={H} viewBox="0 0 100 120" style={{ position: 'absolute', inset: 0 }} aria-hidden>
            <defs>
              <radialGradient id={`${uid}-lantern-body`} cx="50" cy="54" r="46" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#fff4cc" />
                <stop offset="0.45" stopColor="#ffd27a" />
                <stop offset="0.82" stopColor="#ff9d4c" />
                <stop offset="1" stopColor="#ee713a" />
              </radialGradient>
            </defs>
            {/* tuft */}
            <path d="M50 18 C43 13 41 6 45.5 0.8 C46.6 7 49 10.5 50 18 Z" fill="#ff7a4d" />
            <path d="M50 18 C53 11 57.5 7.5 63 7.8 C59 10.5 55 13.5 50 18 Z" fill="#ffb347" />
            <path d="M50 18 C48.4 12 49.6 6.5 53 3.5 C52.6 8.5 52 12.5 50 18 Z" fill="#ffcf6b" />
            {/* top cap */}
            <rect x={34} y={15} width={32} height={8} rx={3.5} fill={CAP} />
            <rect x={38} y={16.4} width={24} height={1.6} rx={0.8} fill="#6d4270" />
            {/* body */}
            <path d="M50 21 C81 21 92 39 92 57 C92 76 80 93 50 93 C20 93 8 76 8 57 C8 39 19 21 50 21 Z" fill={`url(#${uid}-lantern-body)`} />
            <ellipse ref={coreRef} cx={50} cy={58} rx={27} ry={23} fill="#fffbe6" opacity={0.4} />
            {/* paper ribs */}
            <path d="M13 37 Q50 45 87 37" stroke="#e5803f" strokeWidth={1.5} fill="none" opacity={0.5} />
            <path d="M11 79 Q50 87 89 79" stroke="#e5803f" strokeWidth={1.5} fill="none" opacity={0.5} />
            <path d="M31 23.5 C22 39 22 76 31 90.5" stroke="#e5803f" strokeWidth={1.2} fill="none" opacity={0.32} />
            <path d="M69 23.5 C78 39 78 76 69 90.5" stroke="#e5803f" strokeWidth={1.2} fill="none" opacity={0.32} />
            <path d="M20 44 C18 52 18 62 21 70" stroke="#fff6dc" strokeWidth={2.4} fill="none" opacity={0.55} strokeLinecap="round" />
            {/* cheeks + face */}
            <ellipse cx={31.5} cy={64} rx={5.2} ry={3.2} fill="#ff6f6f" opacity={0.42} />
            <ellipse cx={68.5} cy={64} rx={5.2} ry={3.2} fill="#ff6f6f" opacity={0.42} />
            <Face expr={expr} />
            {/* bottom cap, tassel, feet */}
            <rect x={36} y={91} width={28} height={7} rx={3.2} fill={CAP} />
            <rect x={48.8} y={98} width={2.4} height={3} fill="#e8483f" />
            <path d="M46.5 101 L53.5 101 L54.5 108 L45.5 108 Z" fill="#e8483f" />
            <ellipse cx={39} cy={103.5} rx={5.4} ry={4.6} fill={CAP} />
            <ellipse cx={61} cy={103.5} rx={5.4} ry={4.6} fill={CAP} />
          </svg>
        </div>
      </div>
      {Array.from({ length: 5 }, (_, i) => (
        <div
          key={`e${i}`}
          ref={(el) => {
            embers.current[i] = el;
          }}
          className="as-sprite-ember"
          style={{ left: W / 2 - 3 + (i - 2) * W * 0.06, top: H * 0.8, width: i % 2 ? 5 : 7, height: i % 2 ? 5 : 7 }}
        />
      ))}
      {Array.from({ length: 7 }, (_, i) => (
        <div
          key={`s${i}`}
          ref={(el) => {
            sparks.current[i] = el;
          }}
          className="as-sprite-spark"
          style={{ left: W / 2 - 7, top: H * 0.47 - 7, width: 14, height: 14 }}
        >
          <svg width={14} height={14} viewBox="0 0 10 10" aria-hidden>
            <path d="M5 0 L6 4 L10 5 L6 6 L5 10 L4 6 L0 5 L4 4 Z" fill={i % 2 ? '#ffe9a6' : '#ffb35c'} />
          </svg>
        </div>
      ))}
    </div>
  );
}
