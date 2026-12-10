import { useMemo, useRef, type CSSProperties, type ReactElement } from 'react';
import { box, visible, type SceneGeo } from '../geometry.ts';
import { Layer, useCamEffect, useScene } from '../Layer.tsx';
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

function CloudBelt({ geo, p, alt, thick, tint, seed, fill, fade }: { geo: SceneGeo; p: number; alt: number; thick: number; tint: 0 | 1 | 2; seed: number; fill: boolean; fade?: [number, number, number, number] }) {
  const fadeRef = useRef<HTMLDivElement>(null);
  useCamEffect(
    fadeRef,
    (el, v) => {
      if (fade) el.style.opacity = (progress(v, fade[0], fade[1]) * (1 - progress(v, fade[2], fade[3]))).toFixed(3);
    },
    [fade?.[0], fade?.[1], fade?.[2], fade?.[3]],
  );
  const { w, span } = geo;
  const rng = new Rng(seed);
  const items: ReactElement[] = [];
  const base = alt * geo.U * p;
  const cw = span * 0.5;
  let x = -cw * 0.4;
  let i = 0;
  while (x < w) {
    const ww = cw * rng.range(0.8, 1.25);
    items.push(
      <div key={i} style={box(geo, x, base - thick * rng.range(0.2, 0.55), ww, ww * 0.5)}>
        <Cloud seed={seed + i * 31} w={ww} {...TINTS[tint]!} />
      </div>,
    );
    x += ww * 0.55;
    i++;
  }
  const t = TINTS[tint]!;
  return (
    <Layer p={p}>
      <div ref={fadeRef} style={{ position: 'absolute', inset: 0 }}>
      {fill && <div style={box(geo, -20, base - thick, w + 40, thick * 0.62, { background: `linear-gradient(to bottom, ${t.main}, ${t.shade} 70%, rgba(255,255,255,0))`, borderRadius: '40% 40% 0 0 / 30% 30% 0 0' })} />}
      {items}
      </div>
    </Layer>
  );
}

