import type { Attempt } from '../types.ts';

/** Defaults for validateAttempts. The live reducer never records anything outside them. */
export const ATTEMPT_LIMITS = {
  maxAttempts: 2_000,
  /** In UTF-16 code units (string.length). Longer live input is cut to this before it is recorded. */
  maxInputLength: 100,
  /** One hour after run start. */
  maxAtMs: 3_600_000,
} as const;

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** True if the string has a UTF-16 surrogate that isn't part of a pair (invalid in Postgres jsonb). */
export function hasUnpairedSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (isHigh(c)) {
      if (i + 1 < s.length && isLow(s.charCodeAt(i + 1))) i++;
      else return true;
    } else if (isLow(c)) return true;
  }
  return false;
}

/**
 * Makes live input safe to record: unpaired surrogates become U+FFFD, then the string is cut
 * to at most `max` UTF-16 units without splitting a surrogate pair.
 */
export function sanitizeInput(s: string, max: number): string {
  let out = s;
  if (hasUnpairedSurrogate(out)) {
    let fixed = '';
    for (let i = 0; i < out.length; i++) {
      const c = out.charCodeAt(i);
      if (isHigh(c) && i + 1 < out.length && isLow(out.charCodeAt(i + 1))) {
        fixed += out[i]! + out[i + 1]!;
        i++;
      } else fixed += isHigh(c) || isLow(c) ? '�' : out[i]!;
    }
    out = fixed;
  }
  if (out.length > max) {
    const cut = isHigh(out.charCodeAt(max - 1)) ? max - 1 : max;
    out = out.slice(0, cut);
  }
  return out;
}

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
 * maxAttempts objects { input: string (<= maxInputLength, no unpaired surrogates), atMs: finite number }, with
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
    if (hasUnpairedSurrogate(input)) return { ok: false, reason: `attempts[${k}].input has an unpaired surrogate` };
    if (typeof atMs !== 'number' || !Number.isFinite(atMs)) return { ok: false, reason: `attempts[${k}].atMs must be a finite number` };
    if (atMs < 0) return { ok: false, reason: `attempts[${k}].atMs must not be negative` };
    if (atMs > maxAtMs) return { ok: false, reason: `attempts[${k}].atMs is later than ${maxAtMs}` };
    if (atMs < prevAt) return { ok: false, reason: `attempts[${k}].atMs goes back in time` };
    prevAt = atMs;
    out.push({ input, atMs });
  }
  return { ok: true, attempts: out };
}
