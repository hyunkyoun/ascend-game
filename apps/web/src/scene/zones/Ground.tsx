import type { CSSProperties } from 'react';
import { box, type SceneGeo } from '../geometry.ts';
import { Layer, useScene, useVisible } from '../Layer.tsx';
import { clamp } from '../rng.ts';

function crossVars(from: number, to: number, dur: number, delay = 0): CSSProperties {
  return { ['--from' as string]: `${from}px`, ['--to' as string]: `${to}px`, animationDuration: `${dur}s`, animationDelay: `${delay}s` } as CSSProperties;
}

function Walker({ h, coat, legs, hair, dog }: { h: number; coat: string; legs: string; hair: string; dog?: boolean }) {
  const w = h * 0.42;
  return (
    <div style={{ position: 'relative', width: dog ? w * 2.4 : w, height: h }}>
      <svg className="as-amb as-step" width={w} height={h} viewBox="0 0 20 48" style={{ position: 'absolute', left: 0, bottom: 0 }} aria-hidden>
        <circle cx={10} cy={6} r={4.6} fill="#f0c49c" />
        <path d="M5.4 5 C5.4 1.5 14.6 1.5 14.6 5 C13 3.8 7 3.8 5.4 5 Z" fill={hair} />
        <path d="M4 30 C4 16 6 12.5 10 12.5 C14 12.5 16 16 16 30 Z" fill={coat} />
        <rect x={6} y={29} width={3.4} height={18} rx={1.4} fill={legs} />
        <rect x={10.6} y={29} width={3.4} height={18} rx={1.4} fill={legs} />
      </svg>
      {dog && (
        <svg className="as-amb as-step as-step-fast" width={w * 1.2} height={w * 0.8} viewBox="0 0 24 16" style={{ position: 'absolute', left: w * 1.25, bottom: 0 }} aria-hidden>
          <path d="M3 7 C3 5 5 4.5 8 4.5 L16 4.5 C18 4.5 19 3 19 1.5 L22.5 2.5 C23.5 5 22 7.5 19 8 L19 15 L17 15 L16.5 10 L8 10 L7.5 15 L5.5 15 L5 9.5 C3.5 9 3 8 3 7 Z" fill="#c98a52" />
          <path d="M3 7 L0.5 4" stroke="#c98a52" strokeWidth={1.6} strokeLinecap="round" />
          <line x1={-8} y1={-10} x2={18} y2={4} stroke="#2b2f5a" strokeWidth={0.6} />
        </svg>
      )}
    </div>
  );
}

function Car({ w, body, roof }: { w: number; body: string; roof: string }) {
  return (
    <svg width={w} height={w * 0.42} viewBox="0 0 100 42" aria-hidden>
      <path d="M6 28 C6 20 12 18 22 17 L32 6 C34 4 37 3 40 3 L66 3 C70 3 73 5 75 8 L82 17 C92 18 96 22 96 28 L96 32 L6 32 Z" fill={body} />
      <path d="M36 8 L64 8 L72 17 L30 17 Z" fill="#bfe3f2" />
      <rect x={49} y={8} width={2.4} height={9} fill={body} />
      <rect x={6} y={24} width={90} height={3} fill={roof} />
      <circle cx={26} cy={33} r={8} fill="#22254a" />
      <circle cx={76} cy={33} r={8} fill="#22254a" />
      <circle cx={26} cy={33} r={3} fill="#9aa3b8" />
      <circle cx={76} cy={33} r={3} fill="#9aa3b8" />
      <rect x={90} y={20} width={6} height={4} rx={1} fill="#ffe7a8" />
    </svg>
  );
}

