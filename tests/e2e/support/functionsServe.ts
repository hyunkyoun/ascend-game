/**
 * Starts `npx supabase functions serve` for the signed-in e2e project when the local stack is up
 * but the Edge Functions aren't being served, and stops it again afterwards. If something else
 * already serves them, nothing is started (and nothing is stopped).
 */
import { spawn, execSync } from 'node:child_process';
import { existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSupabaseEnv } from './supabaseEnv.ts';

const PID_FILE = join(tmpdir(), 'ascend-e2e-functions-serve.pid');
export const SERVE_LOG = join(tmpdir(), 'ascend-e2e-functions-serve.log');
const EDGE_CONTAINER = 'supabase_edge_runtime_ascend_game';

/** True when submit-result answers from inside the function (any status but gateway errors / 404). */
export async function functionsServed(): Promise<boolean> {
  const env = loadSupabaseEnv();
  if (!env) return false;
  try {
    const res = await fetch(`${env.url}/functions/v1/submit-result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.anonKey}`, apikey: env.anonKey },
      body: '{}',
      signal: AbortSignal.timeout(10_000),
    });
    // The function itself rejects an anon token with 401; 404 = not deployed, 5xx = runtime down.
    return res.status === 401 || res.status === 400;
  } catch {
    return false;
  }
}

export async function startFunctionsServe(): Promise<'already-served' | 'started'> {
  if (await functionsServed()) return 'already-served';
  const log = openSync(SERVE_LOG, 'w');
  const child = spawn('npx supabase functions serve', { shell: true, detached: true, stdio: ['ignore', log, log], cwd: process.cwd() });
  child.unref();
  writeFileSync(PID_FILE, String(child.pid));
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (await functionsServed()) return 'started';
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`supabase functions serve did not come up in 180s; see ${SERVE_LOG}`);
}

export function stopFunctionsServe(): boolean {
  if (!existsSync(PID_FILE)) return false;
  const pid = Number(readFileSync(PID_FILE, 'utf8'));
  rmSync(PID_FILE, { force: true });
  try {
    if (process.platform === 'win32') execSync(`taskkill /pid ${pid} /T /F`, { stdio: 'ignore' });
    else process.kill(-pid, 'SIGINT');
  } catch {
    // already gone
  }
  // A force-killed CLI can't clean up its runtime container: stop it so the stack is back to
  // the state we found it in (functions not served).
  try {
    execSync(`docker stop ${EDGE_CONTAINER}`, { stdio: 'ignore', timeout: 60_000 });
  } catch {
    // not running
  }
  return true;
}
