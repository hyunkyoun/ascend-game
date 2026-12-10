/**
 * Runtime-neutral pieces shared by the Edge Function handlers (no Deno or Node APIs), so the
 * handlers can be unit-tested with Vitest and run unchanged in Deno.
 */

/** What a handler returns; index.ts turns it into a Response. */
export interface HandlerResponse {
  status: number;
  body: unknown;
}

export interface ErrorBody {
  error: string;
  message: string;
}

export function ok(body: unknown, status = 200): HandlerResponse {
  return { status, body };
}

export function fail(status: number, error: string, message: string, extra: Record<string, unknown> = {}): HandlerResponse {
  return { status, body: { error, message, ...extra } };
}

/** The signed-in caller, as resolved from the bearer token. */
export interface AuthUser {
  id: string;
  email: string | null;
  isAnonymous: boolean;
}

export function bearerToken(authorization: string | null | undefined): string | null {
  if (!authorization) return null;
  const m = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return m?.[1]?.trim() || null;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ------------------------------------------------------------------ dates / live window

const HOUR = 3_600_000;
export const DAY_MS = 24 * HOUR;

export function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function dateToMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function addDays(date: string, n: number): string {
  return isoDate(dateToMs(date) + n * DAY_MS);
}

/**
 * Mirrors the SQL helpers: a puzzle is live while its date is between
 * (now at UTC - 12h)::date and (now at UTC + 14h)::date.
 */
export function liveWindow(nowMs: number): { start: string; end: string } {
  return { start: isoDate(nowMs - 12 * HOUR), end: isoDate(nowMs + 14 * HOUR) };
}

export function isLiveDate(date: string, nowMs: number): boolean {
  const w = liveWindow(nowMs);
  return date >= w.start && date <= w.end;
}

/** Constant-time string comparison (for shared secrets). */
export function safeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
