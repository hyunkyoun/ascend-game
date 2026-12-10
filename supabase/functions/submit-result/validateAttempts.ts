/**
 * Attempt validation used by submit-result before replaying.
 *
 * The engine is adding `validateAttempts(attempts, limits)` (same signature as below). Until that
 * export reaches `_shared/engine` (via `npm run sync-shared`), this module falls back to a local
 * shim with the same contract. Once the engine export exists it is used automatically.
 */
import * as engine from '../_shared/engine/index.ts';
import type { Attempt } from '../_shared/engine/types.ts';

export interface AttemptLimits {
  maxAttempts?: number;
  maxInputLength?: number;
  maxAtMs?: number;
}

export type ValidateAttemptsResult = { ok: true; attempts: Attempt[] } | { ok: false; reason: string };
type ValidateAttempts = (attempts: unknown, limits?: AttemptLimits) => ValidateAttemptsResult;

export const DEFAULT_ATTEMPT_LIMITS = { maxAttempts: 2000, maxInputLength: 100, maxAtMs: 3_600_000 } as const;

export function validateAttemptsShim(attempts: unknown, limits: AttemptLimits = {}): ValidateAttemptsResult {
  const maxAttempts = limits.maxAttempts ?? DEFAULT_ATTEMPT_LIMITS.maxAttempts;
  const maxInputLength = limits.maxInputLength ?? DEFAULT_ATTEMPT_LIMITS.maxInputLength;
  const maxAtMs = limits.maxAtMs ?? DEFAULT_ATTEMPT_LIMITS.maxAtMs;
  if (!Array.isArray(attempts)) return { ok: false, reason: 'attempts must be an array.' };
  if (attempts.length > maxAttempts) return { ok: false, reason: `At most ${maxAttempts} attempts.` };
  const out: Attempt[] = [];
  let prev = 0;
  for (const a of attempts) {
    if (typeof a !== 'object' || a === null) return { ok: false, reason: 'Each attempt needs { input, atMs }.' };
    const { input, atMs } = a as { input?: unknown; atMs?: unknown };
    if (typeof input !== 'string' || typeof atMs !== 'number') return { ok: false, reason: 'Each attempt needs { input, atMs }.' };
    if (input.length > maxInputLength) return { ok: false, reason: `attempt.input is limited to ${maxInputLength} characters.` };
    if (!Number.isInteger(atMs) || atMs < 0 || atMs > maxAtMs) return { ok: false, reason: 'attempt.atMs is out of range.' };
    if (atMs < prev) return { ok: false, reason: 'attempts must be sorted by atMs.' };
    prev = atMs;
    out.push({ input, atMs });
  }
  return { ok: true, attempts: out };
}

const fromEngine = (engine as Record<string, unknown>).validateAttempts;
export const validateAttempts: ValidateAttempts =
  typeof fromEngine === 'function' ? (fromEngine as ValidateAttempts) : validateAttemptsShim;

/** replayRun throws this (by name) on malformed attempts; submit-result maps it to 400. */
export function isInvalidAttemptsError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'InvalidAttemptsError' || e.constructor?.name === 'InvalidAttemptsError');
}
