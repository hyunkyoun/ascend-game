import type { Attempt } from '../types.ts';

/** Defaults for validateAttempts. The live reducer never records anything outside them. */
export const ATTEMPT_LIMITS = {
  maxAttempts: 2_000,
  /** In UTF-16 code units (string.length). Longer live input is cut to this before it is recorded. */
  maxInputLength: 100,
  /** One hour after run start. */
  maxAtMs: 3_600_000,
} as const;

export interface AttemptLimits {
  maxAttempts?: number;
  maxInputLength?: number;
  maxAtMs?: number;
}

export type AttemptsValidation = { ok: true; attempts: Attempt[] } | { ok: false; reason: string };

/** Thrown by replayRun (and resumeRun) when given attempts that validateAttempts rejects. */
export class InvalidAttemptsError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`Invalid attempts: ${reason}`);
    this.name = 'InvalidAttemptsError';
    this.reason = reason;
  }
}

/**
 * Checks untrusted attempts (e.g. a submitted run) before replaying them: an array of at most
 * maxAttempts objects { input: string (<= maxInputLength), atMs: finite number }, with
 * 0 <= atMs <= maxAtMs and atMs never decreasing. Returns clean copies (extra fields dropped).
 */
export function validateAttempts(attempts: unknown, limits: AttemptLimits = {}): AttemptsValidation {
  const maxAttempts = limits.maxAttempts ?? ATTEMPT_LIMITS.maxAttempts;
  const maxInputLength = limits.maxInputLength ?? ATTEMPT_LIMITS.maxInputLength;
  const maxAtMs = limits.maxAtMs ?? ATTEMPT_LIMITS.maxAtMs;
  if (!Array.isArray(attempts)) return { ok: false, reason: 'attempts must be an array' };
  if (attempts.length > maxAttempts) return { ok: false, reason: `too many attempts (${attempts.length} > ${maxAttempts})` };
  const out: Attempt[] = [];
  let prevAt = 0;
  for (let k = 0; k < attempts.length; k++) {
    const a: unknown = attempts[k];
    if (typeof a !== 'object' || a === null || Array.isArray(a)) return { ok: false, reason: `attempts[${k}] must be an object` };
    const { input, atMs } = a as { input?: unknown; atMs?: unknown };
    if (typeof input !== 'string') return { ok: false, reason: `attempts[${k}].input must be a string` };
    if (input.length > maxInputLength) return { ok: false, reason: `attempts[${k}].input is longer than ${maxInputLength}` };
    if (typeof atMs !== 'number' || !Number.isFinite(atMs)) return { ok: false, reason: `attempts[${k}].atMs must be a finite number` };
    if (atMs < 0) return { ok: false, reason: `attempts[${k}].atMs must not be negative` };
    if (atMs > maxAtMs) return { ok: false, reason: `attempts[${k}].atMs is later than ${maxAtMs}` };
    if (atMs < prevAt) return { ok: false, reason: `attempts[${k}].atMs goes back in time` };
    prevAt = atMs;
    out.push({ input, atMs });
  }
  return { ok: true, attempts: out };
}
