import type { Answer, Axis, CategoryMeta, ItemId, RejectKind } from '../types.ts';
import type { MatchIndex } from './matcher.ts';
import { matchInput } from './matcher.ts';

export interface ValidationContext {
  category: CategoryMeta;
  index: MatchIndex;
  axis: Axis;
  /** The last accepted answer, or null for the first answer. */
  prev: Answer | null;
  /** itemId -> the form the player used for it (a ReadonlyMap works; only get() is used). */
  used: { get(id: ItemId): string | undefined };
}

export type ValidationResult =
  | { ok: true; answer: Answer; tight: boolean }
  | { ok: false; reject: RejectKind; message: string };

/** Longest typed text quoted in an "unknown" message, in characters (code points). */
const MAX_QUOTED = 40;

/** Trimmed input, cut to MAX_QUOTED characters plus "…" if longer. */
function quoteTyped(input: string): string {
  const chars = Array.from(input.trim());
  return chars.length > MAX_QUOTED ? chars.slice(0, MAX_QUOTED).join('') + '…' : chars.join('');
}

/**
 * Order of checks: unknown -> duplicate -> rule.
 * (The typed text in the unknown message is cut to 40 characters + "…".)
 * Messages:
 *   unknown:   "'<typed trimmed>' isn't in <category.name>"
 *   duplicate: "Already used '<form previously used>'"
 *   rule:      axis.rejectReason(prev, next)
 * The first answer is always valid and never tight.
 * Callers must not pass empty/whitespace-only input (the run engine ignores it).
 */
export function validateAnswer(ctx: ValidationContext, input: string): ValidationResult {
  const match = matchInput(ctx.index, input);
  if (!match.ok) {
    return { ok: false, reject: 'unknown', message: `'${quoteTyped(input)}' isn't in ${ctx.category.name}` };
  }
  const usedForm = ctx.used.get(match.item.id);
  if (usedForm !== undefined) {
    return { ok: false, reject: 'duplicate', message: `Already used '${usedForm}'` };
  }
  const answer: Answer = { item: match.item, form: match.form, typed: input };
  if (ctx.prev === null) return { ok: true, answer, tight: false };
  if (!ctx.axis.isValidNext(ctx.prev, answer)) {
    return { ok: false, reject: 'rule', message: ctx.axis.rejectReason(ctx.prev, answer) };
  }
  return { ok: true, answer, tight: ctx.axis.isTightStep(ctx.prev, answer) };
}
