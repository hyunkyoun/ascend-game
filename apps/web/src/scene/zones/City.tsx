import { memo, useMemo, type CSSProperties, type ReactElement } from 'react';
import { box, type SceneGeo } from '../geometry.ts';
import { Layer, useScene, useVisible, useVisibleIds, type VisItem } from '../Layer.tsx';
import { Rng } from '../rng.ts';
import { getCity, type Bld, type CityLayer, type Life } from './cityGen.ts';
import { Bird, Helicopter } from './props.tsx';

interface Tone {
  body: string;
  side: string;
  win: string;
  glass: string;
  lit: string;
  rim: string;
  roof: string;
  base: string;
}

const NEAR: Tone = { body: '#353d6e', side: '#29305e', win: '#48528d', glass: '#4f5b9a', lit: '#ffc86a', rim: '#5a65a3', roof: '#232954', base: '#29305e' };
const MID: Tone = { body: '#5e6ba4', side: '#525e96', win: '#7280b8', glass: '#7886bf', lit: '#ffd892', rim: '#7d8bc2', roof: '#4c5890', base: '#525e96' };
const FAR: Tone = { body: '#8b9cc8', side: '#8092bf', win: '#9eafd8', glass: '#a4b4db', lit: '#fbe6b3', rim: '#a3b3da', roof: '#7c8dbb', base: '#8092bf' };
const HORIZON = '#aabbdd';

const NEAR_TONES: Tone[] = [
  NEAR,
  { ...NEAR, body: '#3e396b', side: '#312c5c', win: '#524c89', glass: '#595397', rim: '#6159a0' },
  { ...NEAR, body: '#2f446f', side: '#263961', win: '#3f598d', glass: '#466299', rim: '#506ba3' },
];
const MID_TONES: Tone[] = [
  MID,
  { ...MID, body: '#6966a5', side: '#5c5996', win: '#7e7bb8', glass: '#8481bf', rim: '#8683c1' },
  { ...MID, body: '#5775a5', side: '#4c6997', win: '#6c8ab9', glass: '#7491c0', rim: '#7794c3' },
];
const FAR_TONES: Tone[] = [FAR];

const AWNINGS: [string, string][] = [
  ['#2f8f8b', '#e7eee4'],
  ['#e46f5b', '#f6e6d6'],
  ['#e0a43a', '#fbf0d8'],
  ['#7a5ba8', '#eee5f6'],
];

