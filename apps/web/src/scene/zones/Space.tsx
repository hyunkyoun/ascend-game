import { memo, useMemo, useRef, type CSSProperties, type ReactElement } from 'react';
import { box, visible, type SceneGeo } from '../geometry.ts';
import { Layer, useCamEffect, useCamSelect, useScene, useVisibleIds, type VisItem } from '../Layer.tsx';
import { Rng, clamp, progress } from '../rng.ts';
import { Satellite, Station } from './props.tsx';

function cross(from: number, to: number, dur: number, delay: number): CSSProperties {
  return { ['--from' as string]: `${from}px`, ['--to' as string]: `${to}px`, animationDuration: `${dur}s`, animationDelay: `${delay}s` } as CSSProperties;
}

/* ------------------------------------------------------------------ Earth */

const EarthCap = memo(function EarthCap({ w, R, capH, halo }: { w: number; R: number; capH: number; halo: number }) {
  const { uid } = useScene();
  const rng = new Rng(8086);
  const cx = w / 2;
  const cy = R + halo;
  const lands: ReactElement[] = [];
  for (let k = 0; k < 6; k++) {
    const bx = rng.range(-0.1, 1.1) * w;
    const by = halo + rng.range(0.04, 0.6) * capH;
    const fill = rng.pick(['#5f9168', '#6f9a6a', '#a79c6e', '#7aa275']);
    for (let i = 0; i < 6; i++) {
      lands.push(
        <ellipse key={`${k}-${i}`} cx={bx + rng.range(-60, 60)} cy={by + rng.range(-16, 22)} rx={rng.range(26, 70)} ry={rng.range(8, 22)} fill={fill} />,
      );
    }
  }
  const clouds: ReactElement[] = [];
  for (let i = 0; i < 16; i++) {
    clouds.push(
      <ellipse key={i} cx={rng.range(-0.1, 1.1) * w} cy={halo + rng.range(0.01, 0.7) * capH} rx={rng.range(30, 110)} ry={rng.range(3, 8)} fill="#ffffff" opacity={rng.range(0.35, 0.7)} />,
    );
  }
  return (
    <svg width={w} height={capH + halo} viewBox={`0 0 ${w} ${capH + halo}`} style={{ display: 'block' }} aria-hidden>
      <defs>
        <radialGradient id={`${uid}-earth-halo`} cx={cx} cy={cy} r={R + halo} gradientUnits="userSpaceOnUse">
          <stop offset={(R - 2) / (R + halo)} stopColor="#7fd0ff" stopOpacity="0.9" />
          <stop offset={(R + halo * 0.25) / (R + halo)} stopColor="#5aa8ff" stopOpacity="0.35" />
          <stop offset="1" stopColor="#4a6bff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-earth-sea`} cx={cx - R * 0.3} cy={halo} r={R * 0.9} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#5a97d6" />
          <stop offset="0.5" stopColor="#2f62a8" />
          <stop offset="1" stopColor="#1b3a78" />
        </radialGradient>
        <linearGradient id={`${uid}-earth-night`} x1="0" y1="0" x2="1" y2="0.25">
          <stop offset="0.35" stopColor="#0a0c30" stopOpacity="0" />
          <stop offset="1" stopColor="#0a0c30" stopOpacity="0.62" />
        </linearGradient>
        <clipPath id={`${uid}-earth-clip`}>
          <circle cx={cx} cy={cy} r={R} />
        </clipPath>
      </defs>
      <circle cx={cx} cy={cy} r={R + halo} fill={`url(#${uid}-earth-halo)`} />
      <circle cx={cx} cy={cy} r={R} fill={`url(#${uid}-earth-sea)`} />
      <g clipPath={`url(#${uid}-earth-clip)`}>
        {lands}
        {clouds}
        <rect x={0} y={0} width={w} height={capH + halo} fill={`url(#${uid}-earth-night)`} />
      </g>
      <circle cx={cx} cy={cy} r={R - 1} fill="none" stroke="#bfe9ff" strokeWidth={2} opacity={0.85} />
    </svg>
  );
});

