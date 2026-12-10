import type { SceneGeo } from '../geometry.ts';
import { Rng, clamp } from '../rng.ts';

export type Roof = 'flat' | 'setback' | 'spire' | 'antenna' | 'crown' | 'tank' | 'garden' | 'slant' | 'billboard';

export interface Grid {
  colW: number;
  rowH: number;
  winW: number;
  winH: number;
  /** px reserved at the bottom (shopfront) before windows start */
  floor: number;
}

export interface Bld {
  id: string;
  x: number;
  w: number;
  /** body height, layer px above origin */
  h: number;
  roof: Roof;
  glass: boolean;
  seed: number;
  /** extra px of roof furniture above h */
  roofH: number;
  shop: boolean;
  awning: number;
  grid: Grid;
  /** derived window grid */
  cols: number;
  rows: number;
  mx: number;
}

export type Life =
  | { kind: 'flicker'; id: string; x: number; y: number; w: number; h: number; dur: number; delay: number; warm: boolean }
  | { kind: 'pacer'; id: string; x: number; y: number; w: number; h: number; dur: number; delay: number; tone: number }
  | { kind: 'party'; id: string; x: number; y: number; w: number; h: number }
  | { kind: 'washer'; id: string; x: number; y: number; w: number; top: number }
  | { kind: 'balcony'; id: string; x: number; y: number; w: number; side: 'l' | 'r' }
  | { kind: 'beacon'; id: string; x: number; y: number; delay: number };

export interface CityLayer {
  p: number;
  buildings: Bld[];
  life: Life[];
  ext: number;
}

const ROOFS_NEAR: Roof[] = ['flat', 'setback', 'antenna', 'crown', 'tank', 'garden', 'slant', 'spire', 'billboard'];
const ROOFS_MID: Roof[] = ['flat', 'setback', 'antenna', 'crown', 'tank', 'spire', 'slant', 'flat'];

function roofHeight(roof: Roof, w: number, U: number): number {
  switch (roof) {
    case 'spire':
      return Math.min(w * 0.9, U * 0.55);
    case 'antenna':
      return Math.min(U * 0.32, 90);
    case 'tank':
      return w * 0.34;
    case 'crown':
      return w * 0.3;
    case 'garden':
      return w * 0.18;
    case 'billboard':
      return w * 0.42;
    default:
      return 0;
  }
}

function makeBld(
  id: string,
  rng: Rng,
  x: number,
  w: number,
  h: number,
  roof: Roof,
  grid: Grid,
  U: number,
  shop: boolean,
): Bld {
  const usable = w - 10;
  const cols = Math.max(1, Math.floor(usable / grid.colW));
  const mx = (w - cols * grid.colW) / 2;
  const body = roof === 'setback' ? h * 0.7 : roof === 'slant' ? h - w * 0.2 : h;
  const rows = Math.max(1, Math.floor((body - grid.floor - grid.rowH * 0.6) / grid.rowH));
  return {
    id,
    x,
    w,
    h,
    roof,
    glass: rng.chance(0.28),
    seed: rng.int(1, 1e9),
    roofH: roofHeight(roof, w, U),
    shop,
    awning: rng.int(0, 3),
    grid,
    cols,
    rows,
    mx,
  };
}

/** Window rectangle (layer px) for a grid cell of a building. */
export function cellRect(b: Bld, c: number, r: number): { x: number; y: number; w: number; h: number } {
  const g = b.grid;
  return {
    x: b.x + b.mx + c * g.colW + (g.colW - g.winW) / 2,
    y: g.floor + r * g.rowH + (g.rowH - g.winH) / 2,
    w: g.winW,
    h: g.winH,
  };
}

function flicker(rng: Rng, b: Bld, n: number, life: Life[]) {
  for (let i = 0; i < n; i++) {
    const c = rng.int(0, b.cols - 1);
    const r = rng.int(0, b.rows - 1);
    const rect = cellRect(b, c, r);
    life.push({
      kind: 'flicker',
      id: `${b.id}-f${i}`,
      ...rect,
      dur: rng.range(5, 13),
      delay: -rng.range(0, 12),
      warm: rng.chance(0.75),
    });
  }
}