export function CloudsZone() {
  const { geo, camQ } = useScene();
  const clouds = useMemo(() => genClouds(geo), [geo]);
  const { w, U, span } = geo;
  const byP = new Map<number, ReactElement[]>();
  for (const c of clouds) {
    if (!visible(geo, camQ, c.p, c.y - c.w * 0.1, c.y + c.w * 0.5)) continue;
    const t = TINTS[c.tint]!;
    const el = (
      <div
        key={c.id}
        className="as-amb as-drift"
        style={box(geo, c.x, c.y, c.w, c.w * 0.5, { ['--dx' as string]: `${c.drift}px`, animationDuration: `${c.dur}s` } as CSSProperties)}
      >
        <Cloud seed={c.seed} w={c.w} main={t.main} shade={t.shade} lift={t.lift} />
      </div>
    );
    const list = byP.get(c.p) ?? [];
    list.push(el);
    byP.set(c.p, list);
  }

  const layers: ReactElement[] = [];

  // belts: a cloud deck you rise through (13–14), and the sea of cloud far below (atmosphere)
  if (visible(geo, camQ, 0.3, 13 * U * 0.3 - geo.h * 0.4, 13 * U * 0.3 + span * 0.3)) {
    layers.push(<CloudBelt key="belt1" geo={geo} p={0.3} alt={13.2} thick={geo.h * 0.22} tint={1} seed={777} fill={false} />);
  }
  if (visible(geo, camQ, 0.15, 16.2 * U * 0.15 - geo.h * 0.4, 16.2 * U * 0.15 + span * 0.3)) {
    layers.push(<CloudBelt key="belt2" geo={geo} p={0.15} alt={16.2} thick={geo.h * 0.26} tint={2} seed={919} fill fade={[13.6, 15.4, 19.2, 20.8]} />);
  }

  for (const [p, els] of byP) {
    if (p === 1.2) continue;
    layers.push(
      <Layer key={`cl${p}`} p={p}>
        {els}
      </Layer>,
    );
  }

  // plane, balloon, formation
  const planeP = 0.6;
  const planeY = 10.2 * U * planeP;
  if (visible(geo, camQ, planeP, planeY - 20, planeY + 60, geo.h * 0.2)) {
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
  const balP = 0.9;
  const balY = 11.8 * U * balP;
  if (visible(geo, camQ, balP, balY - 20, balY + 200, geo.h * 0.2)) {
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
  const vP = 0.7;
  const vY = 9.1 * U * vP;
  if (visible(geo, camQ, vP, vY - 40, vY + 80, geo.h * 0.2)) {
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
        {near}
      </Layer>,
    );
  }

  return <>{layers}</>;
}

/** Upper atmosphere: cirrus, a weather balloon, aurora ribbons, a meteor. */
export function AtmosphereZone() {
  const { geo, camQ } = useScene();
  const { w, U, span } = geo;
  const layers: ReactElement[] = [];

  const cirP = 0.5;
  if (visible(geo, camQ, cirP, 14.5 * U * cirP, 19.5 * U * cirP)) {
    const rng = new Rng(31337);
    const streaks = Array.from({ length: 7 }, (_, i) => {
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
    layers.push(
      <Layer key="cirrus" p={cirP}>
        {streaks}
      </Layer>,
    );
  }

  const wbP = 0.85;
  const wbY = 16.7 * U * wbP;
  if (visible(geo, camQ, wbP, wbY, wbY + 120, geo.h * 0.2)) {
    const bw = clamp(span * 0.07, 24, 40);
    layers.push(
      <Layer key="wb" p={wbP}>
        <div className="as-amb as-bob" style={box(geo, w * 0.2, wbY, bw, bw * 2.2, { ['--amp' as string]: '-12px', animationDuration: '6s' } as CSSProperties)}>
          <WeatherBalloon w={bw} />
        </div>
      </Layer>,
    );
  }

  const auP = 0.25;
  const auY = 21.6 * U * auP;
  if (visible(geo, camQ, auP, auY - geo.h * 0.3, auY + geo.h * 0.4)) {
    const aw = w * 1.6;
    const ah = geo.h * 0.3;
    const ribbon = (id: string, c1: string, c2: string, y: number, delay: string, phase: number) => {
      // a curtain of soft vertical rays whose feet follow a slow wave
      const rays: ReactElement[] = [];
      const n = Math.round(aw / 7);
      for (let i = 0; i < n; i++) {
        const x = i * 2.5;
        const foot = 32 + Math.sin(i * 0.19 + phase) * 4 + Math.sin(i * 0.53 + phase * 2) * 1.5;
        const len = 14 + (Math.sin(i * 0.37 + phase * 3) + 1) * 7;
        rays.push(<rect key={i} x={x} y={foot - len} width={2.5} height={len} fill={`url(#as-au-${id})`} />);
      }
      return (
        <div key={id} className="as-amb as-aurora" style={box(geo, -w * 0.3, y, aw, ah, { animationDelay: delay })}>
          <svg width={aw} height={ah} viewBox={`0 0 ${n * 2.5} 40`} preserveAspectRatio="none" aria-hidden>
            <defs>
              <linearGradient id={`as-au-${id}`} x1="0" y1="1" x2="0" y2="0">
                <stop offset="0" stopColor={c1} stopOpacity="0.05" />
                <stop offset="0.12" stopColor={c1} stopOpacity="0.45" />
                <stop offset="0.45" stopColor={c2} stopOpacity="0.16" />
                <stop offset="1" stopColor={c2} stopOpacity="0" />
              </linearGradient>
            </defs>
            {rays}
          </svg>
        </div>
      );
    };
    layers.push(
      <Layer key="aurora" p={auP} z={20}>
        {ribbon('a', '#6dffc8', '#52d6e8', auY - ah * 0.5, '0s', 0.6)}
        {ribbon('b', '#b69bff', '#7f8cff', auY - ah * 0.15, '-4s', 2.4)}
      </Layer>,
    );
  }

  const meP = 0.3;
  const meY = 20 * U * meP;
  if (visible(geo, camQ, meP, meY - 50, meY + 80)) {
    layers.push(
      <Layer key="meteor" p={meP} z={21}>
        <div className="as-amb as-meteor" style={box(geo, w * 0.62, meY, span * 0.3, 2, { background: 'linear-gradient(to left, rgba(255,255,255,0.95), rgba(255,255,255,0))', borderRadius: 2 })} />
      </Layer>,
    );
  }

  return <>{layers}</>;
}
