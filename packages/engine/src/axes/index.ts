/**
 * The axis registration list. Adding an axis = create axes/<id>.ts and add it here.
 * Nothing else in the engine, scoring, UI or scheduler changes. See docs/ADDING_AN_AXIS.md.
 */
import { registerAxis } from './registry.ts';
import { alphabetical } from './alphabetical.ts';
import { longer } from './longer.ts';
import { newer } from './newer.ts';

registerAxis(alphabetical);
registerAxis(longer);
registerAxis(newer);

export { alphabetical, longer, newer };