/** Near flanks (p = 1): tall buildings on both sides, leaving a canyon for the sprite. */
function genNear(geo: SceneGeo): CityLayer {
  const { w, U, narrow, span } = geo;
  const rng = new Rng(7331 + (narrow ? 0 : 17));
  const colW = clamp(span * 0.064, 21, 30);
  const grid: Grid = { colW, rowH: colW * 1.32, winW: colW * 0.64, winH: colW * 0.86, floor: clamp(span * 0.13, 46, 74) };
  const canyonHalf = narrow ? w * 0.2 : clamp(w * 0.16, 190, 300);
  const flank = w / 2 - canyonHalf;
  const basis = narrow ? w * 0.27 : clamp(w * 0.12, 140, 220);
  const buildings: Bld[] = [];
  const life: Life[] = [];

  (['l', 'r'] as const).forEach((side) => {
    const sideBlds: Bld[] = [];
    let edge = -basis * 0.25; // distance from the outer screen edge
    let i = 0;
    while (edge < flank - basis * 0.2) {
      const remaining = flank - edge;
      let bw = basis * rng.range(0.75, 1.15);
      if (remaining - bw < basis * 0.45) bw = remaining; // close the flank with the last one
      const outer = i === 0;
      const h = U * (outer ? rng.range(6.3, 7.8) : rng.range(2.9, 6.2));
      const roof = i === 0 ? rng.pick<Roof>(['antenna', 'spire', 'crown']) : rng.pick(ROOFS_NEAR);
      const x = side === 'l' ? edge : w - edge - bw;
      sideBlds.push(makeBld(`n${side}${i}`, rng, x, bw, h, roof, grid, U, true));
      edge += bw - basis * rng.range(0.02, 0.12);
      i++;
    }
    // inner (canyon-side) building drawn last = in front
    buildings.push(...sideBlds);
  });

  // ambient life on the near flanks
  for (const b of buildings) {
    flicker(rng, b, narrow ? 4 : 5, life);
    if (b.roof === 'antenna' || b.roof === 'spire') {
      life.push({ kind: 'beacon', id: `${b.id}-bk`, x: b.x + b.w / 2, y: b.h + b.roofH, delay: -rng.range(0, 2) });
    }
  }

  const inner = (side: 'l' | 'r') => {
    const list = buildings.filter((b) => b.id.startsWith(`n${side}`));
    return list[list.length - 1]!;
  };
  const tallest = (side: 'l' | 'r') =>
    buildings.filter((b) => b.id.startsWith(`n${side}`)).reduce((a, b) => (b.h > a.h ? b : a));

  // silhouettes pacing in lit two-window rooms
  const pacers: [Bld, number][] = [
    [inner('l'), 1.6],
    [tallest('r'), 3.3],
    [tallest('l'), 5.4],
    [inner('r'), 2.3],
  ];
  pacers.forEach(([b, alt], i) => {
    const r = clamp(Math.round((alt * U - b.grid.floor) / b.grid.rowH), 0, b.rows - 1);
    const c = b.cols >= 3 ? rng.int(0, b.cols - 2) : 0;
    const a = cellRect(b, c, r);
    const wide = b.cols >= 2 ? a.w + b.grid.colW : a.w;
    life.push({ kind: 'pacer', id: `${b.id}-p${i}`, x: a.x, y: a.y, w: wide, h: a.h, dur: rng.range(7, 12), delay: -rng.range(0, 8), tone: i % 3 });
  });

  // office party, three windows wide, on the tallest right tower
  {
    const b = tallest('r');
    const r = clamp(Math.round((4.6 * U - b.grid.floor) / b.grid.rowH), 0, b.rows - 1);
    const span3 = Math.min(3, b.cols);
    const c = Math.max(0, Math.floor((b.cols - span3) / 2));
    const a = cellRect(b, c, r);
    life.push({ kind: 'party', id: `${b.id}-party`, x: a.x, y: a.y, w: a.w + (span3 - 1) * b.grid.colW, h: a.h });
  }

  // window washer gondola on the tallest left tower
  {
    const b = tallest('l');
    const gw = Math.min(b.w * 0.55, 96);
    life.push({ kind: 'washer', id: `${b.id}-wash`, x: b.x + b.w - gw - b.w * 0.12, y: U * 2.6, w: gw, top: b.h });
  }

  // balcony gardener sticking out of the right inner building into the canyon
  {
    const b = inner('r');
    life.push({ kind: 'balcony', id: `${b.id}-balc`, x: b.x, y: Math.min(U * 1.35, b.h - 80), w: clamp(span * 0.2, 70, 110), side: 'l' });
  }

  return { p: 1, buildings, life, ext: geo.h * 0.4 };
}