function StreetFurniture({ geo }: { geo: SceneGeo }) {
  const { w, U, S, cx } = geo;
  const lampH = clamp(U * 0.62, 140, 230);
  const lampX = cx - Math.max(S * 1.4, w * 0.27);
  const treeX = cx + Math.max(S * 1.1, w * 0.2);
  const treeS = clamp(S * 1.25, 70, 130);
  const hyd = S * 0.32;
  return (
    <>
      {/* street lamp */}
      <svg style={box(geo, lampX - 30, 0, 60, lampH)} width={60} height={lampH} viewBox={`0 0 60 ${lampH}`} aria-hidden>
        <rect x={27} y={20} width={5} height={lampH - 20} fill="#2b2f5a" />
        <rect x={23} y={lampH - 10} width={13} height={10} fill="#2b2f5a" />
        <path d={`M29 22 C29 10 36 6 44 6 L44 10 C38 10 33 13 33 22 Z`} fill="#2b2f5a" />
        <path d="M38 8 L52 8 L50 16 L40 16 Z" fill="#2b2f5a" />
        <ellipse cx={45} cy={17} rx={5} ry={2} fill="#ffe7a8" />
      </svg>
      <div className="as-glow-static" style={box(geo, lampX - 30, lampH - 60, 90, 90, { background: 'radial-gradient(closest-side, rgba(255,226,160,0.55), rgba(255,226,160,0))' })} />

      {/* tree in planter */}
      <svg style={box(geo, treeX - treeS / 2, 0, treeS, treeS * 1.5)} width={treeS} height={treeS * 1.5} viewBox="0 0 60 90" aria-hidden>
        <rect x={27} y={44} width={6} height={36} fill="#5a4054" />
        <circle cx={30} cy={30} r={22} fill="#3f7d63" />
        <circle cx={18} cy={38} r={14} fill="#4c9172" />
        <circle cx={42} cy={36} r={15} fill="#468a6b" />
        <circle cx={30} cy={20} r={13} fill="#58a07e" />
        <circle cx={24} cy={16} r={5} fill="#6db08e" />
        <rect x={14} y={76} width={32} height={14} fill="#c8674f" />
        <rect x={12} y={74} width={36} height={4} fill="#a8463b" />
      </svg>

      {/* hydrant */}
      <svg style={box(geo, treeX - treeS * 0.9, 0, hyd, hyd * 1.6)} width={hyd} height={hyd * 1.6} viewBox="0 0 20 32" aria-hidden>
        <rect x={4} y={8} width={12} height={22} rx={2} fill="#e46f5b" />
        <path d="M4 9 C4 3 16 3 16 9 Z" fill="#c45646" />
        <rect x={0} y={14} width={20} height={5} rx={2} fill="#c45646" />
        <rect x={2} y={29} width={16} height={3} fill="#a8463b" />
      </svg>

      {/* bench */}
      <svg style={box(geo, lampX + 26, 0, S * 1.1, S * 0.48)} width={S * 1.1} height={S * 0.48} viewBox="0 0 60 26" aria-hidden>
        <rect x={0} y={4} width={60} height={4} rx={1} fill="#8a5a3c" />
        <rect x={0} y={11} width={60} height={4} rx={1} fill="#8a5a3c" />
        <rect x={0} y={16} width={60} height={3} fill="#6b4530" />
        <rect x={5} y={4} width={3} height={22} fill="#2b2f5a" />
        <rect x={52} y={4} width={3} height={22} fill="#2b2f5a" />
      </svg>
    </>
  );
}

function TrafficLight({ geo, x }: { geo: SceneGeo; x: number }) {
  const ph = clamp(geo.U * 0.5, 110, 190);
  return (
    <div style={box(geo, x, -26, 26, ph)}>
      <div style={{ position: 'absolute', left: 11, bottom: 0, width: 4, height: ph - 50, background: '#2b2f5a' }} />
      <div style={{ position: 'absolute', left: 2, top: 0, width: 22, height: 54, borderRadius: 5, background: '#2b2f5a' }} />
      {(['#ff6b5b', '#ffc24a', '#58d39a'] as const).map((c, i) => (
        <div key={c} className={`as-amb as-signal as-signal-${i}`} style={{ position: 'absolute', left: 7, top: 5 + i * 16, width: 12, height: 12, borderRadius: 6, background: c }} />
      ))}
    </div>
  );
}

function Pigeon({ x, s, delay, flip }: { x: number; s: number; delay: number; flip?: boolean }) {
  return (
    <div style={{ position: 'absolute', left: x, bottom: 0, width: s, height: s * 0.7, transform: flip ? 'scaleX(-1)' : undefined }}>
      <svg className="as-amb as-peck" style={{ animationDelay: `${delay}s` }} width={s} height={s * 0.7} viewBox="0 0 20 14" aria-hidden>
        <path d="M3 8 C3 4.5 7 3.5 11 4.5 L14 2 C16.5 1.5 18 3 17.5 4.5 L19.5 5.2 L17.4 5.8 C17 8 15 11 10 11 L6 11 C4 11 3 10 3 8 Z" fill="#7d84a6" />
        <path d="M5 7 C7 5.5 11 5.5 13 7.5 C11 9 7 9 5 7 Z" fill="#646b8f" />
        <circle cx={15.6} cy={3.8} r={0.8} fill="#22254a" />
        <rect x={9} y={11} width={1} height={3} fill="#e46f5b" />
        <rect x={11.5} y={11} width={1} height={3} fill="#e46f5b" />
      </svg>
    </div>
  );
}

