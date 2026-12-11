import { memo, useMemo, useRef } from 'react';
import { Layer, useCamEffect, useCamSelect, useScene, useVisible } from '../Layer.tsx';
import { Rng, clamp, progress } from '../rng.ts';
import { skyAt } from '../sky.ts';

/** The single sky gradient; colours follow the camera via CSS variables. */
export function SkyGradient() {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef('');
  useCamEffect(
    ref,
    (el, v) => {
      const q = Math.round(v * 40) / 40; // ~1/40 unit steps: invisible, and skips redundant style writes
      const key = String(q);
      if (key === last.current) return;
      last.current = key;
      const s = skyAt(q);
      el.style.setProperty('--sky-top', s.top);
      el.style.setProperty('--sky-mid', s.mid);
      el.style.setProperty('--sky-bot', s.bot);
    },
    [],
  );
  return <div ref={ref} className="as-sky" />;
}

const StarTile = memo(function StarTile({ w, h, seed, density, warm }: { w: number; h: number; seed: number; density: number; warm: boolean }) {
  const rng = new Rng(seed);
  const n = Math.round(((w * h) / 2600) * density);
  const cols = warm ? ['#ffffff', '#fff1d6', '#d6e4ff', '#ffd9ec'] : ['#ffffff', '#e4ecff', '#cfe0ff'];
  const stars = [];
  for (let i = 0; i < n; i++) {
    const r = rng.next() < 0.08 ? rng.range(1.2, 1.8) : rng.range(0.45, 1.05);
    stars.push(<circle key={i} cx={rng.range(0, w).toFixed(1)} cy={rng.range(0, h).toFixed(1)} r={r.toFixed(2)} fill={rng.pick(cols)} opacity={rng.range(0.45, 1).toFixed(2)} />);
  }
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: 'block' }} aria-hidden>
      {stars}
    </svg>
  );
});

/**
 * An endlessly wrapping star field. It drifts with a tiny parallax factor and fades in
 * between `a0` and `a1` (camera altitude).
 */
function StarField({ p, seed, density, a0, a1, max = 1, warm = false, z }: { p: number; seed: number; density: number; a0: number; a1: number; max?: number; warm?: boolean; z: number }) {
  const { geo } = useScene();
  const ref = useRef<HTMLDivElement>(null);
  const tile = geo.h;
  const k = geo.U * p;
  const on = useCamSelect((q) => q > a0 - 1);
  useCamEffect(
    ref,
    (el, v) => {
      const off = (((v * k) % tile) + tile) % tile;
      el.style.transform = `translate3d(0,${(off - tile).toFixed(1)}px,0)`;
      el.style.opacity = (progress(v, a0, a1) * max).toFixed(3);
    },
    [k, tile, a0, a1, max, on],
  );
  if (!on) return null;
  return (
    <div ref={ref} className="as-layer as-stars" style={{ zIndex: z, height: tile * 2, bottom: 'auto' }}>
      <StarTile w={geo.w} h={tile} seed={seed} density={density} warm={warm} />
      <StarTile w={geo.w} h={tile} seed={seed} density={density} warm={warm} />
    </div>
  );
}

/** A few bright stars that twinkle, fixed in screen space (infinitely far). */
function Twinkles() {
  const { geo } = useScene();
  const ref = useRef<HTMLDivElement>(null);
  const on = useCamSelect((q) => q > 15);
  useCamEffect(
    ref,
    (el, v) => {
      el.style.opacity = progress(v, 17, 23).toFixed(3);
    },
    [on],
  );
  const pts = useMemo(() => {
    const rng = new Rng(55);
    const n = geo.narrow ? 12 : 18;
    return Array.from({ length: n }, (_, i) => ({
      x: rng.range(0.03, 0.97) * geo.w,
      // keep clear of the sprite column
      y: rng.range(0.03, 0.9) * geo.h,
      s: rng.range(7, 13),
      d: rng.range(2.4, 5.5),
      dl: -rng.range(0, 5),
      i,
    }));
  }, [geo]);
  if (!on) return null;
  return (
    <div ref={ref} className="as-layer as-fixed" style={{ zIndex: 6 }}>
      {/* three groups twinkling out of phase (one animation each, not one per star) */}
      {TWINKLE_GROUPS.map((g, gi) => (
        <div key={gi} className="as-amb as-twinkle-g" style={{ position: 'absolute', inset: 0, animationDuration: `${g.dur}s`, animationDelay: `${g.delay}s` }}>
          {pts
            .filter((t) => t.i % TWINKLE_GROUPS.length === gi)
            .map((t) => (
              <svg key={t.i} width={t.s} height={t.s} viewBox="0 0 10 10" style={{ position: 'absolute', left: t.x, top: t.y }} aria-hidden>
                <path d="M5 0 L5.9 4.1 L10 5 L5.9 5.9 L5 10 L4.1 5.9 L0 5 L4.1 4.1 Z" fill="#fff7e0" />
              </svg>
            ))}
        </div>
      ))}
    </div>
  );
}

