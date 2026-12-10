import type { Axis } from '../types.ts';
import { notImplemented } from '../notImplemented.ts';

/**
 * Each answer must be from a strictly later year (item.year). Requires `year`.
 * Tight step: within 5 years (next.year - prev.year <= 5).
 * instruction: "Each answer must be newer than your last."
 * rejectReason: "Must be newer than '<prev.form>' (<prev.year>)"
 */
export const newer: Axis = {
  id: 'newer',
  name: 'Newer',
  requiredFields: ['year'],
  instruction: () => notImplemented('newer.instruction'),
  isValidNext: () => notImplemented('newer.isValidNext'),
  isTightStep: () => notImplemented('newer.isTightStep'),
  rejectReason: () => notImplemented('newer.rejectReason'),
  maxChainLength: () => notImplemented('newer.maxChainLength'),
  difficultyStats: () => notImplemented('newer.difficultyStats'),
};