export function GroundZone() {
  const { geo } = useScene();
  const on = useVisible(1, -(geo.h - geo.baseY) - 20, geo.U * 0.8);
  if (!on) return null;
  const { w, h, baseY, S, cx } = geo;
  const below = h - baseY + 30;
  const walk = 22; // back sidewalk depth
  const curb = 6;
  const road = Math.max(below * 0.55, 70);
  const ph = S * 1.25;
  return (
    <Layer p={1} z={101}>
      {/* street surface */}
      <svg style={box(geo, 0, -below, w, below)} width={w} height={below} viewBox={`0 0 ${w} ${below}`} preserveAspectRatio="none" aria-hidden>
        <rect x={0} y={0} width={w} height={walk} fill="#b7b2c8" />
        <rect x={0} y={0} width={w} height={3} fill="#cfcadc" />
        {Array.from({ length: Math.ceil(w / 46) }, (_, i) => (
          <rect key={i} x={i * 46} y={3} width={1.5} height={walk - 3} fill="#a29db7" />
        ))}
        <rect x={0} y={walk} width={w} height={curb} fill="#8e89a6" />
        <rect x={0} y={walk + curb} width={w} height={road} fill="#474a6c" />
        {Array.from({ length: Math.ceil(w / 60) + 1 }, (_, i) => (
          <rect key={i} x={i * 60 + 8} y={walk + curb + road * 0.5 - 2} width={30} height={4} rx={1} fill="#e8dcc0" opacity={0.75} />
        ))}
        {Array.from({ length: 7 }, (_, i) => (
          <rect key={`z${i}`} x={cx - 3.5 * 18 + i * 18 + 4} y={walk + curb + 6} width={10} height={road - 12} fill="#e8e3d6" opacity={0.85} />
        ))}
        <rect x={0} y={walk + curb + road} width={w} height={6} fill="#8e89a6" />
        <rect x={0} y={walk + curb + road + 6} width={w} height={below} fill="#a6a1ba" />
      </svg>

      <StreetFurniture geo={geo} />
      <TrafficLight geo={geo} x={Math.min(w - 40, cx + w * 0.42)} />

      {/* the sprite's shadow on the pavement */}
      <div className="as-shadow" style={box(geo, cx - S * 0.45, -S * 0.08, S * 0.9, S * 0.16)} />

      {/* pedestrians on the back sidewalk */}
      <div className="as-amb as-cross" style={box(geo, w * 0.15, 1, ph * 0.42, ph, crossVars(-w * 0.15 - 60, w * 0.85 + 60, 21, -4))}>
        <Walker h={ph} coat="#2f8f8b" legs="#2b2f5a" hair="#3a2f2a" />
      </div>
      <div className="as-amb as-cross" style={box(geo, w * 0.7, 1, ph, ph * 0.95, crossVars(w * 0.3 + 60, -w * 0.7 - 120, 27, -11))}>
        <div style={{ transform: 'scaleX(-1)' }}>
          <Walker h={ph * 0.95} coat="#7a5ba8" legs="#2b2f5a" hair="#c98a52" dog />
        </div>
      </div>
      <div className="as-amb as-cross" style={box(geo, w * 0.4, 1, ph * 0.42, ph * 1.04, crossVars(-w * 0.4 - 60, w * 0.6 + 60, 33, -20))}>
        <Walker h={ph * 1.04} coat="#e0a43a" legs="#3d4b7a" hair="#22254a" />
      </div>

      {/* traffic */}
      <div className="as-amb as-cross" style={box(geo, w * 0.1, -(walk + curb + road * 0.42), S * 1.7, S * 0.72, crossVars(-w * 0.1 - S * 2, w * 0.9 + S, 7.5, -2))}>
        <Car w={S * 1.7} body="#2f8f8b" roof="#257471" />
      </div>
      <div className="as-amb as-cross" style={box(geo, w * 0.6, -(walk + curb + road * 0.9), S * 1.9, S * 0.8, crossVars(w * 0.4 + S, -w * 0.6 - S * 2.2, 9.5, -6))}>
        <div style={{ transform: 'scaleX(-1)' }}>
          <Car w={S * 1.9} body="#e0a43a" roof="#c48b28" />
        </div>
      </div>

      {/* pigeons */}
      <div style={box(geo, cx + S * 0.65, 0, S * 1.2, S * 0.3)}>
        <Pigeon x={0} s={S * 0.3} delay={0} />
        <Pigeon x={S * 0.42} s={S * 0.27} delay={-0.7} flip />
      </div>
    </Layer>
  );
}
