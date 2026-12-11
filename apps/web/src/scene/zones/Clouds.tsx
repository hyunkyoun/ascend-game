import { memo, useMemo, useRef, type CSSProperties, type ReactElement } from 'react';
import { box, type SceneGeo } from '../geometry.ts';
import { Layer, useCamEffect, useScene, useVisible, useVisibleIds, type VisItem } from '../Layer.tsx';
import { Rng, clamp, progress } from '../rng.ts';
import { Balloon, Bird, Cloud, Plane, WeatherBalloon } from './props.tsx';

interface CloudSpec {
  id: string;
  p: number;
  x: number;
  y: number; // layer px of bottom edge
  w: number;
  seed: number;
  tint: 0 | 1 | 2;
  drift: number;
  dur: number;
}

const TINTS: { main: string; shade: string; lift: string }[] = [
  { main: '#ffffff', shade: '#c9d5ee', lift: '#ffffff' },
  { main: '#fbf3f1', shade: '#d9c3d8', lift: '#ffffff' },
  { main: '#ffe1cc', shade: '#d897a6', lift: '#fff3e6' },
];

function genClouds(geo: SceneGeo): CloudSpec[] {
  const { w, U, span, narrow } = geo;
  const rng = new Rng(2718);
  const out: CloudSpec[] = [];
  const add = (p: number, n: number, a0: number, a1: number, wMin: number, wMax: number, sides: boolean) => {
    for (let i = 0; i < n; i++) {
      const alt = a0 + ((i + rng.range(0.1, 0.9)) / n) * (a1 - a0);
      const cw = span * rng.range(wMin, wMax) * (narrow ? 1 : 0.9);
      let x: number;
      if (sides) {
        x = i % 2 === 0 ? rng.range(-cw * 0.55, w * 0.18 - cw * 0.4) : rng.range(w * 0.72 - cw * 0.3, w - cw * 0.35);
      } else {
        x = rng.range(-cw * 0.3, w - cw * 0.7);
      }
      out.push({
        id: `c${p}-${i}`,
        p,
        x,
        y: alt * U * p,
        w: cw,
        seed: rng.int(1, 1e9),
        tint: alt > 13.2 ? 2 : alt > 11.5 ? 1 : 0,
        // drift/dur are no longer used per cloud (groups drift instead), but stay drawn so the
        // seeded layout is unchanged
        drift: rng.range(14, 34) * (rng.chance(0.5) ? 1 : -1),
        dur: rng.range(18, 34),
      });
    }
  };
  const wide = narrow ? 1 : clamp(w / 760, 1, 2.2);
  add(0.45, Math.round(9 * wide), 5, 15.5, 0.22, 0.38, false);
  add(0.8, Math.round(7 * wide), 7.2, 14.2, 0.34, 0.55, false);
  add(1.2, 6, 8, 13.8, 0.5, 0.78, true);
  return out;
}

const CloudBelt = memo(function CloudBelt({
  geo,
  p,
  alt,
  thick,
  tint,
  seed,
  fill,
  fade,
}: {
  geo: SceneGeo;
  p: number;
  alt: number;
  thick: number;
  tint: 0 | 1 | 2;
  seed: number;
  fill: boolean;
  fade?: readonly [number, number, number, number];
}) {
  const fadeRef = useRef<HTMLDivElement>(null);
  useCamEffect(
    fadeRef,
    (el, v) => {
      if (fade) el.style.opacity = (progress(v, fade[0], fade[1]) * (1 - progress(v, fade[2], fade[3]))).toFixed(3);
    },
    [fade],
  );
  const { w, span } = geo;
  const base = alt * geo.U * p;
  const items = useMemo(() => {
    const rng = new Rng(seed);
    const out: ReactElement[] = [];
    const cw = span * 0.5;
    let x = -cw * 0.4;
    let i = 0;
    while (x < w) {
      const ww = cw * rng.range(0.8, 1.25);
      out.push(
        <div key={i} style={box(geo, x, base - thick * rng.range(0.2, 0.55), ww, ww * 0.5)}>
          <Cloud seed={seed + i * 31} w={ww} {...TINTS[tint]!} />
        </div>,
      );
      x += ww * 0.55;
      i++;
    }
    return out;
  }, [geo, w, span, base, thick, seed, tint]);
  const t = TINTS[tint]!;
  return (
    <Layer p={p}>
      <div ref={fadeRef} style={{ position: 'absolute', inset: 0 }}>
        {fill && (
          <div
            style={box(geo, -20, base - thick, w + 40, thick * 0.62, {
              background: `linear-gradient(to bottom, ${t.main}, ${t.shade} 70%, rgba(255,255,255,0))`,
              borderRadius: '40% 40% 0 0 / 30% 30% 0 0',
            })}
          />
        )}
        {items}
      </div>
    </Layer>
  );
});