const BuildingSvg = memo(function BuildingSvg({ b, tone, ext, geo, near }: { b: Bld; tone: Tone; ext: number; geo: SceneGeo; near: boolean }) {
  const R = b.roofH;
  const W = b.w;
  const H = R + b.h + ext;
  const yTop = R;
  const yBase = R + b.h;
  const g = b.grid;
  const rng = new Rng(b.seed);
  const pid = `${useScene().uid}-w-${b.id}`;
  const flip = b.seed % 2 === 0;
  const slantDrop = W * 0.2;

  // body
  let body: ReactElement;
  let shade: ReactElement;
  if (b.roof === 'setback') {
    const sh = b.h * 0.3;
    body = (
      <>
        <rect x={0} y={yTop + sh} width={W} height={H - yTop - sh} fill={tone.body} />
        <rect x={W * 0.14} y={yTop} width={W * 0.72} height={sh + 1} fill={tone.body} />
      </>
    );
    shade = (
      <>
        <rect x={W * 0.82} y={yTop + sh} width={W * 0.18} height={H - yTop - sh} fill={tone.side} />
        <rect x={W * 0.73} y={yTop} width={W * 0.13} height={sh + 1} fill={tone.side} />
      </>
    );
  } else if (b.roof === 'slant') {
    const yl = flip ? yTop : yTop + slantDrop;
    const yr = flip ? yTop + slantDrop : yTop;
    const yAt = (x: number) => yl + ((yr - yl) * x) / W;
    body = <polygon points={`0,${yl} ${W},${yr} ${W},${H} 0,${H}`} fill={tone.body} />;
    shade = <polygon points={`${W * 0.82},${yAt(W * 0.82)} ${W},${yr} ${W},${H} ${W * 0.82},${H}`} fill={tone.side} />;
  } else {
    body = <rect x={0} y={yTop} width={W} height={H - yTop} fill={tone.body} />;
    shade = <rect x={W * 0.82} y={yTop} width={W * 0.18} height={H - yTop} fill={tone.side} />;
  }

  // windows
  const winX = b.mx;
  const winY = yBase - g.floor - b.rows * g.rowH;
  const lit: ReactElement[] = [];
  const litChance = near ? 0.07 : 0.1;
  for (let r = 0; r < b.rows; r++) {
    for (let c = 0; c < b.cols; c++) {
      if (rng.next() < litChance) {
        lit.push(
          <rect
            key={`${r}-${c}`}
            x={b.mx + c * g.colW + (g.colW - g.winW) / 2}
            y={yBase - g.floor - r * g.rowH - (g.rowH - g.winH) / 2 - g.winH}
            width={g.winW}
            height={g.winH}
            fill={tone.lit}
          />,
        );
      }
    }
  }

  let upper: ReactElement | null = null;
  if (b.roof === 'setback') {
    const uw = W * 0.72;
    const ucols = Math.max(1, Math.floor((uw - 8) / g.colW));
    const umx = W * 0.14 + (uw - ucols * g.colW) / 2;
    const urows = Math.max(0, Math.floor((b.h * 0.3 - g.rowH * 0.6) / g.rowH));
    upper = (
      <>
        <defs>
          <pattern id={`${pid}u`} patternUnits="userSpaceOnUse" x={umx} y={yTop + b.h * 0.3} width={g.colW} height={g.rowH}>
            <rect x={(g.colW - g.winW) / 2} y={(g.rowH - g.winH) / 2} width={g.winW} height={g.winH} fill={b.glass ? tone.glass : tone.win} />
          </pattern>
        </defs>
        <rect x={umx} y={yTop + b.h * 0.3 - urows * g.rowH} width={ucols * g.colW} height={urows * g.rowH} fill={`url(#${pid}u)`} />
      </>
    );
  }

  const aw = AWNINGS[b.awning % AWNINGS.length]!;

  return (
    <svg className="as-bld" style={box(geo, b.x, -ext, W, H)} width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden>
      <defs>
        {b.glass ? (
          <pattern id={pid} patternUnits="userSpaceOnUse" x={winX} y={yBase - g.floor} width={g.colW} height={g.rowH}>
            <rect width={g.colW} height={g.rowH} fill={tone.glass} />
            <rect width={1.6} height={g.rowH} fill={tone.side} />
            <rect width={g.colW} height={1.6} fill={tone.side} />
          </pattern>
        ) : (
          <pattern id={pid} patternUnits="userSpaceOnUse" x={winX} y={yBase - g.floor} width={g.colW} height={g.rowH}>
            <rect x={(g.colW - g.winW) / 2} y={(g.rowH - g.winH) / 2} width={g.winW} height={g.winH} fill={tone.win} />
          </pattern>
        )}
        {b.shop && (
          <pattern id={`${pid}a`} patternUnits="userSpaceOnUse" width={14} height={10}>
            <rect width={7} height={10} fill={aw[0]} />
            <rect x={7} width={7} height={10} fill={aw[1]} />
          </pattern>
        )}
      </defs>

      {/* roof furniture */}
      {b.roof === 'spire' && (
        <>
          <rect x={W * 0.3} y={yTop - R * 0.16} width={W * 0.4} height={R * 0.16 + 1} fill={tone.body} />
          <polygon points={`${W * 0.38},${yTop - R * 0.16} ${W / 2},0 ${W * 0.62},${yTop - R * 0.16}`} fill={tone.body} />
          <polygon points={`${W / 2},0 ${W * 0.62},${yTop - R * 0.16} ${W * 0.55},${yTop - R * 0.16}`} fill={tone.side} />
        </>
      )}
      {b.roof === 'antenna' && (
        <>
          <rect x={W * 0.32} y={yTop - R * 0.14} width={W * 0.36} height={R * 0.14 + 1} fill={tone.roof} />
          <rect x={W / 2 - 1.5} y={3} width={3} height={yTop - R * 0.14} fill={tone.roof} />
          <rect x={W / 2 - 8} y={R * 0.38} width={16} height={2} fill={tone.roof} />
          <rect x={W / 2 - 5} y={R * 0.2} width={10} height={2} fill={tone.roof} />
        </>
      )}
      {b.roof === 'tank' && (
        <>
          <rect x={W * 0.56} y={yTop - R * 0.38} width={2} height={R * 0.38} fill={tone.roof} />
          <rect x={W * 0.78} y={yTop - R * 0.38} width={2} height={R * 0.38} fill={tone.roof} />
          <rect x={W * 0.53} y={yTop - R * 0.84} width={W * 0.3} height={R * 0.48} rx={2} fill={near ? '#6c4f62' : tone.roof} />
          <polygon points={`${W * 0.52},${yTop - R * 0.83} ${W * 0.68},${yTop - R} ${W * 0.84},${yTop - R * 0.83}`} fill={near ? '#5a4054' : tone.roof} />
          <rect x={W * 0.53} y={yTop - R * 0.66} width={W * 0.3} height={1.5} fill={near ? '#5a4054' : tone.side} />
          <rect x={W * 0.08} y={yTop - 8} width={W * 0.22} height={9} fill={tone.roof} />
        </>
      )}
      {b.roof === 'crown' && (
        <>
          <rect x={W * 0.1} y={yTop - R * 0.4} width={W * 0.8} height={R * 0.4 + 1} fill={tone.body} />
          <rect x={W * 0.24} y={yTop - R * 0.72} width={W * 0.52} height={R * 0.32 + 1} fill={tone.body} />
          <rect x={W * 0.38} y={yTop - R} width={W * 0.24} height={R * 0.28 + 1} fill={tone.body} />
          <rect x={W * 0.1} y={yTop - R * 0.4} width={W * 0.8} height={2} fill={tone.rim} />
          <rect x={W * 0.24} y={yTop - R * 0.72} width={W * 0.52} height={2} fill={tone.rim} />
          <rect x={W * 0.74} y={yTop - R * 0.4} width={W * 0.16} height={R * 0.4} fill={tone.side} />
        </>
      )}
      {b.roof === 'garden' && (
        <>
          <rect x={W * 0.1} y={yTop - 7} width={W * 0.8} height={8} fill={tone.roof} />
          <circle cx={W * 0.24} cy={yTop - R * 0.62} r={R * 0.38} fill={near ? '#3f7d63' : '#6c9a9a'} />
          <circle cx={W * 0.46} cy={yTop - R * 0.78} r={R * 0.46} fill={near ? '#4c9172' : '#76a5a3'} />
          <circle cx={W * 0.7} cy={yTop - R * 0.55} r={R * 0.34} fill={near ? '#3f7d63' : '#6c9a9a'} />
        </>
      )}
      {b.roof === 'billboard' && (
        <>
          <rect x={W * 0.25} y={R * 0.6} width={3} height={R * 0.4} fill={tone.roof} />
          <rect x={W * 0.72} y={R * 0.6} width={3} height={R * 0.4} fill={tone.roof} />
          <rect x={W * 0.1} y={2} width={W * 0.8} height={R * 0.6} rx={2} fill="#f3e7d2" />
          <circle cx={W * 0.32} cy={2 + R * 0.3} r={R * 0.17} fill="#e46f5b" />
          <rect x={W * 0.1} y={2 + R * 0.42} width={W * 0.8} height={R * 0.18} fill="#2f8f8b" />
          <rect x={W * 0.52} y={2 + R * 0.16} width={W * 0.28} height={R * 0.07} fill="#353d6e" />
          <rect x={W * 0.52} y={2 + R * 0.28} width={W * 0.2} height={R * 0.05} fill="#353d6e" />
        </>
      )}

      {body}
      {shade}
      <rect x={winX} y={winY} width={b.cols * g.colW} height={b.rows * g.rowH} fill={`url(#${pid})`} />
      {upper}
      {b.glass && (
        <polygon
          points={`${W * 0.15},${winY + b.rows * g.rowH * 0.1} ${W * 0.45},${winY} ${W * 0.62},${winY} ${W * 0.15},${winY + b.rows * g.rowH * 0.32}`}
          fill="#ffffff"
          opacity={0.1}
        />
      )}
      {lit}
      <rect x={0} y={yTop} width={2} height={H - yTop} fill={tone.rim} />

      {b.shop && (
        <>
          <rect x={0} y={yBase - g.floor} width={W} height={g.floor} fill={tone.side} />
          <rect x={W * 0.08} y={yBase - g.floor * 0.7} width={W * 0.84} height={g.floor * 0.7} fill="#ffe3a8" />
          <rect x={W * 0.08} y={yBase - g.floor * 0.7} width={W * 0.84} height={g.floor * 0.12} fill="#f6c97f" />
          <rect x={W * 0.36} y={yBase - g.floor * 0.7} width={2} height={g.floor * 0.7} fill={tone.side} />
          <rect x={W * 0.64} y={yBase - g.floor * 0.7} width={W * 0.16} height={g.floor * 0.7} fill={tone.roof} />
          <polygon
            points={`${W * 0.04},${yBase - g.floor * 0.86} ${W * 0.96},${yBase - g.floor * 0.86} ${W},${yBase - g.floor * 0.6} 0,${yBase - g.floor * 0.6}`}
            fill={`url(#${pid}a)`}
          />
          <rect x={0} y={yBase - g.floor * 0.6} width={W} height={2.5} fill={aw[0]} />
        </>
      )}
    </svg>
  );
});

