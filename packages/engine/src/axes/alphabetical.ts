import type { Axis } from '../types.ts';
import { notImplemented } from '../notImplemented.ts';

/**
 * Each answer must come strictly later in the alphabet (compare normalize(form)).
 * Tight step: same first letter, or the next letter.
 * instruction: "Each answer must come later in the alphabet than your last."
 * rejectReason: "Must come after '<prev.form>' alphabetically"
 */
export const alphabetical: Axis = {
  id: 'alphabetical',
  name: 'Alphabetical',
  requiredFields: [],
  instruction: () => notImplemented('alphabetical.instruction'),
  isValidNext: () => notImplemented('alphabetical.isValidNext'),
  isTightStep: () => notImplemented('alphabetical.isTightStep'),
  rejectReason: () => notImplemented('alphabetical.rejectReason'),
  maxChainLength: () => notImplemented('alphabetical.maxChainLength'),
  difficultyStats: () => notImplemented('alphabetical.difficultyStats'),
};