const TWINKLE_GROUPS = [
  { dur: 12, delay: 0 },
  { dur: 15.6, delay: -4.2 },
  { dur: 19.2, delay: -9.5 },
];

/** A faint diagonal band of the galaxy for deep space (static pre-blurred gradient). */
function MilkyBand() {
  const { geo } = useScene();
  const ref = useRef<HTMLDivElement>(null);
  const on = useCamSelect((q) => q > 26);
  useCamEffect(
    ref,
    (el, v) => {
      el.style.opacity = (progress(v, 28, 44) * 0.75).toFixed(3);
    },
    [on],
  );
  if (!on) return null;
  const d = Math.hypot(geo.w, geo.h);
  return (
    <div ref={ref} className="as-layer as-fixed" style={{ zIndex: 4 }}>
      <div
        style={{
          position: 'absolute',
          left: geo.w / 2 - d / 2,
          top: geo.h * 0.42 - d * 0.18,
          width: d,
          height: d * 0.36,
          transform: 'rotate(-28deg)',
          background:
            'radial-gradient(50% 50% at 50% 50%, rgba(196,170,255,0.32), rgba(120,110,220,0.14) 45%, rgba(80,60,160,0) 75%)',
        }}
      />
    </div>
  );
}

/** Sun: high in the morning sky, sinks and warms through the upper atmosphere. */
function Sun() {
  const { geo } = useScene();
  const warmRef = useRef<HTMLDivElement>(null);
  const p = 0.088;
  const r = clamp(geo.span * 0.075, 26, 52);
  // place it so it sits ~14% down at street level
  const y0 = geo.baseY - geo.h * 0.14 - r; // layer px of disc bottom
  const vis = useVisible(p, y0 - r * 3, y0 + r * 5);
  useCamEffect(
    warmRef,
    (el, v) => {
      el.style.opacity = progress(v, 12, 18).toFixed(3);
    },
    [vis],
  );
  if (!vis) return null;
  const x = geo.w * (geo.narrow ? 0.8 : 0.74);
  const glow = r * 7;
  return (
    <Layer p={p} z={5}>
      <div style={{ position: 'absolute', left: x - glow / 2, top: geo.baseY - y0 - r - glow / 2, width: glow, height: glow, background: 'radial-gradient(closest-side, rgba(255,246,214,0.55), rgba(255,236,190,0.18) 45%, rgba(255,230,180,0) 100%)' }} />
      <div style={{ position: 'absolute', left: x - r, top: geo.baseY - y0 - 2 * r, width: 2 * r, height: 2 * r, borderRadius: '50%', background: '#fff6dc' }} />
      <div ref={warmRef} style={{ position: 'absolute', left: x - glow / 2, top: geo.baseY - y0 - r - glow / 2, width: glow, height: glow, opacity: 0 }}>
        <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(closest-side, rgba(255,160,90,0.7), rgba(255,120,90,0.25) 40%, rgba(255,110,90,0) 100%)' }} />
        <div style={{ position: 'absolute', left: glow / 2 - r * 1.15, top: glow / 2 - r * 1.15, width: r * 2.3, height: r * 2.3, borderRadius: '50%', background: 'radial-gradient(circle at 50% 45%, #ffd27a, #ff8a5b)' }} />
      </div>
    </Layer>
  );
}

export function SkyBackdrop() {
  return (
    <>
      <SkyGradient />
      <MilkyBand />
      <Sun />
      <StarField p={0.03} seed={101} density={1} a0={14.5} a1={21} z={7} warm />
      <StarField p={0.06} seed={202} density={1.3} a0={24} a1={40} max={0.9} z={8} />
      <Twinkles />
    </>
  );
}