function Earth() {
  const { geo } = useScene();
  const ref = useRef<HTMLDivElement>(null);
  const p = 0.1;
  const R = Math.max(geo.w * 1.1, 560);
  const halo = 46;
  const capH = geo.h * 0.95;
  const top = geo.baseY - geo.h * 0.8 + 21 * geo.U * p; // layer px of Earth's top
  const vis = useCamSelect((q) => q > 17.5 && visible(geo, q, p, top - capH, top + halo));
  useCamEffect(
    ref,
    (el, v) => {
      el.style.opacity = progress(v, 18.5, 21.2).toFixed(3);
    },
    [vis],
  );
  if (!vis) return null;
  return (
    <Layer p={p} z={12}>
      <div ref={ref} style={box(geo, 0, top - capH, geo.w, capH + halo)}>
        <EarthCap w={geo.w} R={R} capH={capH} halo={halo} />
      </div>
    </Layer>
  );
}

/* ------------------------------------------------------------- Orbit life */

const SATS = [
  { id: 's0', p: 0.7, alt: 22.3, dir: 1, dur: 38, tone: 0, x: 0.25 },
  { id: 's1', p: 0.55, alt: 24.4, dir: -1, dur: 52, tone: 1, x: 0.7 },
  { id: 's2', p: 0.85, alt: 26.8, dir: 1, dur: 44, tone: 0, x: 0.2 },
  { id: 's3', p: 0.6, alt: 29.2, dir: -1, dur: 60, tone: 1, x: 0.8 },
] as const;

function OrbitLife() {
  const { geo } = useScene();
  const { w, U, span, h } = geo;
  const stP = 0.5;
  const stY = 25.4 * U * stP;
  const items = useMemo<VisItem[]>(
    () => [
      ...SATS.map((s) => ({ id: s.id, p: s.p, bottom: s.alt * U * s.p - 40, top: s.alt * U * s.p + 60, margin: h * 0.2 })),
      { id: 'station', p: stP, bottom: stY - 40, top: stY + 120, margin: h * 0.2 },
    ],
    [U, h, stY],
  );
  const vis = useVisibleIds(items);
  const out: ReactElement[] = [];
  SATS.forEach((s, i) => {
    if (!vis.has(s.id)) return;
    const y = s.alt * U * s.p;
    const sw = clamp(span * (0.16 + s.p * 0.06), 54, 110);
    const x = w * s.x;
    const from = s.dir === 1 ? -x - sw - 30 : w - x + 30;
    const to = s.dir === 1 ? w - x + 30 : -x - sw - 30;
    out.push(
      <Layer key={s.id} p={s.p}>
        <div className="as-amb as-cross" style={box(geo, x, y, sw, sw * 0.4, cross(from, to, s.dur, -s.dur * 0.35))}>
          <div style={{ transform: `rotate(${s.dir * -8}deg)` }}>
            <Satellite w={sw} tone={s.tone} />
          </div>
          <div className="as-amb as-beacon as-beacon-sm" style={{ position: 'absolute', left: sw / 2 - 4, top: -6, width: 8, height: 8, animationDelay: `${-i * 0.7}s` }} />
        </div>
      </Layer>,
    );
  });
  if (vis.has('station')) {
    const sw = clamp(span * 0.42, 140, 240);
    const x = w * 0.62 - sw / 2;
    out.push(
      <Layer key="station" p={stP}>
        <div className="as-amb as-cross" style={box(geo, x, stY, sw, sw * 0.5, cross(-x - sw - 40, w - x + 40, 140, -55))}>
          <Station w={sw} />
        </div>
      </Layer>,
    );
  }
  return <>{out}</>;
}

/* ---------------------------------------------------------------- Planets */

