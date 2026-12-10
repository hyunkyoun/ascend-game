import type { Axis } from '../types.ts';
import { notImplemented } from '../notImplemented.ts';

/**
 * Each answer must have strictly more letters (letterCount(form): letters and digits only).
 * Tight step: exactly 1 letter longer.
 * instruction: "Each answer must have more letters than your last."
 * rejectReason: "Must be longer than '<prev.form>' (<n> letters)"
 */
export const longer: Axis = {
  id: 'longer',
  name: 'Longer',
  requiredFields: [],
  instruction: () => notImplemented('longer.instruction'),
  isValidNext: () => notImplemented('longer.isValidNext'),
  isTightStep: () => notImplemented('longer.isTightStep'),
  rejectReason: () => notImplemented('longer.rejectReason'),
  maxChainLength: () => notImplemented('longer.maxChainLength'),
  difficultyStats: () => notImplemented('longer.difficultyStats'),
};
