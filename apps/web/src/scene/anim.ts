/**
 * Tiny Web Animations helper for the scene's one-shot reactions.
 *
 * It replaces framer-motion's hybrid `animate()` (about 70 kB minified), which the scene
 * only used for short keyframe tweens of opacity / translate / scale / rotate that always
 * settle back to the element's resting CSS. Values use the same shape as framer's
 * (arrays spaced evenly, or placed by `times`), and easing applies per segment.
 * Animations run on the compositor where the browser allows it.
 */

export type Ease = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';

export interface TweenValues {
  opacity?: number[];
  x?: number[];
  y?: number[];
  scale?: number[];
  scaleX?: number[];
  scaleY?: number[];
  rotate?: number[];
}

export interface TweenOptions {
  /** seconds */
  duration: number;
  /** seconds */
  delay?: number;
  ease?: Ease;
  /** keyframe offsets 0..1, shared by every value with that many keyframes */
  times?: number[];
}

const EASING: Record<Ease, string> = {
  linear: 'linear',
  easeIn: 'cubic-bezier(0.42, 0, 1, 1)',
  easeOut: 'cubic-bezier(0, 0, 0.58, 1)',
  easeInOut: 'cubic-bezier(0.42, 0, 0.58, 1)',
};

const DEFAULTS: Required<Omit<TweenValues, 'opacity'>> & { opacity: number[] } = {
  opacity: [1],
  x: [0],
  y: [0],
  scale: [1],
  scaleX: [1],
  scaleY: [1],
  rotate: [0],
};

const running = new WeakMap<Element, Animation>();

function offsetsFor(n: number, times?: number[]): number[] {
  if (times && times.length === n) return times;
  return Array.from({ length: n }, (_, i) => (n === 1 ? 0 : i / (n - 1)));
}

/** Value of a keyframe track at offset t (linear between its own keyframes). */
function sample(values: number[], offsets: number[], t: number): number {
  if (values.length === 1) return values[0]!;
  for (let i = 1; i < values.length; i++) {
    const o1 = offsets[i]!;
    if (t <= o1 + 1e-9) {
      const o0 = offsets[i - 1]!;
      const u = o1 === o0 ? 1 : (t - o0) / (o1 - o0);
      return values[i - 1]! + (values[i]! - values[i - 1]!) * u;
    }
  }
  return values[values.length - 1]!;
}

/**
 * Play a one-shot tween on `el`. Any tween still running on the same element is
 * cancelled first, as framer does. Returns the Animation, or null if unsupported.
 */
export function tween(el: Element | null | undefined, values: TweenValues, opts: TweenOptions): Animation | null {
  if (!el || typeof (el as HTMLElement).animate !== 'function') return null;
  const tracks = Object.entries(values).filter(([, v]) => Array.isArray(v) && v.length > 0) as [keyof TweenValues, number[]][];
  if (!tracks.length) return null;

  // union of every track's offsets, so tracks with different keyframe counts line up
  const trackOffsets = new Map<keyof TweenValues, number[]>();
  const all = new Set<number>();
  for (const [k, v] of tracks) {
    const o = offsetsFor(v.length, opts.times);
    trackOffsets.set(k, o);
    for (const x of o) all.add(Math.round(x * 1e4) / 1e4);
  }
  const offsets = [...all].sort((a, b) => a - b);
  const hasTransform = tracks.some(([k]) => k !== 'opacity');
  const hasOpacity = tracks.some(([k]) => k === 'opacity');
  const easing = EASING[opts.ease ?? 'easeInOut'];

  const at = (k: keyof TweenValues, t: number) => {
    const v = values[k];
    return v && v.length ? sample(v, trackOffsets.get(k)!, t) : DEFAULTS[k][0]!;
  };

  const frames: Keyframe[] = offsets.map((t) => {
    const f: Keyframe = { offset: t, easing };
    if (hasOpacity) f.opacity = at('opacity', t);
    if (hasTransform) {
      const s = at('scale', t);
      f.transform = `translate(${at('x', t).toFixed(2)}px, ${at('y', t).toFixed(2)}px) scale(${(s * at('scaleX', t)).toFixed(4)}, ${(s * at('scaleY', t)).toFixed(4)}) rotate(${at('rotate', t).toFixed(2)}deg)`;
    }
    return f;
  });

  running.get(el)?.cancel();
  const anim = (el as HTMLElement).animate(frames, {
    duration: Math.max(1, opts.duration * 1000),
    delay: (opts.delay ?? 0) * 1000,
    fill: 'backwards',
  });
  running.set(el, anim);
  anim.onfinish = () => {
    if (running.get(el) === anim) running.delete(el);
  };
  return anim;
}
