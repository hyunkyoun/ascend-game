/**
 * Environment + reachability probe for the security suite. Imported by vitest.config.ts (to decide
 * whether the `security` project runs) and by helpers.ts. No vitest imports here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const SKIP_MESSAGE = 'local Supabase/functions not reachable — skipped';

/** `.env` at the repo root, overridden by process.env. */
export function loadSecurityEnv(cwd = process.cwd()): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const text = readFileSync(resolve(cwd, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
    }
  } catch {
    // no .env: fall through to process.env
  }
  return { ...out, ...(process.env as Record<string, string>) };
}

export interface SecurityConfig {
  url: string;
  anonKey: string;
  serviceKey: string;
}

export function securityConfig(env = loadSecurityEnv()): SecurityConfig {
  return {
    url: (env.SUPABASE_URL || env.VITE_SUPABASE_URL || 'http://127.0.0.1:54321').replace(/\/+$/, ''),
    anonKey: env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || '',
    serviceKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
  };
}

export const LOCAL_URL_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

/** Checks keys, that the URL is local, and that REST, Auth and the Edge Functions answer. */
export async function probeSecurityStack(timeoutMs = 2_500): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { url, anonKey, serviceKey } = securityConfig();
  if (!anonKey || !serviceKey) {
    return { ok: false, reason: 'VITE_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY missing from .env' };
  }
  if (!LOCAL_URL_RE.test(url)) return { ok: false, reason: `refusing a non-local Supabase URL: ${url}` };
  const get = async (path: string, init: RequestInit = {}) => {
    try {
      const res = await fetch(url + path, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      await res.arrayBuffer();
      return res.status;
    } catch {
      return 0;
    }
  };
  const [rest, auth, fn] = await Promise.all([
    get('/rest/v1/app_settings?select=launch_date', { headers: { apikey: anonKey } }),
    get('/auth/v1/health', { headers: { apikey: anonKey } }),
    get('/functions/v1/submit-result', { method: 'OPTIONS' }),
  ]);
  if (rest !== 200) return { ok: false, reason: `REST ${url}/rest/v1 answered ${rest || 'nothing'}` };
  if (auth !== 200) return { ok: false, reason: `Auth ${url}/auth/v1 answered ${auth || 'nothing'}` };
  if (fn !== 200) {
    return { ok: false, reason: `Edge Functions not served (${url}/functions/v1 answered ${fn || 'nothing'}; run npx supabase functions serve)` };
  }
  return { ok: true };
}
