import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js';
import { RepoError } from '../types.ts';

export interface PgError {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

const GENERIC = 'Something went wrong. Try again in a moment.';
export const OFFLINE_MESSAGE = 'You seem to be offline. Check your connection and try again.';

/** True for fetch-level failures (no HTTP answer at all). */
export function isNetworkError(error: PgError | Error | null | undefined): boolean {
  if (!error) return false;
  const msg = (error as PgError).message ?? '';
  const code = (error as PgError).code ?? '';
  return !code && /failed to fetch|networkerror|network request failed|load failed|fetch failed/i.test(msg);
}

/** Custom API codes (ASA01, ASU02, ...) carry a friendly message the UI can show as-is. */
function isApiCode(code: string): boolean {
  return /^AS[A-Z]\d\d$/.test(code);
}

export function repoError(error: PgError | Error | null | undefined, fallback = GENERIC): RepoError {
  if (!error) return new RepoError('unknown', fallback);
  if (isNetworkError(error)) return new RepoError('offline', OFFLINE_MESSAGE);
  const code = (error as PgError).code ?? 'unknown';
  if (code === '42501') return new RepoError(code, 'You need to be signed in to do that.');
  if (isApiCode(code)) return new RepoError(code, (error as PgError).message || fallback);
  return new RepoError(code, fallback);
}

export interface FunctionFailure {
  /** HTTP status, or 0 when the request never got an answer. */
  status: number;
  /** Edge Function `error` field, e.g. 'rate_limited'; 'offline' for network failures. */
  error: string;
  message: string;
  body: Record<string, unknown> | null;
}

/** Normalises a `functions.invoke` error into status + body (API.md "Errors"). */
export async function functionFailure(error: unknown): Promise<FunctionFailure> {
  if (error instanceof FunctionsHttpError) {
    const res = error.context as Response;
    let body: Record<string, unknown> | null = null;
    try {
      body = (await res.clone().json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    return {
      status: res.status,
      error: typeof body?.error === 'string' ? body.error : `http_${res.status}`,
      message: typeof body?.message === 'string' ? body.message : GENERIC,
      body,
    };
  }
  if (error instanceof FunctionsFetchError || error instanceof FunctionsRelayError) {
    return { status: 0, error: 'offline', message: OFFLINE_MESSAGE, body: null };
  }
  return { status: 0, error: 'offline', message: OFFLINE_MESSAGE, body: null };
}