function RingedPlanet({ r }: { r: number }) {
  const { uid } = useScene();
  const s = r * 4.2;
  const bands = ['#f0d2ae', '#d9a283', '#f5e2c8', '#c0846f', '#e6b893', '#f2d7b6', '#c99076'];
  return (
    <svg width={s} height={s * 0.62} viewBox="-105 -65 210 130" aria-hidden>
      <defs>
        <clipPath id={`${uid}-rp-clip`}>
          <circle r={50} />
        </clipPath>
        <clipPath id={`${uid}-rp-front`}>
          <rect x={-110} y={0} width={220} height={70} />
        </clipPath>
        <radialGradient id={`${uid}-rp-shade`} cx="-0.35" cy="-0.4" r="1.25">
          <stop offset="0.45" stopColor="#120c33" stopOpacity="0" />
          <stop offset="1" stopColor="#120c33" stopOpacity="0.78" />
        </radialGradient>
      </defs>
      <g transform="rotate(-14)">
        <ellipse rx={96} ry={22} fill="none" stroke="#c8a98f" strokeWidth={9} opacity={0.75} />
        <ellipse rx={78} ry={17} fill="none" stroke="#e8d3bb" strokeWidth={5} opacity={0.8} />
        <g clipPath={`url(#${uid}-rp-clip)`}>
          {bands.map((c, i) => (
            <rect key={i} x={-60} y={-50 + i * 14.3} width={120} height={14.6} fill={c} />
          ))}
          <ellipse cx={18} cy={12} rx={9} ry={5} fill="#b26f5c" opacity={0.8} />
          <circle r={50} fill={`url(#${uid}-rp-shade)`} />
        </g>
        <g clipPath={`url(#${uid}-rp-front)`}>
          <ellipse rx={96} ry={22} fill="none" stroke="#c8a98f" strokeWidth={9} opacity={0.9} />
          <ellipse rx={78} ry={17} fill="none" stroke="#e8d3bb" strokeWidth={5} />
        </g>
      </g>
    </svg>
  );
}

function RustPlanet({ r }: { r: number }) {
  const { uid } = useScene();
  return (
    <svg width={r * 2} height={r * 2} viewBox="-50 -50 100 100" aria-hidden>
      <defs>
        <clipPath id={`${uid}-rust-clip`}>
          <circle r={49} />
        </clipPath>
        <radialGradient id={`${uid}-rust-shade`} cx="-0.3" cy="-0.35" r="1.2">
          <stop offset="0.45" stopColor="#140a2e" stopOpacity="0" />
          <stop offset="1" stopColor="#140a2e" stopOpacity="0.8" />
        </radialGradient>
      </defs>
      <circle r={49} fill="#cd6a4c" />
      <g clipPath={`url(#${uid}-rust-clip)`}>
        <ellipse cx={-14} cy={6} rx={22} ry={9} fill="#ad513c" />
        <ellipse cx={18} cy={-16} rx={14} ry={6} fill="#ad513c" />
        <ellipse cx={10} cy={24} rx={18} ry={5} fill="#e08a64" />
        <circle cx={-22} cy={-20} r={5} fill="#b85a43" />
        <circle cx={26} cy={8} r={3.5} fill="#b85a43" />
        <ellipse cx={0} cy={-47} rx={22} ry={7} fill="#f6ece4" />
        <circle r={49} fill={`url(#${uid}-rust-shade)`} />
      </g>
    </svg>
  );
}

function IcePlanet({ r }: { r: number }) {
  const { uid } = useScene();
  return (
    <svg width={r * 3} height={r * 3} viewBox="-75 -75 150 150" aria-hidden>
      <defs>
        <radialGradient id={`${uid}-ice-fill`} cx="-0.3" cy="-0.35" r="1.2">
          <stop offset="0" stopColor="#c9f0f2" />
          <stop offset="0.55" stopColor="#7cc3d8" />
          <stop offset="1" stopColor="#24356e" />
        </radialGradient>
      </defs>
      <g transform="rotate(68)">
        <ellipse rx={70} ry={10} fill="none" stroke="#b9e3ee" strokeWidth={2} opacity={0.55} />
      </g>
      <circle r={48} fill={`url(#${uid}-ice-fill)`} />
      <rect x={-46} y={-8} width={92} height={5} fill="#ffffff" opacity={0.18} />
      <rect x={-42} y={14} width={84} height={3} fill="#ffffff" opacity={0.14} />
      <g transform="rotate(68)">
        <path d="M-70 0 A70 10 0 0 0 70 0" fill="none" stroke="#d6f2f7" strokeWidth={2} opacity={0.8} />
      </g>
    </svg>
  );
}

