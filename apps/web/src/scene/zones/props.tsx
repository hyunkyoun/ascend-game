import { memo } from 'react';
import { Rng } from '../rng.ts';

/** Flapping bird. Positioned absolutely inside a flock container. */
export function Bird({ size, x, y, delay, flip, color = '#2b2f5a' }: { size: number; x: number; y: number; delay: number; flip?: boolean; color?: string }) {
  return (
    <div style={{ position: 'absolute', left: x, top: y, width: size, height: size * 0.5, transform: flip ? 'scaleX(-1)' : undefined }}>
      <svg className="as-amb as-flap" style={{ animationDelay: `${delay}s` }} width={size} height={size * 0.5} viewBox="0 0 20 10" aria-hidden>
        <path d="M0 3 Q5 -1 10 6 Q15 -1 20 3 Q15 2 10 8.5 Q5 2 0 3 Z" fill={color} />
      </svg>
    </div>
  );
}

export function Helicopter({ w }: { w: number }) {
  return (
    <div style={{ position: 'relative', width: w, height: w * 0.5 }}>
      <svg width={w} height={w * 0.5} viewBox="0 0 100 50" style={{ position: 'absolute', inset: 0 }} aria-hidden>
        <rect x={49} y={6} width={3} height={8} fill="#2b2f5a" />
        <path d="M30 20 C30 12 38 10 50 10 C64 10 70 16 70 24 C70 32 62 34 50 34 L36 34 C32 34 30 28 30 20 Z" fill="#e46f5b" />
        <path d="M54 12 C62 12 68 16 69 22 L56 22 Z" fill="#bfe3f2" />
        <rect x={6} y={18} width={30} height={5} rx={2.5} fill="#e46f5b" />
        <path d="M4 12 L10 12 L12 22 L6 22 Z" fill="#c45646" />
        <rect x={36} y={40} width={34} height={2.5} rx={1.2} fill="#2b2f5a" />
        <rect x={42} y={33} width={2} height={8} fill="#2b2f5a" />
        <rect x={60} y={33} width={2} height={8} fill="#2b2f5a" />
        <rect x={36} y={26} width={30} height={2} fill="#f3e7d2" />
      </svg>
      {/* spinning rotors drawn as static motion-blur discs: no per-frame animation */}
      <div style={{ position: 'absolute', left: w * 0.1, top: w * 0.035, width: w * 0.82, height: 6, borderRadius: '50%', background: 'radial-gradient(closest-side, rgba(43,47,90,0.55), rgba(43,47,90,0.18) 70%, rgba(43,47,90,0))' }} />
      <div style={{ position: 'absolute', left: w * 0.005, top: w * 0.08, width: w * 0.12, height: w * 0.12, borderRadius: '50%', background: 'radial-gradient(closest-side, rgba(43,47,90,0.5), rgba(43,47,90,0.15) 70%, rgba(43,47,90,0))' }} />
    </div>
  );
}

export const Cloud = memo(function Cloud({ seed, w, main, shade, lift = '#ffffff' }: { seed: number; w: number; main: string; shade: string; lift?: string }) {
  const rng = new Rng(seed);
  const n = rng.int(3, 5);
  const puffs: { cx: number; cy: number; r: number }[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const centre = 1 - Math.abs(t - 0.5) * 1.6;
    const r = 9 + centre * rng.range(8, 13);
    puffs.push({ cx: 12 + t * 76 + rng.range(-3, 3), cy: 34 - r * 0.55, r });
  }
  const shape = (dy: number, fill: string, k = 1) => (
    <g fill={fill} transform={`translate(0 ${dy})`}>
      {puffs.map((p, i) => (
        <circle key={i} cx={p.cx} cy={p.cy} r={p.r * k} />
      ))}
      <rect x={3} y={27} width={94} height={15} rx={7.5} />
    </g>
  );
  return (
    <svg width={w} height={w * 0.5} viewBox="0 0 100 50" style={{ display: 'block' }} aria-hidden>
      {shape(4, shade)}
      {shape(0, main)}
      <g fill={lift} opacity={0.75}>
        {puffs.map((p, i) => (
          <circle key={i} cx={p.cx - p.r * 0.25} cy={p.cy - p.r * 0.3} r={p.r * 0.55} />
        ))}
      </g>
    </svg>
  );
});

export function Plane({ w }: { w: number }) {
  return (
    <div style={{ position: 'relative', width: w, height: w * 0.32 }}>
      <div style={{ position: 'absolute', right: w * 0.92, top: w * 0.12, width: w * 4, height: 3, background: 'linear-gradient(to left, rgba(255,255,255,0.85), rgba(255,255,255,0))', borderRadius: 2 }} />
      <div style={{ position: 'absolute', right: w * 0.92, top: w * 0.18, width: w * 3.2, height: 2, background: 'linear-gradient(to left, rgba(255,255,255,0.7), rgba(255,255,255,0))', borderRadius: 2 }} />
      <svg width={w} height={w * 0.32} viewBox="0 0 100 32" style={{ position: 'absolute', inset: 0 }} aria-hidden>
        <path d="M2 6 L12 6 L22 15 L22 20 L8 20 Z" fill="#e46f5b" />
        <path d="M8 15 L88 14 C96 14 99 17 99 19 C99 21 96 23 88 23 L12 23 C9 23 8 20 8 15 Z" fill="#f7f4ee" />
        <path d="M88 14 C94 14 97 16 98 18 L90 18 Z" fill="#3d4b7a" />
        <path d="M44 20 L62 20 L50 31 L44 31 Z" fill="#dcd6ca" />
        <rect x={14} y={21} width={80} height={2} fill="#2f8f8b" />
        {[24, 30, 36, 42, 48, 54, 60, 66, 72, 78].map((x) => (
          <rect key={x} x={x} y={16.5} width={2.6} height={2.4} rx={1} fill="#3d4b7a" />
        ))}
      </svg>
    </div>
  );
}

