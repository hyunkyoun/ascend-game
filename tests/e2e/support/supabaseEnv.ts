/**
 * Locates and parses the root .env for the signed-in (Supabase) e2e project. Shared by
 * playwright.config.ts and the tests. Never logs values.
 *
 * Lookup order: $E2E_ENV_FILE, ./.env (repo root), then the main checkout's .env when running
 * from a git worktree (worktrees don't carry the gitignored .env).
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface SupabaseEnv {
  file: string;
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

function candidates(): string[] {
  const out: string[] = [];
  if (process.env.E2E_ENV_FILE) out.push(resolve(process.env.E2E_ENV_FILE));
  out.push(resolve(process.cwd(), '.env'));
  try {
    const common = execSync('git rev-parse --path-format=absolute --git-common-dir', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    if (common) out.push(resolve(dirname(common), '.env'));
  } catch {
    // not a git checkout: fine
  }
  return out;
}

export function parseDotenv(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2]!;
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    vars[m[1]!] = v;
  }
  return vars;
}

let cached: SupabaseEnv | null | undefined;

/** The Supabase settings, or null when no usable .env is found. */
export function loadSupabaseEnv(): SupabaseEnv | null {
  if (cached !== undefined) return cached;
  cached = null;
  for (const file of candidates()) {
    if (!existsSync(file)) continue;
    const vars = parseDotenv(readFileSync(file, 'utf8'));
    const url = vars.VITE_SUPABASE_URL || vars.SUPABASE_URL;
    const anonKey = vars.VITE_SUPABASE_ANON_KEY;
    const serviceRoleKey = vars.SUPABASE_SERVICE_ROLE_KEY;
    if (url && anonKey && serviceRoleKey) {
      cached = { file, url: url.replace(/\/+$/, ''), anonKey, serviceRoleKey };
      break;
    }
  }
  return cached;
}

/** Why the Supabase project can't run, or null if the stack answers. */
export async function supabaseUnavailableReason(): Promise<string | null> {
  const env = loadSupabaseEnv();
  if (!env) {
    return 'No .env with VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY found (set E2E_ENV_FILE).';
  }
  try {
    const res = await fetch(`${env.url}/auth/v1/health`, { headers: { apikey: env.anonKey }, signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return `Local Supabase auth at ${env.url} answered ${res.status}. Run \`npx supabase start\`.`;
  } catch {
    return `Local Supabase stack not reachable at ${env.url}. Run \`npx supabase start\` (Docker must be running).`;
  }
  return null;
}