function Figure({ color = '#262850', w = 10, h = 16 }: { color?: string; w?: number; h?: number }) {
  return (
    <svg width={w} height={h} viewBox="0 0 10 16" aria-hidden>
      <circle cx={5} cy={3.6} r={3} fill={color} />
      <path d="M0.6 16 C0.6 9.5 2.2 7.6 5 7.6 C7.8 7.6 9.4 9.5 9.4 16 Z" fill={color} />
    </svg>
  );
}

const ROOM_TONES = ['#ffd27f', '#ffbf86', '#fbe2a2'];

function LifeItem({ l, geo, tone }: { l: Life; geo: SceneGeo; tone: Tone }) {
  switch (l.kind) {
    case 'flicker':
      return (
        <div
          className="as-amb as-flicker"
          style={box(geo, l.x, l.y, l.w, l.h, {
            background: l.warm ? tone.lit : '#bfe0ff',
            animationDuration: `${(l.dur * 3).toFixed(2)}s`, // keyframes hold 3 cycles
            animationDelay: `${l.delay}s`,
          })}
        />
      );
    case 'pacer': {
      const fh = l.h * 0.86;
      return (
        <div className="as-room" style={box(geo, l.x, l.y, l.w, l.h, { background: ROOM_TONES[l.tone] })}>
          <div
            className="as-amb as-pace"
            style={{ ['--dx' as string]: `${l.w - fh * 0.6}px`, animationDuration: `${l.dur}s`, animationDelay: `${l.delay}s`, bottom: 0, left: 0 } as CSSProperties}
          >
            <Figure w={fh * 0.62} h={fh} />
          </div>
        </div>
      );
    }
    case 'party': {
      const fh = l.h * 0.8;
      return (
        <div className="as-room" style={box(geo, l.x, l.y, l.w, l.h, { background: '#ffb877' })}>
          <div className="as-amb as-party-light" style={{ position: 'absolute', inset: 0, background: '#d65ac6' }} />
          <div className="as-amb as-party-light as-party-light-b" style={{ position: 'absolute', inset: 0, background: '#4fc3c9' }} />
          <svg style={{ position: 'absolute', left: 0, top: 0 }} width={l.w} height={l.h * 0.4} viewBox={`0 0 ${l.w} 8`} preserveAspectRatio="none" aria-hidden>
            <path d={`M0 0 Q ${l.w / 4} 6 ${l.w / 2} 1 Q ${(l.w * 3) / 4} 6 ${l.w} 0`} stroke="#3a2f5c" strokeWidth={0.8} fill="none" />
            {[0.12, 0.3, 0.5, 0.7, 0.88].map((t, i) => (
              <polygon key={t} points={`${l.w * t - 2},2.5 ${l.w * t + 2},2.5 ${l.w * t},7`} fill={['#e46f5b', '#2f8f8b', '#f3e7d2', '#e0a43a', '#7a5ba8'][i]} />
            ))}
          </svg>
          {[0.08, 0.38, 0.66].map((t, i) => (
            <div key={t} className="as-amb as-party-bob" style={{ position: 'absolute', bottom: -1, left: l.w * t, animationDelay: `${-i * 0.23}s` }}>
              <Figure w={fh * 0.62} h={fh} color="#2a2350" />
            </div>
          ))}
        </div>
      );
    }
    case 'washer': {
      const ch = l.top - l.y + 6; // container from gondola to roof
      const gh = 26;
      return (
        <div className="as-washer-clip" style={box(geo, l.x, l.y - 30, l.w, ch + 30)}>
          <div className="as-amb as-washer" style={{ position: 'absolute', left: 0, bottom: 30, width: l.w, height: gh }}>
            <div style={{ position: 'absolute', left: 6, bottom: gh - 4, width: 1.5, height: ch + 60, background: '#20244a' }} />
            <div style={{ position: 'absolute', right: 6, bottom: gh - 4, width: 1.5, height: ch + 60, background: '#20244a' }} />
            <svg width={l.w} height={gh} viewBox={`0 0 ${l.w} ${gh}`} style={{ position: 'absolute', left: 0, bottom: 0 }} aria-hidden>
              <rect x={2} y={4} width={l.w - 4} height={2} fill="#e0a43a" />
              <rect x={2} y={4} width={2} height={14} fill="#e0a43a" />
              <rect x={l.w - 4} y={4} width={2} height={14} fill="#e0a43a" />
              <rect x={0} y={18} width={l.w} height={6} rx={1} fill="#e46f5b" />
              <rect x={0} y={22} width={l.w} height={2} fill="#a8463b" />
            </svg>
            <div style={{ position: 'absolute', left: l.w * 0.34, bottom: 6 }}>
              <svg width={14} height={22} viewBox="0 0 14 22" aria-hidden>
                <circle cx={7} cy={4} r={3.2} fill="#f2c9a0" />
                <rect x={3.6} y={0.4} width={6.8} height={2.6} rx={1.3} fill="#e0a43a" />
                <path d="M2.5 22 C2.5 12 4 9 7 9 C10 9 11.5 12 11.5 22 Z" fill="#2f8f8b" />
              </svg>
              <div className="as-amb as-wipe" style={{ position: 'absolute', left: 9, top: 9, width: 14, height: 3, background: '#2f8f8b', borderRadius: 2 }}>
                <div style={{ position: 'absolute', right: -2, top: -4, width: 3, height: 10, background: '#cfd7e6', borderRadius: 1 }} />
              </div>
            </div>
          </div>
        </div>
      );
    }
    case 'balcony': {
      const w = l.w;
      const hh = w * 0.62;
      const left = l.side === 'l' ? l.x - w * 0.82 : l.x;
      return (
        <div style={box(geo, left, l.y, w, hh)}>
          <svg width={w} height={hh} viewBox="0 0 100 62" style={{ position: 'absolute', inset: 0 }} aria-hidden>
            {/* figure with watering can */}
            <circle cx={62} cy={22} r={5.5} fill="#f2c9a0" />
            <path d="M58 16.5 Q62 12 67 16.5 Q66 18 62 18 Q58 18 58 16.5 Z" fill="#3a2f5c" />
            <path d="M54.5 50 C54.5 34 57 28.5 62 28.5 C67 28.5 69.5 34 69.5 50 Z" fill="#e46f5b" />
            <rect x={44} y={33} width={14} height={3} rx={1.5} fill="#e46f5b" transform="rotate(-12 58 34)" />
            <path d="M36 34 L46 34 L47 42 L35 42 Z" fill="#2f8f8b" />
            <path d="M36 35 L27 30" stroke="#2f8f8b" strokeWidth={2.2} strokeLinecap="round" />
            {/* pots */}
            <rect x={6} y={40} width={12} height={10} fill="#c8674f" />
            <rect x={20} y={42} width={10} height={8} fill="#b85d48" />
            <rect x={78} y={40} width={14} height={10} fill="#c8674f" />
            {/* railing + slab */}
            <rect x={0} y={50} width={100} height={6} fill="#262c58" />
            <rect x={0} y={56} width={100} height={3} fill="#1d2248" />
            <rect x={0} y={30} width={100} height={2} fill="#262c58" />
            {[8, 22, 36, 50, 64, 78, 92].map((x) => (
              <rect key={x} x={x} y={30} width={1.6} height={20} fill="#262c58" />
            ))}
          </svg>
          {/* swaying plants */}
          <div className="as-amb as-sway" style={{ position: 'absolute', left: w * 0.03, top: hh * 0.24, width: w * 0.18, height: hh * 0.45 }}>
            <svg width="100%" height="100%" viewBox="0 0 18 28" aria-hidden>
              <path d="M9 28 C9 18 4 14 2 6 C7 9 9 14 9 20 C9 13 12 6 16 2 C16 10 11 16 9 28 Z" fill="#4c9172" />
            </svg>
          </div>
          <div className="as-amb as-sway as-sway-b" style={{ position: 'absolute', left: w * 0.77, top: hh * 0.2, width: w * 0.16, height: hh * 0.48 }}>
            <svg width="100%" height="100%" viewBox="0 0 16 30" aria-hidden>
              <circle cx={8} cy={8} r={6} fill="#3f7d63" />
              <circle cx={4} cy={15} r={4.5} fill="#4c9172" />
              <circle cx={12} cy={16} r={4.5} fill="#4c9172" />
              <circle cx={8} cy={7} r={2} fill="#ef8fa0" />
              <rect x={7.2} y={18} width={1.6} height={12} fill="#3f7d63" />
            </svg>
          </div>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="as-amb as-drip"
              style={{ position: 'absolute', left: w * (0.255 - i * 0.02), top: hh * 0.5, width: 2.5, height: 4, borderRadius: 2, background: '#8fd0f2', animationDelay: `${-i * 0.33}s` }}
            />
          ))}
        </div>
      );
    }
    case 'beacon':
      return <div className="as-amb as-beacon" style={box(geo, l.x - 7, l.y - 7, 14, 14, { animationDelay: `${l.delay}s` })} />;
  }
}