const BELT2_FADE = [13.6, 15.4, 19.2, 20.8] as const;

/** Group drift per parallax layer: [px, seconds]. */
const DRIFT: Record<string, [number, number]> = { '0.45': [18, 26], '0.8': [24, 22], '1.2': [30, 30] };

export function CloudsZone() {
  const { geo } = useScene();
  const clouds = useMemo(() => genClouds(geo), [geo]);
  const { w, U, span, h } = geo;
  const planeP = 0.6;
  const planeY = 10.2 * U * planeP;
  const balP = 0.9;
  const balY = 11.8 * U * balP;
  const vP = 0.7;
  const vY = 9.1 * U * vP;
  const vItems = useMemo<VisItem[]>(
    () => [
      ...clouds.map((c) => ({ id: c.id, p: c.p, bottom: c.y - c.w * 0.1, top: c.y + c.w * 0.5 })),
      { id: 'belt1', p: 0.3, bottom: 13 * U * 0.3 - h * 0.4, top: 13 * U * 0.3 + span * 0.3 },
      { id: 'belt2', p: 0.15, bottom: 16.2 * U * 0.15 - h * 0.4, top: 16.2 * U * 0.15 + span * 0.3 },
      { id: 'plane', p: planeP, bottom: planeY - 20, top: planeY + 60, margin: h * 0.2 },
      { id: 'balloon', p: balP, bottom: balY - 20, top: balY + U * 1.3 + 200, margin: h * 0.2 },
      { id: 'vee', p: vP, bottom: vY - 40, top: vY + 80, margin: h * 0.2 },
    ],
    [clouds, U, h, span, planeY, balY, vY],
  );
  const vis = useVisibleIds(vItems);

  // Clouds drift in two groups per parallax layer (alternate clouds, opposite directions)
  // rather than one animation each: while a run is live the app paints every frame and
  // Chrome services every running animation on each one, so fewer animated elements matter.
  const byP = new Map<number, [ReactElement[], ReactElement[]]>();
  clouds.forEach((c, i) => {
    if (!vis.has(c.id)) return;
    const t = TINTS[c.tint]!;
    const el = (
      <div key={c.id} style={box(geo, c.x, c.y, c.w, c.w * 0.5)}>
        <Cloud seed={c.seed} w={c.w} main={t.main} shade={t.shade} lift={t.lift} />
      </div>
    );
    const g = byP.get(c.p) ?? [[], []];
    g[i % 2]!.push(el);
    byP.set(c.p, g);
  });
  const drifting = (p: number, [a, b]: [ReactElement[], ReactElement[]]) => {
    const [dx, dur] = DRIFT[String(p)] ?? [20, 26];
    return (
      <>
        {a.length > 0 && (
          <div className="as-amb as-drift" style={{ position: 'absolute', inset: 0, ['--dx' as string]: `${dx}px`, animationDuration: `${dur}s` } as CSSProperties}>
            {a}
          </div>
        )}
        {b.length > 0 && (
          <div className="as-amb as-drift" style={{ position: 'absolute', inset: 0, ['--dx' as string]: `${-dx * 0.8}px`, animationDuration: `${(dur * 1.27).toFixed(1)}s`, animationDelay: `${-dur * 0.4}s` } as CSSProperties}>
            {b}
          </div>
        )}
      </>
    );
  };

  const layers: ReactElement[] = [];

  // belts: a cloud deck you rise through (13–14), and the sea of cloud far below (atmosphere)
  if (vis.has('belt1')) layers.push(<CloudBelt key="belt1" geo={geo} p={0.3} alt={13.2} thick={h * 0.22} tint={1} seed={777} fill={false} />);
  if (vis.has('belt2')) layers.push(<CloudBelt key="belt2" geo={geo} p={0.15} alt={16.2} thick={h * 0.26} tint={2} seed={919} fill fade={BELT2_FADE} />);

  for (const [p, groups] of byP) {
    if (p === 1.2) continue;
    layers.push(
      <Layer key={`cl${p}`} p={p}>
        {drifting(p, groups)}
      </Layer>,
    );
  }

  if (vis.has('plane')) {
    const pw = clamp(span * 0.26, 90, 170);
    const x = w * 0.55;
    layers.push(
      <Layer key="plane" p={planeP} z={61}>
        <div className="as-amb as-cross" style={box(geo, x, planeY, pw, pw * 0.32, { ['--from' as string]: `${-x - pw * 1.2}px`, ['--to' as string]: `${w - x + pw * 4}px`, animationDuration: '30s', animationDelay: '-9s' } as CSSProperties)}>
          <Plane w={pw} />
        </div>
      </Layer>,
    );
  }
  if (vis.has('balloon')) {
    const bw = clamp(span * 0.16, 54, 96);
    layers.push(
      <Layer key="balloon" p={balP}>
        <div className="as-amb as-bob" style={box(geo, w * 0.74 - bw / 2, balY, bw, bw * 1.45, { ['--amp' as string]: '-14px', animationDuration: '7s' } as CSSProperties)}>
          <Balloon w={bw} />
        </div>
        <div className="as-amb as-bob" style={box(geo, w * 0.14 - bw * 0.3, balY + U * 1.3, bw * 0.6, bw * 0.87, { ['--amp' as string]: '-10px', animationDuration: '9s', animationDelay: '-3s' } as CSSProperties)}>
          <Balloon w={bw * 0.6} />
        </div>
      </Layer>,
    );
  }
  if (vis.has('vee')) {
    const s = clamp(span * 0.035, 11, 18);
    const x = w * 0.3;
    const birds = [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const k = Math.ceil(i / 2) * (i % 2 === 0 ? 1 : -1);
      return <Bird key={i} size={s} x={Math.abs(k) * s * -1.1 + s * 4} y={k * s * 0.7 + s * 3} delay={-i * 0.17} color="#3b3f6e" />;
    });
    layers.push(
      <Layer key="vee" p={vP} z={71}>
        <div className="as-amb as-cross" style={box(geo, x, vY, s * 6, s * 6, { ['--from' as string]: `${-x - s * 8}px`, ['--to' as string]: `${w - x + s * 8}px`, animationDuration: '26s', animationDelay: '-6s' } as CSSProperties)}>
          {birds}
        </div>
      </Layer>,
    );
  }

  const near = byP.get(1.2);
  if (near) {
    layers.push(
      <Layer key="cl1.2" p={1.2} z={115}>
        {drifting(1.2, near)}
      </Layer>,
    );
  }

  return <>{layers}</>;
}