/** Mid (p = 0.6) and far (p = 0.3) rows: full width. */
function genRow(geo: SceneGeo, p: number, seed: number): CityLayer {
  const { w, U, narrow, span } = geo;
  const rng = new Rng(seed);
  const mid = p > 0.5;
  const colW = mid ? clamp(span * 0.042, 13, 19) : clamp(span * 0.028, 8, 12);
  const grid: Grid = { colW, rowH: colW * 1.35, winW: colW * 0.6, winH: colW * 0.8, floor: colW * 0.8 };
  const basis = mid ? (narrow ? w * 0.24 : clamp(w * 0.085, 100, 160)) : narrow ? w * 0.18 : clamp(w * 0.06, 64, 110);
  const buildings: Bld[] = [];
  const life: Life[] = [];
  let x = -basis * rng.range(0.2, 0.6);
  let i = 0;
  while (x < w + basis * 0.1) {
    const bw = basis * rng.range(0.6, 1.1);
    const tall = rng.chance(0.25);
    // keep the middle of the street view lower, so there's sky above the sprite at street level
    const c = Math.abs((x + bw / 2) / w - 0.5);
    const centre = c < 0.2;
    let h = mid ? U * (tall ? rng.range(2.6, 3.4) : rng.range(1.0, 2.5)) : U * (tall ? rng.range(1.15, 1.45) : rng.range(0.5, 1.1));
    if (centre) h = mid ? Math.min(h, U * rng.range(0.85, 1.35)) : Math.min(h, U * rng.range(0.55, 0.95));
    const roof = rng.pick(ROOFS_MID);
    const b = makeBld(`${mid ? 'm' : 'f'}${i}`, rng, x, bw, h, roof, grid, U * p, false);
    buildings.push(b);
    if (mid) {
      if (rng.chance(0.5)) flicker(rng, b, 2, life);
      if (roof === 'antenna' || roof === 'spire') life.push({ kind: 'beacon', id: `${b.id}-bk`, x: b.x + b.w / 2, y: b.h + b.roofH, delay: -rng.range(0, 2) });
    }
    x += bw * rng.range(0.78, 1.05);
    i++;
  }
  return { p, buildings, life, ext: geo.h * 0.45 };
}

export interface City {
  near: CityLayer;
  mid: CityLayer;
  far: CityLayer;
  /** distant skyline silhouette path for p = 0.15, in layer px (origin at 0, y up => negated in path) */
  horizon: { path: string; top: number };
}

function genHorizon(geo: SceneGeo): { path: string; top: number } {
  const rng = new Rng(4242);
  const { w, U } = geo;
  const f = (n: number) => n.toFixed(1);
  let d = `M -10 4 L -10 0`;
  let x = -10;
  let top = 0;
  while (x < w + 10) {
    const bw = rng.range(14, 46);
    const h = U * (rng.chance(0.2) ? rng.range(0.55, 0.78) : rng.range(0.18, 0.5));
    top = Math.max(top, h);
    d += ` L ${f(x)} ${f(-h)}`;
    if (rng.chance(0.15)) {
      // a thin mast
      const mx = x + bw / 2;
      d += ` L ${f(mx - 1.5)} ${f(-h)} L ${f(mx - 1.5)} ${f(-h - 22)} L ${f(mx + 1.5)} ${f(-h - 22)} L ${f(mx + 1.5)} ${f(-h)}`;
      top = Math.max(top, h + 22);
    }
    d += ` L ${f(x + bw)} ${f(-h)}`;
    x += bw;
  }
  d += ` L ${f(x)} 4 Z`;
  return { path: d, top };
}

const cache = new Map<string, City>();

export function getCity(geo: SceneGeo): City {
  const key = `${geo.w}x${geo.h}`;
  let c = cache.get(key);
  if (!c) {
    c = { near: genNear(geo), mid: genRow(geo, 0.6, 9001), far: genRow(geo, 0.3, 5150), horizon: genHorizon(geo) };
    cache.clear();
    cache.set(key, c);
  }
  return c;
}