function lifeBounds(l: Life): [number, number] {
  switch (l.kind) {
    case 'washer':
      return [l.y - 30, l.top];
    case 'balcony':
      return [l.y, l.y + l.w];
    case 'beacon':
      return [l.y - 7, l.y + 7];
    default:
      return [l.y, l.y + l.h];
  }
}

function CityRow({ layer, tones, near }: { layer: CityLayer; tones: Tone[]; near: boolean }) {
  const { geo } = useScene();
  const items = useMemo<VisItem[]>(
    () => [
      ...layer.buildings.map((b) => ({ id: b.id, p: layer.p, bottom: -layer.ext, top: b.h + b.roofH })),
      ...layer.life.map((l) => {
        const [lo, hi] = lifeBounds(l);
        return { id: l.id, p: layer.p, bottom: lo, top: hi, margin: geo.h * 0.25 };
      }),
    ],
    [layer, geo.h],
  );
  const vis = useVisibleIds(items);
  const blds = layer.buildings.filter((b) => vis.has(b.id));
  if (blds.length === 0) return null;
  const life = layer.life.filter((l) => vis.has(l.id));
  return (
    <Layer p={layer.p}>
      {blds.map((b) => (
        <BuildingSvg key={b.id} b={b} tone={tones[b.seed % tones.length]!} ext={layer.ext} geo={geo} near={near} />
      ))}
      {life.map((l) => (
        <LifeItem key={l.id} l={l} geo={geo} tone={tones[0]!} />
      ))}
    </Layer>
  );
}