function Rock({ s, seed }: { s: number; seed: number }) {
  const rng = new Rng(seed);
  const pts = Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2;
    const rr = 40 + rng.range(-10, 8);
    return `${(50 + Math.cos(a) * rr).toFixed(1)},${(50 + Math.sin(a) * rr).toFixed(1)}`;
  }).join(' ');
  return (
    <svg width={s} height={s} viewBox="0 0 100 100" aria-hidden>
      <polygon points={pts} fill="#776e98" />
      <polygon points={pts} fill="#5b5380" transform="translate(8 8) scale(0.84)" />
      <circle cx={40} cy={42} r={8} fill="#8c84ad" />
      <circle cx={62} cy={60} r={5} fill="#544c78" />
    </svg>
  );
}

/**
 * Planet placement. The rust planet is close (p = 0.8) so that at whole altitudes it
 * sits either above (≈25% down at 30) or below (≈59% down at 31) the card/input band,
 * never behind it.
 */
const GIANT = { p: 0.35, alt: 29.3 };
const RUST = { p: 0.8, alt: 31.44 };
const ICE = { p: 0.3, alt: 35.2 };
const ROCKS = { p: 0.9, a0: 29.5, a1: 34.5 };

function PlanetsZone() {
  const { geo } = useScene();
  const { w, U, span } = geo;
  const gr = clamp(span * 0.17, 60, 140);
  const gY = GIANT.alt * U * GIANT.p;
  const rr = clamp(span * 0.085, 32, 66);
  const rY = RUST.alt * U * RUST.p; // layer px of the disc centre
  const ir = clamp(span * 0.065, 24, 50);
  const iY = ICE.alt * U * ICE.p;
  const items = useMemo<VisItem[]>(
    () => [
      { id: 'giant', p: GIANT.p, bottom: gY, top: gY + gr * 2.6 },
      { id: 'rust', p: RUST.p, bottom: rY - rr * 2.2, top: rY + rr * 2.2 },
      { id: 'ice', p: ICE.p, bottom: iY - ir, top: iY + ir * 3 },
      { id: 'rocks', p: ROCKS.p, bottom: ROCKS.a0 * U * ROCKS.p, top: ROCKS.a1 * U * ROCKS.p },
    ],
    [gY, gr, rY, rr, iY, ir, U],
  );
  const vis = useVisibleIds(items);
  const rocks = useMemo(() => {
    const rng = new Rng(4040);
    return Array.from({ length: 7 }, (_, i) => {
      const alt = 29.6 + i * 0.7 + rng.range(-0.2, 0.2);
      const s = clamp(span * rng.range(0.035, 0.08), 12, 44);
      const left = i % 2 === 0;
      const x = left ? rng.range(0.02, 0.26) * w : rng.range(0.7, 0.94) * w;
      return (
        <div key={i} className="as-amb as-bob" style={box(geo, x, alt * U * ROCKS.p, s, s, { ['--amp' as string]: `${rng.range(-10, 10).toFixed(0)}px`, animationDuration: `${rng.range(8, 13).toFixed(1)}s` } as CSSProperties)}>
          <div className="as-amb as-spin" style={{ width: s, height: s, animationDuration: `${rng.range(30, 60).toFixed(0)}s`, animationDirection: i % 2 ? 'reverse' : 'normal' }}>
            <Rock s={s} seed={i * 97 + 3} />
          </div>
        </div>
      );
    });
  }, [geo, span, w, U]);

  const out: ReactElement[] = [];
  if (vis.has('giant')) {
    out.push(
      <Layer key="giant" p={GIANT.p}>
        <div style={box(geo, w * (geo.narrow ? 0.26 : 0.24) - gr * 2.1, gY, gr * 4.2, gr * 4.2 * 0.62)}>
          <RingedPlanet r={gr} />
        </div>
      </Layer>,
    );
  }
  if (vis.has('rust')) {
    const x = w * (geo.narrow ? 0.8 : 0.76);
    out.push(
      <Layer key="rust" p={RUST.p}>
        <div style={box(geo, x - rr, rY - rr, rr * 2, rr * 2)}>
          <RustPlanet r={rr} />
          <div className="as-amb as-orbit" style={{ position: 'absolute', left: rr - 1, top: rr - 1, width: 2, height: 2, animationDuration: '26s' }}>
            <div style={{ position: 'absolute', left: rr * 1.6, top: -rr * 0.16, width: rr * 0.32, height: rr * 0.32, borderRadius: '50%', background: 'radial-gradient(circle at 35% 35%, #e6e1ee, #8f87a8)' }} />
          </div>
        </div>
      </Layer>,
    );
  }
  if (vis.has('ice')) {
    out.push(
      <Layer key="ice" p={ICE.p}>
        <div style={box(geo, w * 0.3 - ir * 1.5, iY, ir * 3, ir * 3)}>
          <IcePlanet r={ir} />
        </div>
      </Layer>,
    );
  }
  if (vis.has('rocks')) {
    out.push(
      <Layer key="rocks" p={ROCKS.p}>
        {rocks}
      </Layer>,
    );
  }
  return <>{out}</>;
}