export function Balloon({ w }: { w: number }) {
  return (
    <svg width={w} height={w * 1.45} viewBox="0 0 60 87" aria-hidden>
      <path d="M30 2 C14 2 3 13 3 28 C3 42 14 52 22 62 L38 62 C46 52 57 42 57 28 C57 13 46 2 30 2 Z" fill="#e46f5b" />
      <path d="M30 2 C22 2 16 13 16 28 C16 42 20 52 24 62 L36 62 C40 52 44 42 44 28 C44 13 38 2 30 2 Z" fill="#f3e7d2" />
      <path d="M30 2 C27 2 25 13 25 28 C25 42 27 52 28 62 L32 62 C33 52 35 42 35 28 C35 13 33 2 30 2 Z" fill="#2f8f8b" />
      <path d="M3 28 C3 31 4 34 5 37 L55 37 C56 34 57 31 57 28 Z" fill="#e0a43a" opacity={0.9} />
      <path d="M22 62 L38 62 L36 66 L24 66 Z" fill="#a8463b" />
      <line x1={24} y1={66} x2={25} y2={76} stroke="#5a4054" strokeWidth={0.8} />
      <line x1={36} y1={66} x2={35} y2={76} stroke="#5a4054" strokeWidth={0.8} />
      <rect x={23} y={76} width={14} height={10} rx={1.5} fill="#8a5a3c" />
      <rect x={23} y={76} width={14} height={2.4} fill="#6b4530" />
      <circle cx={30} cy={74.5} r={2.4} fill="#2b2f5a" />
    </svg>
  );
}

export function WeatherBalloon({ w }: { w: number }) {
  return (
    <svg width={w} height={w * 2.2} viewBox="0 0 30 66" aria-hidden>
      <ellipse cx={15} cy={13} rx={13} ry={12.5} fill="#f4efe6" />
      <ellipse cx={11} cy={9} rx={4} ry={5} fill="#ffffff" />
      <path d="M13 25 L17 25 L15 28 Z" fill="#d8d0c2" />
      <line x1={15} y1={28} x2={15} y2={56} stroke="#d8d0c2" strokeWidth={0.7} />
      <rect x={10} y={56} width={10} height={8} rx={1} fill="#e46f5b" />
      <rect x={10} y={59} width={10} height={1.5} fill="#f3e7d2" />
    </svg>
  );
}

export function Satellite({ w, tone = 0 }: { w: number; tone?: number }) {
  const panel = tone === 1 ? '#3a6fa0' : '#3d5aa8';
  return (
    <svg width={w} height={w * 0.4} viewBox="0 0 100 40" aria-hidden>
      <rect x={2} y={12} width={34} height={16} fill={panel} />
      <rect x={64} y={12} width={34} height={16} fill={panel} />
      {[10.5, 19, 27.5, 72.5, 81, 89.5].map((x) => (
        <rect key={x} x={x} y={12} width={0.9} height={16} fill="#9cc1ee" opacity={0.7} />
      ))}
      <rect x={2} y={19.5} width={34} height={0.9} fill="#9cc1ee" opacity={0.7} />
      <rect x={64} y={19.5} width={34} height={0.9} fill="#9cc1ee" opacity={0.7} />
      <rect x={36} y={19} width={28} height={2} fill="#9aa3b8" />
      <rect x={41} y={9} width={18} height={22} rx={2} fill={tone === 1 ? '#e6e3dc' : '#d9a441'} />
      <rect x={41} y={9} width={18} height={4} fill={tone === 1 ? '#c7c2b8' : '#b8862f'} />
      <path d="M50 9 L50 3 M46 3 L54 3" stroke="#c9cfdb" strokeWidth={1.4} />
    </svg>
  );
}

export function Station({ w }: { w: number }) {
  return (
    <svg width={w} height={w * 0.5} viewBox="0 0 120 60" aria-hidden>
      <rect x={4} y={28} width={112} height={3} fill="#a7afc2" />
      {[8, 30, 74, 96].map((x) => (
        <g key={x}>
          <rect x={x} y={6} width={16} height={20} fill="#3d5aa8" />
          <rect x={x} y={33} width={16} height={20} fill="#3d5aa8" />
          <rect x={x + 7.6} y={6} width={0.8} height={47} fill="#9cc1ee" opacity={0.6} />
          <rect x={x} y={15.6} width={16} height={0.8} fill="#9cc1ee" opacity={0.6} />
          <rect x={x} y={42.6} width={16} height={0.8} fill="#9cc1ee" opacity={0.6} />
        </g>
      ))}
      <rect x={46} y={22} width={28} height={15} rx={6} fill="#efece6" />
      <rect x={54} y={14} width={12} height={31} rx={5} fill="#e2ded6" />
      <rect x={46} y={28} width={28} height={2} fill="#c9c4ba" />
      <circle cx={60} cy={29.5} r={2.6} fill="#e0a43a" />
    </svg>
  );
}
