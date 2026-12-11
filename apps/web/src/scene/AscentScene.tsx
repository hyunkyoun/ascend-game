import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import { useSpring } from 'framer-motion';
import { tween } from './anim.ts';
import type { RunEvent } from '@ascend/engine';
import { CHAR_Y_FRAC, makeGeo } from './geometry.ts';
import { CamQContext, SceneContext, createCamQStore, type SceneCtx } from './Layer.tsx';
import { useReducedMotionPreference } from './useReducedMotionPreference.ts';
import { LanternSprite } from './character/LanternSprite.tsx';
import { SkyBackdrop } from './zones/Sky.tsx';
import { CityZone } from './zones/City.tsx';
import { GroundZone } from './zones/Ground.tsx';
import { AtmosphereZone, CloudsZone } from './zones/Clouds.tsx';
import { SpaceZones } from './zones/Space.tsx';
import './scene.css';

// Zones read geometry from context and subscribe to the camera store for their own
// visibility, so memo() keeps them from re-rendering when only the event props change.
const Sky = memo(SkyBackdrop);
const Space = memo(SpaceZones);
const Atmosphere = memo(AtmosphereZone);
const Clouds = memo(CloudsZone);
const City = memo(CityZone);
const Ground = memo(GroundZone);

export interface AscentSceneProps {
  /** accepted answers so far */
  altitude: number;
  status: 'ready' | 'running' | 'ended';
  /** from @ascend/engine */
  lastEvent: RunEvent | null;
  /** increments on every event; the scene reacts to changes */
  eventSeq: number;
  /** override; default = prefers-reduced-motion media query */
  reducedMotion?: boolean;
  className?: string;
}

/** Jumps larger than this cross-fade instead of travelling. */
const MAX_TRAVEL = 8;

interface Size {
  w: number;
  /** current visible height */
  h: number;
  /**
   * Stable layout height: the largest height seen at the current width. An on-screen
   * keyboard (interactive-widget=resizes-content) shrinks `h` but not this, so the
   * world isn't regenerated or rescaled; it's shifted instead.
   */
  layoutH: number;
}

function useSize(ref: RefObject<HTMLDivElement | null>): Size {
  const [size, setSize] = useState<Size>({ w: 0, h: 0, layoutH: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = (rw: number, rh: number) => {
      const w = Math.round(rw);
      const h = Math.round(rh);
      if (w <= 0 || h <= 0) return;
      setSize((s) => {
        const layoutH = s.w === w ? Math.max(s.layoutH, h) : h; // reset on width/orientation change
        return s.w === w && s.h === h && s.layoutH === layoutH ? s : { w, h, layoutH };
      });
    };
    apply(el.offsetWidth, el.offsetHeight);
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => apply(el.offsetWidth, el.offsetHeight);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const ro = new ResizeObserver((entries) => {
      const r = entries[entries.length - 1]?.contentRect;
      if (r) apply(r.width, r.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/**
 * Full-bleed background scene. The camera rises one unit per accepted answer;
 * the Lantern sprite stays in the lower-middle third while the world moves past.
 * Purely decorative: no text, no pointer events.
 */
export function AscentScene({ altitude, status, lastEvent, eventSeq, reducedMotion, className }: AscentSceneProps): JSX.Element {
  const prefersReduced = useReducedMotionPreference();
  const reduced = reducedMotion ?? prefersReduced;
  const rootRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const { w, h, layoutH } = useSize(rootRef);
  const target = Math.max(0, altitude);
  const uid = `as${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const cam = useSpring(target, { stiffness: 46, damping: 15, mass: 1, restDelta: 0.0005, restSpeed: 0.002 });

  const fadeWorld = (duration: number) => {
    tween(worldRef.current, { opacity: [0.35, 1] }, { duration, ease: 'easeOut' });
  };

  useEffect(() => {
    const cur = cam.get();
    if (Math.abs(target - cur) < 1e-4) return;
    if (reduced || Math.abs(target - cur) > MAX_TRAVEL) {
      cam.jump(target);
      fadeWorld(reduced ? 0.3 : 0.45);
    } else {
      cam.set(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, reduced, cam]);

  // quantised camera as an external store: zones subscribe to their own visibility flips
  const [store] = useState(() => createCamQStore(Math.round(target * 4) / 4));
  useEffect(() => {
    const sync = (v: number) => store.set(Math.round(v * 4) / 4);
    sync(cam.get());
    return cam.on('change', sync);
  }, [cam, store]);

  const geo = useMemo(() => (w > 0 && layoutH > 0 ? makeGeo(w, layoutH) : null), [w, layoutH]);
  const ctx = useMemo<SceneCtx | null>(() => (geo ? { cam, geo, reduced, uid } : null), [cam, geo, reduced, uid]);

  // a real geometry change (width / orientation / taller viewport) cross-fades
  const prevGeo = useRef(geo);
  useEffect(() => {
    if (prevGeo.current && geo && prevGeo.current !== geo) fadeWorld(0.35);
    prevGeo.current = geo;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo]);

  // keyboard open: keep geometry, shift the world so the sprite stays at the same
  // fraction of the visible height (the bottom crops instead)
  const shift = layoutH > h ? Math.round((h - layoutH) * CHAR_Y_FRAC) : 0;

  const cls = ['as-scene', reduced ? 'is-reduced' : '', `is-${status}`, className ?? ''].filter(Boolean).join(' ');

  return (
    <div ref={rootRef} className={cls} aria-hidden="true">
      {ctx && (
        <SceneContext.Provider value={ctx}>
          <CamQContext.Provider value={store}>
            <div className="as-viewport" style={{ height: layoutH, transform: shift ? `translate3d(0,${shift}px,0)` : undefined }}>
              <div ref={worldRef} className="as-world">
                <Sky />
                <Space />
                <Atmosphere />
                <Clouds />
                <City />
                <Ground />
                <LanternSprite altitude={target} status={status} lastEvent={lastEvent} eventSeq={eventSeq} />
              </div>
            </div>
          </CamQContext.Provider>
        </SceneContext.Provider>
      )}
    </div>
  );
}
