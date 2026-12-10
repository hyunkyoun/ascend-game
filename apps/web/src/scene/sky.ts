import { clamp } from './rng.ts';

type RGB = [number, number, number];

interface SkyStop {
  alt: number;
  top: RGB;
  mid: RGB;
  bot: RGB;
}

function hex(h: string): RGB {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function stop(alt: number, top: string, mid: string, bot: string): SkyStop {
  return { alt, top: hex(top), mid: hex(mid), bot: hex(bot) };
}

/**
 * Hazy morning blue at street level → bright cloud-deck blue → a long dusk band in the
 * upper atmosphere → ink indigo in orbit → near-black violet in deep space.
 */
const STOPS: SkyStop[] = [
  stop(0, '#6fa9db', '#a3cdea', '#f2dcc2'),
  stop(5, '#5f9fdc', '#94c5ea', '#d9e9f1'),
  stop(10, '#4f8fd6', '#8cc0ea', '#eef3f2'),
  stop(14, '#4672bf', '#9ab3dc', '#f7d9bd'),
  stop(16, '#33468f', '#b07197', '#f6a477'),
  stop(18, '#212863', '#6b3b7c', '#e9785f'),
  stop(20, '#121640', '#2f2463', '#93476d'),
  stop(23, '#0a0d2c', '#141846', '#2c2560'),
  stop(30, '#070a24', '#0d1136', '#1a1747'),
  stop(40, '#05061a', '#0a0b2a', '#170f36'),
  stop(55, '#040413', '#08081f', '#120a2b'),
  stop(80, '#03030e', '#060619', '#0d0822'),
];

function mix(a: RGB, b: RGB, t: number): string {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r},${g},${bl})`;
}

export interface SkyColors {
  top: string;
  mid: string;
  bot: string;
}

export function skyAt(alt: number): SkyColors {
  const a = clamp(alt, STOPS[0]!.alt, STOPS[STOPS.length - 1]!.alt);
  let i = 0;
  while (i < STOPS.length - 2 && a > STOPS[i + 1]!.alt) i++;
  const s0 = STOPS[i]!;
  const s1 = STOPS[i + 1]!;
  const t = (a - s0.alt) / (s1.alt - s0.alt);
  // ease each segment so the hand-off between stops is soft
  const e = t * t * (3 - 2 * t);
  return { top: mix(s0.top, s1.top, e), mid: mix(s0.mid, s1.mid, e), bot: mix(s0.bot, s1.bot, e) };
}
