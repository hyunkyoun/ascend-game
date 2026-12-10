import type { Answer, Axis, CategoryMeta, ItemId, RejectKind } from '../types.ts';
import type { MatchIndex } from './matcher.ts';
import { notImplemented } from '../notImplemented.ts';

export interface ValidationContext {
  category: CategoryMeta;
  index: MatchIndex;
  axis: Axis;
  /** The last accepted answer, or null for the first answer. */
  prev: Answer | null;
  /** itemId -> the form the player used for it. */
  used: ReadonlyMap<ItemId, string>;
}

export type ValidationResult =
  | { ok: true; answer: Answer; tight: boolean }
  | { ok: false; reject: RejectKind; message: string };

/**
 * Order of checks: unknown -> duplicate -> rule.
 * Messages:
 *   unknown:   "'<typed trimmed>' isn't in <category.name>"
 *   duplicate: "Already used '<form previously used>'"
 *   rule:      axis.rejectReason(prev, next)
 * The first answer is always valid and never tight.
 * Callers must not pass empty/whitespace-only input (the run engine ignores it).
 */
export function validateAnswer(ctx: ValidationContext, input: string): ValidationResult {
  return notImplemented('validateAnswer');
}