function Horizon() {
  const { geo } = useScene();
  const city = getCity(geo);
  const p = 0.15;
  const on = useVisible(p, -geo.h * 3, city.horizon.top);
  if (!on) return null;
  const top = city.horizon.top + 4;
  return (
    <Layer p={p}>
      <svg style={box(geo, 0, -4, geo.w, top + 4)} width={geo.w} height={top + 4} viewBox={`0 ${-top} ${geo.w} ${top + 4}`} aria-hidden>
        <path d={city.horizon.path} fill={HORIZON} />
      </svg>
      <div style={box(geo, 0, -geo.h * 3, geo.w, geo.h * 3, { background: HORIZON })} />
    </Layer>
  );
}

interface Flock {
  id: string;
  p: number;
  alt: number;
  n: number;
  x: number;
  dur: number;
  size: number;
  dir: 1 | -1;
}

/** Skyscraper-zone sky traffic: a helicopter and some birds. */
function CitySky() {
  const { geo } = useScene();
  const { w, U } = geo;
  const heliP = 0.8;
  const heliY = 5.4 * U * heliP;
  const flocks = useMemo<Flock[]>(
    () => [
      { id: 'f0', p: 1.15, alt: 2.7, n: 3, x: w * 0.3, dur: 19, size: 18, dir: 1 },
      { id: 'f1', p: 0.7, alt: 6.4, n: 4, x: w * 0.55, dur: 30, size: 12, dir: -1 },
      { id: 'f2', p: 0.45, alt: 1.6, n: 3, x: w * 0.7, dur: 38, size: 8, dir: 1 },
    ],
    [w],
  );
  const vItems = useMemo<VisItem[]>(
    () => [
      { id: 'heli', p: heliP, bottom: heliY - 40, top: heliY + 40, margin: geo.h * 0.2 },
      ...flocks.map((f) => ({ id: f.id, p: f.p, bottom: f.alt * U * f.p - 30, top: f.alt * U * f.p + 60, margin: geo.h * 0.2 })),
    ],
    [flocks, heliY, U, geo.h],
  );
  const vis = useVisibleIds(vItems);
  const items: ReactElement[] = [];
  if (vis.has('heli')) {
    const hw = Math.min(geo.span * 0.2, 110);
    const x = w * 0.6;
    items.push(
      <Layer key="heli" p={heliP}>
        <div className="as-amb as-cross" style={box(geo, x, heliY, hw, hw * 0.5, { ['--from' as string]: `${-x - hw - 40}px`, ['--to' as string]: `${w - x + 40}px`, animationDuration: '24s' } as CSSProperties)}>
          <Helicopter w={hw} />
        </div>
      </Layer>,
    );
  }
  flocks.forEach((f, fi) => {
    if (!vis.has(f.id)) return;
    const y = f.alt * U * f.p;
    const from = f.dir === 1 ? -f.x - 120 : w - f.x + 120;
    const to = f.dir === 1 ? w - f.x + 120 : -f.x - 120;
    items.push(
      <Layer key={f.id} p={f.p}>
        <div className="as-amb as-cross" style={box(geo, f.x, y, f.size * 5, f.size * 3, { ['--from' as string]: `${from}px`, ['--to' as string]: `${to}px`, animationDuration: `${f.dur}s`, animationDelay: `${-fi * 7}s` } as CSSProperties)}>
          {Array.from({ length: f.n }, (_, i) => (
            <Bird key={i} size={f.size * (1 - i * 0.08)} x={i * f.size * 1.3} y={(i % 2) * f.size * 0.9 + i * 2} delay={-i * 0.21} flip={f.dir === -1} />
          ))}
        </div>
      </Layer>,
    );
  });
  return <>{items}</>;
}

export function CityZone() {
  const { geo } = useScene();
  const city = getCity(geo);
  return (
    <>
      <Horizon />
      <CityRow layer={city.far} tones={FAR_TONES} near={false} />
      <CityRow layer={city.mid} tones={MID_TONES} near={false} />
      <CitySky />
      <CityRow layer={city.near} tones={NEAR_TONES} near />
    </>
  );
}
