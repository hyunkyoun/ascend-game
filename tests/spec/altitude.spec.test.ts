import { describe, expect, it } from 'vitest';
import type { Zone } from '@ascend/engine';
import { ZONES, zoneForAltitude } from '@ascend/engine';

describe('zoneForAltitude', () => {
  it.each<[number, Zone]>([
    [0, 'ground'],
    [1, 'skyscrapers'],
    [7, 'skyscrapers'],
    [8, 'clouds'],
    [14, 'clouds'],
    [15, 'atmosphere'],
    [20, 'atmosphere'],
    [21, 'orbit'],
    [27, 'orbit'],
    [28, 'planets'],
    [35, 'planets'],
    [36, 'deep-space'],
    [100, 'deep-space'],
  ])('altitude %i is in the %s zone', (altitude, zone) => {
    expect(zoneForAltitude(altitude).zone).toBe(zone);
  });

  it('results copy reads "You reached the Clouds" at the clouds', () => {
    expect(`You reached ${zoneForAltitude(8).phrase}`).toBe('You reached the Clouds');
  });

  it('lists the seven zones bottom to top, starting at altitude 0', () => {
    expect(ZONES.map((z) => z.zone)).toEqual(['ground', 'skyscrapers', 'clouds', 'atmosphere', 'orbit', 'planets', 'deep-space']);
    expect(ZONES.map((z) => z.from)).toEqual([0, 1, 8, 15, 21, 28, 36]);
  });
});
