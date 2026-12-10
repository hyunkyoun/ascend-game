import type { Zone } from './types.ts';

export interface ZoneInfo {
  zone: Zone;
  /** First altitude (accepted answers) in this zone. */
  from: number;
  /** Title-case name: "Upper Atmosphere". */
  name: string;
  /** Used in "You reached <phrase>": "the Upper Atmosphere". */
  phrase: string;
}

export const ZONES: readonly ZoneInfo[] = [
  { zone: 'ground', from: 0, name: 'Street Level', phrase: 'Street Level' },
  { zone: 'skyscrapers', from: 1, name: 'Skyscrapers', phrase: 'the Skyscrapers' },
  { zone: 'clouds', from: 8, name: 'Clouds', phrase: 'the Clouds' },
  { zone: 'atmosphere', from: 15, name: 'Upper Atmosphere', phrase: 'the Upper Atmosphere' },
  { zone: 'orbit', from: 21, name: 'Orbit', phrase: 'Orbit' },
  { zone: 'planets', from: 28, name: 'The Planets', phrase: 'the Planets' },
  { zone: 'deep-space', from: 36, name: 'Deep Space', phrase: 'Deep Space' },
];

export function zoneForAltitude(altitude: number): ZoneInfo {
  let found = ZONES[0]!;
  for (const z of ZONES) if (altitude >= z.from) found = z;
  return found;
}
