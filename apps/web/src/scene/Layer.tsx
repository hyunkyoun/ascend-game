import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import type { MotionValue } from 'framer-motion';
import { visible, type SceneGeo } from './geometry.ts';

/** Things that change rarely: geometry, motion preference, the camera value itself. */
export interface SceneCtx {
  /** Spring-driven camera altitude. Read in effects only, never during render. */
  cam: MotionValue<number>;
  geo: SceneGeo;
  reduced: boolean;
  /** per-scene prefix for SVG ids, so two scenes can coexist on one page */
  uid: string;
}

export const SceneContext = createContext<SceneCtx | null>(null);

export function useScene(): SceneCtx {
  const ctx = useContext(SceneContext);
  if (!ctx) throw new Error('useScene outside AscentScene');
  return ctx;
}

/** Unique SVG id within this scene. */
export function useSvgId(name: string): string {
  return `${useScene().uid}-${name}`;
}

/**
 * Camera altitude quantised to 1/4 unit, as an external store. Components select
 * a primitive from it (a flag or a key) and only re-render when that value flips.
 */
export interface CamQStore {
  get(): number;
  set(q: number): void;
  subscribe(fn: () => void): () => void;
}

export function createCamQStore(initial: number): CamQStore {
  let value = initial;
  const fns = new Set<() => void>();
  return {
    get: () => value,
    set(q) {
      if (q === value) return;
      value = q;
      fns.forEach((fn) => fn());
    },
    subscribe(fn) {
      fns.add(fn);
      return () => fns.delete(fn);
    },
  };
}

export const CamQContext = createContext<CamQStore | null>(null);

/** Select a primitive from the quantised camera; re-renders only when it changes. */
export function useCamSelect<T extends string | number | boolean>(select: (q: number) => T): T {
  const store = useContext(CamQContext);
  if (!store) throw new Error('useCamSelect outside AscentScene');
  const snap = () => select(store.get());
  return useSyncExternalStore(store.subscribe, snap, snap);
}

export interface VisItem {
  id: string;
  p: number;
  /** layer px above origin */
  bottom: number;
  top: number;
  margin?: number;
}

/** Is this one box near the viewport? */
export function useVisible(p: number, bottom: number, top: number, margin?: number): boolean {
  const { geo } = useScene();
  return useCamSelect((q) => visible(geo, q, p, bottom, top, margin));
}

/** Ids of the items near the viewport; a new Set only when membership changes. */
export function useVisibleIds(items: readonly VisItem[]): ReadonlySet<string> {
  const { geo } = useScene();
  const key = useCamSelect((q) => {
    let k = '';
    for (const it of items) if (visible(geo, q, it.p, it.bottom, it.top, it.margin)) k += `${it.id}|`;
    return k;
  });
  return useMemo(() => new Set(key ? key.slice(0, -1).split('|') : []), [key]);
}

/**
 * Run `apply(el, cam)` now and on every camera frame, writing straight to the DOM
 * (no React render per frame).
 */
export function useCamEffect<T extends HTMLElement | SVGElement>(
  ref: RefObject<T | null>,
  apply: (el: T, cam: number) => void,
  deps: readonly unknown[],
): void {
  const { cam } = useScene();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    apply(el, cam.get());
    return cam.on('change', (v) => apply(el, v));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam, ...deps]);
}

interface LayerProps {
  /** parallax factor: 0.15 far … 1.3 foreground */
  p: number;
  children: ReactNode;
  /** stacking order; defaults to p * 100 */
  z?: number;
  className?: string;
}

/** A full-viewport plane translated by cam × U × p. */
export function Layer({ p, children, z, className }: LayerProps) {
  const { geo } = useScene();
  const ref = useRef<HTMLDivElement>(null);
  const k = geo.U * p;
  useCamEffect(
    ref,
    (el, v) => {
      el.style.transform = `translate3d(0,${(v * k).toFixed(1)}px,0)`;
    },
    [k],
  );
  return (
    <div ref={ref} className={className ? `as-layer ${className}` : 'as-layer'} style={{ zIndex: z ?? Math.round(p * 100) }}>
      {children}
    </div>
  );
}