/* ---------------------------------------------------------------- Aurora */

const AU_P = 0.25;

/**
 * One aurora curtain: a smooth wavy band with a vertical glow gradient and a fine,
 * static vertical-streak mask (no stair steps). Drawn in real px, never stretched.
 */
const AuroraRibbon = memo(function AuroraRibbon({ uid, aw, ah, c1, c2, phase }: { uid: string; aw: number; ah: number; c1: string; c2: string; phase: number }) {
  const foot = ah * 0.86;
  const A = ah * 0.05;
  const d = useMemo(() => {
    const pts: [number, number, number][] = [];
    for (let x = 0; x <= aw + 12; x += 12) {
      const yb = foot + A * Math.sin((x / aw) * Math.PI * 4.4 + phase) + A * 0.45 * Math.sin((x / aw) * Math.PI * 11 + phase * 2);
      const len = ah * (0.5 + 0.22 * Math.sin((x / aw) * Math.PI * 6 + phase * 3) + 0.08 * Math.sin((x / aw) * Math.PI * 17 + phase));
      pts.push([x, yb, yb - len]);
    }
    let s = `M${pts[0]![0]} ${pts[0]![1].toFixed(1)}`;
    for (const [x, yb] of pts) s += ` L${x} ${yb.toFixed(1)}`;
    for (let i = pts.length - 1; i >= 0; i--) s += ` L${pts[i]![0]} ${pts[i]![2].toFixed(1)}`;
    return `${s} Z`;
  }, [aw, ah, foot, A, phase]);
  const k = String(phase).replace('.', '_');
  const g = `${uid}-aug${k}`;
  const st = `${uid}-aus${k}`;
  const m = `${uid}-aum${k}`;
  return (
    <svg width={aw} height={ah} viewBox={`0 0 ${aw} ${ah}`} style={{ display: 'block' }} aria-hidden>
      <defs>
        <linearGradient id={g} gradientUnits="userSpaceOnUse" x1="0" y1={foot + A} x2="0" y2={foot - ah * 0.78}>
          <stop offset="0" stopColor={c1} stopOpacity="0" />
          <stop offset="0.07" stopColor={c1} stopOpacity="0.55" />
          <stop offset="0.35" stopColor={c2} stopOpacity="0.2" />
          <stop offset="1" stopColor={c2} stopOpacity="0" />
        </linearGradient>
        <pattern id={st} patternUnits="userSpaceOnUse" width={5} height={20}>
          <rect x={0} width={2} height={20} fill="#fff" opacity={0.95} />
          <rect x={2} width={1.5} height={20} fill="#fff" opacity={0.6} />
          <rect x={3.5} width={1.5} height={20} fill="#fff" opacity={0.8} />
        </pattern>
        <mask id={m} maskUnits="userSpaceOnUse" x={0} y={0} width={aw} height={ah}>
          <rect width={aw} height={ah} fill={`url(#${st})`} />
        </mask>
      </defs>
      <path d={d} fill={`url(#${g})`} mask={`url(#${m})`} />
    </svg>
  );
});

