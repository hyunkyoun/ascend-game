import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { MotionValue } from 'framer-motion';
import type { SceneGeo } from './geometry.ts';

export interface SceneCtx {
  /** Spring-driven camera altitude. Read in effects only, never during render. */
  cam: MotionValue<number>;
  geo: SceneGeo;
  /** Camera altitude quantised to 1/4 unit; drives which zones are mounted. */
  camQ: number;
  reduced: boolean;
}

export const SceneContext = createContext<SceneCtx | null>(null);

export function useScene(): SceneCtx {
  const ctx = useContext(SceneContext);
  if (!ctx) throw new Error('useScene outside AscentScene');
  return ctx;
}

/**
 * Run `apply(cam)` now and on every camera frame, writing straight to the DOM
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
