import type { CSSProperties } from 'react';
import { clamp } from './rng.ts';

/**
 * World model
 * -----------
 * One altitude unit (one accepted answer) = `U` px of camera travel at parallax 1.
 * Every layer has a parallax factor `p`. Inside a layer, positions are given in
 * "layer px above the origin", where the origin is the street line. Something drawn
 * at layer px `alt * U * p` sits exactly on the character's feet line when the camera
 * is at `alt`, whatever the layer. Far layers (small p) compress, near layers stretch.
 *
 * The layer itself is translated by `cam * U * p` (see Layer.tsx).
 */
export interface SceneGeo {
  w: number;
  h: number;
  /** px of travel per altitude unit at parallax 1 */
  U: number;
  /** screen y of the origin line (the character's feet) */
  baseY: number;
  /** character size (px) */
  S: number;
  /** character centre */
  cx: number;
  charY: number;
  /** portrait phone-ish layout */
  narrow: boolean;
  /** width used for sizing scenery, so desktops don't get giant props */
  span: number;
}

/** Character centre sits at ~68% down, below the overlay card. */
export const CHAR_Y_FRAC = 0.68;

export function makeGeo(w: number, h: number): SceneGeo {
  const S = clamp(Math.min(w, h) * 0.19, 70, 112);
  const charY = h * CHAR_Y_FRAC;
  return {
    w,
    h,
    U: clamp(h * 0.42, 220, 460),
    baseY: charY + S * 0.62,
    S,
    cx: w / 2,
    charY,
    narrow: w < 720,
    span: Math.min(w, 760),
  };
}

/** Layer px (above origin) of a world altitude, in a layer with parallax p. */
export function lay(geo: SceneGeo, alt: number, p: number): number {
  return alt * geo.U * p;
}

/**
 * Is a box spanning layer px [bottom, top] (top > bottom) within the viewport
 * (plus a margin) when the camera is at `cam`?
 */
export function visible(
  geo: SceneGeo,
  cam: number,
  p: number,
  bottom: number,
  top: number,
  margin = geo.h * 0.6,
): boolean {
  const off = cam * geo.U * p;
  const sBottom = geo.baseY - bottom + off;
  const sTop = geo.baseY - top + off;
  return sTop < geo.h + margin && sBottom > -margin;
}

/** Absolute style for a box whose bottom edge is `bottom` layer px above the origin. */
export function box(
  geo: SceneGeo,
  x: number,
  bottom: number,
  width: number,
  height: number,
  extra?: CSSProperties,
): CSSProperties {
  return {
    position: 'absolute',
    left: x,
    top: geo.baseY - bottom - height,
    width,
    height,
    ...extra,
  };
}
