/**
 * Launch date changes (migration 0020): the launch date is frozen once a puzzle is live, a launch
 * day that has already started anywhere is refused, and moving it before launch renumbers the
 * scheduled puzzles instead of breaking every later scheduler run on duplicate numbers.
 *
 * The cases need a pre-launch world, which the shared local stack isn't, so they run as one SQL
 * block (tests/security/sql/launch-date.sql) that rolls itself back by raising LAUNCH_TEST_OK.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { anonClient, clientForToken, createUser, cleanupUsers, isDenied, svc } from './helpers.ts';

const SQL_FILE = fileURLToPath(new URL('./sql/launch-date.sql', import.meta.url));
const SUPABASE_CLI = fileURLToPath(new URL('../../node_modules/supabase/dist/supabase.js', import.meta.url));

function runSqlFile(file: string): string {
  try {
    // Local target by default (never --remote). The CLI reports the block's final RAISE as an error.
    return execFileSync(process.execPath, [SUPABASE_CLI, 'db', 'query', '--file', file], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return `${err.stdout ?? ''}\n${err.stderr ?? ''}\n${err.message ?? ''}`;
  }
}

afterAll(cleanupUsers);

describe('launch date changes', () => {
  it('renumbers before launch, and refuses live or locked launch days (rolled back)', () => {
    const out = runSqlFile(SQL_FILE);
    expect(out, out).toContain('LAUNCH_TEST_OK');
    expect(out).not.toContain('LAUNCH_TEST_FAIL');
  });

  it('the service role gets ASD08 while a puzzle is live, and nothing changes', async () => {
    const before = await svc.from('app_settings').select('launch_date').single();
    expect(before.error).toBeNull();
    const { error } = await svc.from('app_settings').update({ launch_date: '2030-01-01' }).eq('id', true);
    expect(error?.code).toBe('ASD08');
    const after = await svc.from('app_settings').select('launch_date').single();
    expect(after.data?.launch_date).toBe(before.data?.launch_date);
  });

  it('anon and signed-in users cannot change the launch date', async () => {
    const user = await createUser();
    for (const client of [anonClient(), clientForToken(user.token)]) {
      const { data, error } = await client.from('app_settings').update({ launch_date: '2030-01-01' }).eq('id', true).select();
      expect(isDenied(error) || (Array.isArray(data) && data.length === 0)).toBe(true);
    }
    const now = await svc.from('app_settings').select('launch_date').single();
    expect(now.data?.launch_date).not.toBe('2030-01-01');
  });
});