/* ------------------------------------------------------------- Deep space */

const NEBULA_HUES: [string, string, string][] = [
  ['rgba(64,208,201,0.42)', 'rgba(70,110,230,0.30)', 'rgba(150,90,220,0.22)'],
  ['rgba(214,92,168,0.40)', 'rgba(124,76,200,0.30)', 'rgba(255,150,120,0.20)'],
  ['rgba(140,110,255,0.40)', 'rgba(64,170,230,0.26)', 'rgba(220,120,220,0.20)'],
  ['rgba(255,170,96,0.34)', 'rgba(214,92,140,0.28)', 'rgba(120,80,200,0.22)'],
  ['rgba(90,230,180,0.32)', 'rgba(40,140,200,0.28)', 'rgba(170,240,255,0.16)'],
];

interface DeepFeature {
  id: string;
  kind: 'nebula' | 'galaxy' | 'cluster' | 'pulsar' | 'comet' | 'ringworld';
  p: number;
  alt: number;
  x: number; // 0..1 of width
  size: number; // px
  hue: number;
  seed: number;
}

/** Deterministic features for each 6-unit block of deep space, forever. */
function makeBlockFeatures(k: number, geo: SceneGeo): DeepFeature[] {
  const rng = new Rng(9000 + k * 131);
  const a0 = 36 + k * 6;
  const { span, h } = geo;
  const out: DeepFeature[] = [];
  const side = () => (rng.chance(0.5) ? rng.range(0.05, 0.3) : rng.range(0.7, 0.95));
  out.push({ id: `neb${k}`, kind: 'nebula', p: 0.15, alt: a0 + rng.range(0.5, 5.5), x: rng.range(0.15, 0.85), size: Math.max(span, h) * rng.range(0.7, 1.05), hue: k % NEBULA_HUES.length, seed: rng.int(1, 1e9) });
  out.push({
    id: `gx${k}`,
    kind: rng.chance(0.6) ? 'galaxy' : 'cluster',
    p: 0.25,
    alt: a0 + rng.range(0.5, 5.5),
    x: side(),
    size: span * rng.range(0.22, 0.34),
    hue: rng.int(0, 3),
    seed: rng.int(1, 1e9),
  });
  if (k === 0 || k % 3 === 2) out.push({ id: `cm${k}`, kind: 'comet', p: 0.5, alt: a0 + 2.5 + rng.range(0, 2), x: side(), size: span * 0.5, hue: 0, seed: rng.int(1, 1e9) });
  if (k % 3 === 1) out.push({ id: `ps${k}`, kind: 'pulsar', p: 0.35, alt: a0 + rng.range(1, 5), x: side(), size: span * 0.38, hue: 0, seed: rng.int(1, 1e9) });
  if (k % 4 === 3) out.push({ id: `rw${k}`, kind: 'ringworld', p: 0.3, alt: a0 + rng.range(1, 5), x: side(), size: clamp(span * 0.34, 110, 230), hue: rng.int(0, 2), seed: rng.int(1, 1e9) });
  return out;
}

