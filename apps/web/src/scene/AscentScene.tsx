import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import { animate, useSpring } from 'framer-motion';
import type { RunEvent } from '@ascend/engine';
import { makeGeo } from './geometry.ts';
import { SceneContext, type SceneCtx } from './Layer.tsx';
import { useReducedMotionPreference } from './useReducedMotionPreference.ts';
import { LanternSprite } from './character/LanternSprite.tsx';
import { SkyBackdrop } from './zones/Sky.tsx';
import { CityZone } from './zones/City.tsx';
import { GroundZone } from './zones/Ground.tsx';
import { AtmosphereZone, CloudsZone } from './zones/Clouds.tsx';
import { SpaceZones } from './zones/Space.tsx';
import './scene.css';

// Zones read everything from context, so memo() keeps them from re-rendering when only
// the event props change (they re-render on camera quantum / resize only).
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

function useSize(ref: RefObject<HTMLDivElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const r = el.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    read();
    const ro = new ResizeObserver(read);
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
  const { w, h } = useSize(rootRef);
  const target = Math.max(0, altitude);

  const cam = useSpring(target, { stiffness: 46, damping: 15, mass: 1, restDelta: 0.0005, restSpeed: 0.002 });

  useEffect(() => {
    const cur = cam.get();
    if (Math.abs(target - cur) < 1e-4) return;
    if (reduced || Math.abs(target - cur) > MAX_TRAVEL) {
      cam.jump(target);
      if (worldRef.current) animate(worldRef.current, { opacity: [0.35, 1] }, { duration: reduced ? 0.3 : 0.45, ease: 'easeOut' });
    } else {
      cam.set(target);
    }
  }, [target, reduced, cam]);

  // quantised camera, for mounting/unmounting zones (a handful of renders per answer)
  const [camQ, setCamQ] = useState(() => Math.round(target * 4) / 4);
  useEffect(() => {
    const sync = (v: number) => {
      const q = Math.round(v * 4) / 4;
      setCamQ((prev) => (prev === q ? prev : q));
    };
    sync(cam.get());
    return cam.on('change', sync);
  }, [cam]);

  const geo = useMemo(() => (w > 0 && h > 0 ? makeGeo(w, h) : null), [w, h]);
  const ctx = useMemo<SceneCtx | null>(() => (geo ? { cam, geo, camQ, reduced } : null), [cam, geo, camQ, reduced]);

  const cls = ['as-scene', reduced ? 'is-reduced' : '', `is-${status}`, className ?? ''].filter(Boolean).join(' ');

  return (
    <div ref={rootRef} className={cls} aria-hidden="true">
      {ctx && (
        <SceneContext.Provider value={ctx}>
          <div ref={worldRef} className="as-world">
            <Sky />
            <Space />
            <Atmosphere />
            <Clouds />
            <City />
            <Ground />
            <LanternSprite altitude={target} status={status} lastEvent={lastEvent} eventSeq={eventSeq} />
          </div>
        </SceneContext.Provider>
      )}
    </div>
  );
}