function Aurora() {
  const { geo, uid } = useScene();
  const ref = useRef<HTMLDivElement>(null);
  const { w, h, U, baseY } = geo;
  const aw = Math.round(w * 1.3);
  const ah = Math.round(h * 0.24);
  // the bright foot sits at ~72% down when the camera is at 21
  const footPx = baseY - h * 0.72 + 21 * U * AU_P;
  const boxBottom = footPx - ah * 0.14;
  const vis = useVisible(AU_P, boxBottom - 20, boxBottom + ah + 20);
  useCamEffect(
    ref,
    (el, v) => {
      // only show it once it has sunk below the card/input band
      const footY = baseY - footPx + v * U * AU_P;
      const o = progress(footY, h * 0.6, h * 0.7);
      el.style.opacity = o.toFixed(3);
      // hidden curtains don't need their sway serviced every frame
      el.classList.toggle('as-paused', o === 0);
    },
    [vis, footPx, U, h, baseY],
  );
  if (!vis) return null;
  return (
    <Layer p={AU_P} z={20}>
      <div ref={ref} style={{ position: 'absolute', inset: 0 }}>
        <div className="as-amb as-aurora" style={box(geo, -w * 0.15, boxBottom, aw, ah)}>
          <AuroraRibbon uid={uid} aw={aw} ah={ah} c1="#6dffc8" c2="#52d6e8" phase={0.6} />
        </div>
        <div className="as-amb as-aurora" style={box(geo, -w * 0.15, boxBottom + ah * 0.12, aw, ah, { animationDelay: '-4s' })}>
          <AuroraRibbon uid={uid} aw={aw} ah={ah} c1="#b69bff" c2="#7f8cff" phase={2.4} />
        </div>
      </div>
    </Layer>
  );
}

/** Upper atmosphere: cirrus, a weather balloon, aurora curtains, a meteor. */
export function AtmosphereZone() {
  const { geo } = useScene();
  const { w, U, span, h } = geo;
  const cirP = 0.5;
  const wbP = 0.85;
  const wbY = 16.45 * U * wbP;
  const meP = 0.3;
  const meY = 20 * U * meP;
  const vItems = useMemo<VisItem[]>(
    () => [
      { id: 'cirrus', p: cirP, bottom: 14.5 * U * cirP, top: 19.5 * U * cirP },
      { id: 'wb', p: wbP, bottom: wbY, top: wbY + 120, margin: h * 0.2 },
      { id: 'meteor', p: meP, bottom: meY - 50, top: meY + 80, margin: h * 0.1 },
    ],
    [U, h, wbY, meY],
  );
  const vis = useVisibleIds(vItems);
  const streaks = useMemo(() => {
    const rng = new Rng(31337);
    return Array.from({ length: 7 }, (_, i) => {
      const alt = 14.8 + i * 0.68 + rng.range(-0.2, 0.2);
      const sw = span * rng.range(0.5, 0.9);
      const x = rng.range(-sw * 0.3, w - sw * 0.6);
      return (
        <div
          key={i}
          style={box(geo, x, alt * U * cirP, sw, rng.range(3, 6), {
            borderRadius: 4,
            background: 'linear-gradient(to right, rgba(255,226,214,0), rgba(255,226,214,0.55) 40%, rgba(255,240,230,0.25) 75%, rgba(255,226,214,0))',
          })}
        />
      );
    });
  }, [geo, span, w, U]);

  const layers: ReactElement[] = [];
  if (vis.has('cirrus')) {
    layers.push(
      <Layer key="cirrus" p={cirP}>
        {streaks}
      </Layer>,
    );
  }
  if (vis.has('wb')) {
    const bw = clamp(span * 0.07, 24, 40);
    layers.push(
      <Layer key="wb" p={wbP}>
        <div className="as-amb as-bob" style={box(geo, w * 0.2, wbY, bw, bw * 2.2, { ['--amp' as string]: '-12px', animationDuration: '6s' } as CSSProperties)}>
          <WeatherBalloon w={bw} />
        </div>
      </Layer>,
    );
  }
  if (vis.has('meteor')) {
    layers.push(
      <Layer key="meteor" p={meP} z={21}>
        <div className="as-amb as-meteor" style={box(geo, w * 0.62, meY, span * 0.3, 2, { background: 'linear-gradient(to left, rgba(255,255,255,0.95), rgba(255,255,255,0))', borderRadius: 2 })} />
      </Layer>,
    );
  }
  return (
    <>
      {layers}
      <Aurora />
    </>
  );
}