const blockCache = new WeakMap<SceneGeo, Map<number, DeepFeature[]>>();

/** Memoised per geometry: each block is generated once. */
function blockFeatures(k: number, geo: SceneGeo): DeepFeature[] {
  let m = blockCache.get(geo);
  if (!m) {
    m = new Map();
    blockCache.set(geo, m);
  }
  let f = m.get(k);
  if (!f) {
    f = makeBlockFeatures(k, geo);
    m.set(k, f);
  }
  return f;
}

function featureBounds(f: DeepFeature, geo: SceneGeo): [number, number] {
  const y = f.alt * geo.U * f.p;
  const hh = f.kind === 'nebula' ? f.size * 0.7 : f.size;
  return [y - hh / 2, y + hh / 2];
}

const Nebula = memo(function Nebula({ size, hue, seed }: { size: number; hue: number; seed: number }) {
  const rng = new Rng(seed);
  const cols = NEBULA_HUES[hue]!;
  return (
    <div style={{ position: 'relative', width: size, height: size * 0.7 }}>
      {cols.map((c, i) => {
        const ww = size * rng.range(0.45, 0.8);
        const hh = ww * rng.range(0.45, 0.75);
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              left: rng.range(0, size - ww),
              top: rng.range(0, size * 0.7 - hh),
              width: ww,
              height: hh,
              transform: `rotate(${rng.range(-35, 35).toFixed(0)}deg)`,
              background: `radial-gradient(closest-side, ${c}, rgba(0,0,0,0))`,
            }}
          />
        );
      })}
    </div>
  );
});

function Galaxy({ size, hue }: { size: number; hue: number }) {
  const { uid } = useScene();
  const core = ['#fff1d0', '#e6dcff', '#d2f4ff', '#ffe0ef'][hue]!;
  const arm = ['#b9a4ff', '#8fb8ff', '#ffb0d8', '#9ff0e0'][hue]!;
  return (
    <div style={{ width: size, height: size, transform: 'rotate(-24deg) scaleY(0.46)' }}>
      <div className="as-amb as-spin" style={{ width: size, height: size, animationDuration: '120s' }}>
        <svg width={size} height={size} viewBox="-50 -50 100 100" aria-hidden>
          <defs>
            <radialGradient id={`${uid}-gx-${hue}`}>
              <stop offset="0" stopColor={core} stopOpacity="0.95" />
              <stop offset="0.25" stopColor={arm} stopOpacity="0.35" />
              <stop offset="1" stopColor={arm} stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle r={48} fill={`url(#${uid}-gx-${hue})`} />
          <path d="M0 0 C 10 -18, 34 -16, 44 4" stroke={arm} strokeWidth={5} fill="none" opacity={0.45} strokeLinecap="round" />
          <path d="M0 0 C -10 18, -34 16, -44 -4" stroke={arm} strokeWidth={5} fill="none" opacity={0.45} strokeLinecap="round" />
          <path d="M0 0 C 14 -10, 26 -6, 30 6" stroke={core} strokeWidth={2} fill="none" opacity={0.5} strokeLinecap="round" />
          <path d="M0 0 C -14 10, -26 6, -30 -6" stroke={core} strokeWidth={2} fill="none" opacity={0.5} strokeLinecap="round" />
          <circle r={4} fill={core} />
        </svg>
      </div>
    </div>
  );
}

