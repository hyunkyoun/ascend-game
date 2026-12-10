/**
 * HTTP glue for the Deno entrypoints: CORS and JSON responses. Uses only web-standard APIs.
 *
 * CORS: requests are authenticated with bearer tokens (never cookies), so a wildcard origin is
 * safe. Set ALLOWED_ORIGINS (comma-separated) to restrict it anyway.
 */
import type { HandlerResponse } from './core.ts';

const ALLOW_HEADERS = 'authorization, x-client-info, apikey, content-type, x-scheduler-secret';

export function corsHeaders(origin: string | null, allowedOrigins: string | undefined): Record<string, string> {
  const allowed = (allowedOrigins ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const allowOrigin = allowed.length === 0 ? '*' : origin && allowed.includes(origin) ? origin : allowed[0]!;
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': ALLOW_HEADERS,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export function toResponse(res: HandlerResponse, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(res.body), {
    status: res.status,
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Parses a JSON body; returns undefined for a missing/invalid body (handlers answer 400). */
export async function readJson(req: Request, maxBytes = 256_000): Promise<unknown> {
  try {
    const text = await req.text();
    if (text.length > maxBytes) return undefined;
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}