const Cluster = memo(function Cluster({ size, seed }: { size: number; seed: number }) {
  const { uid } = useScene();
  const rng = new Rng(seed);
  const dots = Array.from({ length: 46 }, (_, i) => {
    const a = rng.range(0, Math.PI * 2);
    const d = Math.pow(rng.next(), 1.8) * 46;
    return <circle key={i} cx={Math.cos(a) * d} cy={Math.sin(a) * d} r={rng.range(0.6, 1.8)} fill={rng.pick(['#ffffff', '#fff1d6', '#d6e4ff'])} />;
  });
  return (
    <svg width={size} height={size} viewBox="-50 -50 100 100" aria-hidden>
      <defs>
        <radialGradient id={`${uid}-cl-${seed}`}>
          <stop offset="0" stopColor="#fff2d8" stopOpacity="0.5" />
          <stop offset="1" stopColor="#fff2d8" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle r={40} fill={`url(#${uid}-cl-${seed})`} />
      {dots}
    </svg>
  );
});

function Pulsar({ size }: { size: number }) {
  return (
    <div style={{ position: 'relative', width: size, height: size }}>
      <div className="as-amb as-spin" style={{ position: 'absolute', inset: 0, animationDuration: '7s' }}>
        <div style={{ position: 'absolute', left: size / 2 - 3, top: 0, width: 6, height: size, background: 'linear-gradient(to bottom, rgba(150,220,255,0), rgba(170,230,255,0.75) 50%, rgba(150,220,255,0))', clipPath: 'polygon(0 0, 100% 0, 55% 50%, 100% 100%, 0 100%, 45% 50%)' }} />
      </div>
      <div style={{ position: 'absolute', left: size / 2 - size * 0.12, top: size / 2 - size * 0.12, width: size * 0.24, height: size * 0.24, background: 'radial-gradient(closest-side, rgba(220,245,255,1), rgba(140,210,255,0.5) 35%, rgba(140,210,255,0))' }} />
    </div>
  );
}

function Comet({ size }: { size: number }) {
  return (
    <div style={{ position: 'relative', width: size, height: size * 0.2, transform: 'rotate(-22deg)' }}>
      <div style={{ position: 'absolute', right: size * 0.05, top: size * 0.1 - 7, width: size * 0.95, height: 14, borderRadius: 8, background: 'linear-gradient(to left, rgba(200,245,255,0.85), rgba(140,200,255,0.25) 45%, rgba(140,200,255,0))', clipPath: 'polygon(0 45%, 100% 0, 100% 100%, 0 55%)' }} />
      <div style={{ position: 'absolute', right: size * 0.05, top: size * 0.1 - 2, width: size * 0.7, height: 4, background: 'linear-gradient(to left, rgba(255,250,235,0.9), rgba(255,250,235,0))' }} />
      <div style={{ position: 'absolute', right: 0, top: size * 0.1 - size * 0.06, width: size * 0.12, height: size * 0.12, background: 'radial-gradient(closest-side, #ffffff, rgba(190,240,255,0.6) 40%, rgba(190,240,255,0))' }} />
    </div>
  );
}

function RingWorld({ size, hue }: { size: number; hue: number }) {
  const { uid } = useScene();
  const fill = ['#7a6bd6', '#d07a9e', '#4fb3a9'][hue]!;
  return (
    <svg width={size} height={size * 0.6} viewBox="-60 -36 120 72" aria-hidden>
      <defs>
        <radialGradient id={`${uid}-rw-${hue}`} cx="-0.3" cy="-0.35" r="1.2">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.5" />
          <stop offset="0.4" stopColor={fill} />
          <stop offset="1" stopColor="#0c0a2a" />
        </radialGradient>
        <clipPath id={`${uid}-rwf-${hue}`}>
          <rect x={-60} y={0} width={120} height={40} />
        </clipPath>
      </defs>
      <ellipse rx={56} ry={9} fill="none" stroke="#ffd9a8" strokeWidth={1.5} opacity={0.6} />
      <circle r={24} fill={`url(#${uid}-rw-${hue})`} />
      <g clipPath={`url(#${uid}-rwf-${hue})`}>
        <ellipse rx={56} ry={9} fill="none" stroke="#ffd9a8" strokeWidth={1.5} opacity={0.9} />
        <ellipse rx={46} ry={7} fill="none" stroke="#ffe9c9" strokeWidth={0.8} opacity={0.7} />
      </g>
    </svg>
  );
}

function DeepSpaceZone() {
  const { geo } = useScene();
  // ids of features near the camera; changes only when one enters or leaves
  const key = useCamSelect((q) => {
    if (q < 22) return '';
    const kMin = Math.max(0, Math.floor((q - 36 - 24) / 6));
    const kMax = Math.max(0, Math.floor((q - 36 + 24) / 6));
    let k = '';
    for (let b = kMin; b <= kMax; b++) {
      for (const f of blockFeatures(b, geo)) {
        const [lo, hi] = featureBounds(f, geo);
        if (visible(geo, q, f.p, lo, hi)) k += `${b}:${f.id}|`;
      }
    }
    return k;
  });
  const { w, U } = geo;
  if (!key) return null;
  const byP = new Map<number, ReactElement[]>();
  for (const entry of key.slice(0, -1).split('|')) {
    const [bs, id] = entry.split(':') as [string, string];
    const f = blockFeatures(Number(bs), geo).find((x) => x.id === id);
    if (!f) continue;
    const y = f.alt * U * f.p;
    const hh = f.kind === 'nebula' ? f.size * 0.7 : f.size;
    const x = f.x * w - f.size / 2;
    let el: ReactElement;
    switch (f.kind) {
      case 'nebula':
        el = (
          <div key={f.id} style={box(geo, x, y - hh / 2, f.size, hh)}>
            <Nebula size={f.size} hue={f.hue} seed={f.seed} />
          </div>
        );
        break;
      case 'galaxy':
        el = (
          <div key={f.id} style={box(geo, x, y - hh / 2, f.size, f.size)}>
            <Galaxy size={f.size} hue={f.hue} />
          </div>
        );
        break;
      case 'cluster':
        el = (
          <div key={f.id} style={box(geo, x, y - hh / 2, f.size, f.size)}>
            <Cluster size={f.size} seed={f.seed} />
          </div>
        );
        break;
      case 'pulsar':
        el = (
          <div key={f.id} style={box(geo, x, y - hh / 2, f.size, f.size)}>
            <Pulsar size={f.size} />
          </div>
        );
        break;
      case 'ringworld':
        el = (
          <div key={f.id} style={box(geo, x, y - hh / 2, f.size, f.size * 0.6)}>
            <RingWorld size={f.size} hue={f.hue} />
          </div>
        );
        break;
      case 'comet': {
        const cx = f.x * w;
        el = (
          <div
            key={f.id}
            className="as-amb as-comet"
            style={box(geo, cx - f.size / 2, y, f.size, f.size * 0.2, { ['--dx' as string]: `${(f.x < 0.5 ? 1 : -1) * w * 0.25}px` } as CSSProperties)}
          >
            <div style={{ transform: f.x < 0.5 ? undefined : 'scaleX(-1)' }}>
              <Comet size={f.size} />
            </div>
          </div>
        );
        break;
      }
    }
    const list = byP.get(f.p) ?? [];
    list.push(el);
    byP.set(f.p, list);
  }
  return (
    <>
      {[...byP.entries()].map(([p, els]) => (
        <Layer key={`deep${p}`} p={p} z={Math.round(p * 100) - 2}>
          {els}
        </Layer>
      ))}
    </>
  );
}

export function SpaceZones() {
  return (
    <>
      <Earth />
      <OrbitLife />
      <PlanetsZone />
      <DeepSpaceZone />
    </>
  );
}
