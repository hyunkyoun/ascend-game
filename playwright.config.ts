import { defineConfig, devices } from '@playwright/test';
import { loadSupabaseEnv } from './tests/e2e/support/supabaseEnv.ts';

/**
 * Two kinds of e2e run, each against its own Vite dev server (never the normal 5173 one):
 *
 * - desktop / mobile (guest flows): port 5174, local fixture data, pinned launch date so puzzle
 *   numbers only depend on the (faked) clock: 2026-12-01 is Ascend #1.
 * - supabase (signed-in flows, tests/e2e/supabase/): port 5175, VITE_DATA_SOURCE=supabase against
 *   the local stack (`npx supabase start`), configured from the root .env (see
 *   tests/e2e/support/supabaseEnv.ts). The project is only defined when that .env is found, and
 *   its tests skip with a message when the stack isn't reachable.
 *
 * E2E_BASE_URL / E2E_SUPABASE_BASE_URL point a project at an already-running server instead.
 */
const E2E_PORT = Number(process.env.E2E_PORT ?? 5174);
const SUPABASE_PORT = Number(process.env.E2E_SUPABASE_PORT ?? 5175);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${E2E_PORT}`;
const supabaseBaseURL = process.env.E2E_SUPABASE_BASE_URL ?? `http://localhost:${SUPABASE_PORT}`;
const sbEnv = loadSupabaseEnv();

/** `vite` with the app's config plus a per-server dependency cache (see vite.e2e.config.ts). */
const viteCommand = (port: number) => `npx vite --config ../../tests/e2e/support/vite.e2e.config.ts --port ${port} --strictPort`;

const servers: NonNullable<Parameters<typeof defineConfig>[0]['webServer']> = [];
if (!process.env.E2E_BASE_URL) {
  servers.push({
    command: viteCommand(E2E_PORT),
    cwd: 'apps/web',
    url: baseURL,
    reuseExistingServer: process.env.E2E_REUSE_SERVER === '1',
    timeout: 120_000,
    env: {
      E2E_VITE_CACHE: 'node_modules/.vite-e2e-fixture',
      VITE_DATA_SOURCE: 'fixture',
      VITE_LAUNCH_DATE: '2026-12-01',
      VITE_PUBLIC_URL: baseURL,
      VITE_SUPABASE_URL: '',
      VITE_SUPABASE_ANON_KEY: '',
    },
  });
}
if (sbEnv && !process.env.E2E_SUPABASE_BASE_URL) {
  servers.push({
    command: viteCommand(SUPABASE_PORT),
    cwd: 'apps/web',
    url: supabaseBaseURL,
    reuseExistingServer: process.env.E2E_REUSE_SERVER === '1',
    timeout: 120_000,
    env: {
      E2E_VITE_CACHE: 'node_modules/.vite-e2e-supabase',
      VITE_DATA_SOURCE: 'supabase',
      VITE_SUPABASE_URL: sbEnv.url,
      VITE_SUPABASE_ANON_KEY: sbEnv.anonKey,
      VITE_PUBLIC_URL: supabaseBaseURL,
      // The launch date comes from app_settings, like production.
      VITE_LAUNCH_DATE: '',
    },
  });
}

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  retries: 0,
  // Leave headroom for the dev server and other work on the machine: every test drives a fully
  // animated scene, and starved renderers stall for tens of seconds. 50% of cores (8 here) was
  // still flaky on a busy 16-thread machine; 25% was stable. Override with E2E_WORKERS.
  workers: process.env.E2E_WORKERS ?? (process.env.CI ? 2 : '25%'),
  // Generous per-test budget (test.slow() triples it for the long multi-phase tests).
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never' }]],
  // Default 5s is tight when other browsers and builds share the machine.
  expect: { timeout: 10_000 },
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US',
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: ['**/supabase/**'],
      // Fixed zone so "local midnight" means the same thing on every machine.
      use: { ...devices['Desktop Chrome'], baseURL, timezoneId: 'America/Los_Angeles' },
    },
    {
      name: 'mobile',
      testIgnore: ['**/supabase/**'],
      use: { ...devices['Pixel 7'], baseURL, timezoneId: 'America/Los_Angeles' },
    },
    ...(sbEnv
      ? [
          // Serves the Edge Functions (`supabase functions serve`) if the stack is up without them,
          // and stops them again after the project ran.
          { name: 'supabase-setup', testMatch: ['supabase/stack.setup.ts'], teardown: 'supabase-teardown' },
          { name: 'supabase-teardown', testMatch: ['supabase/stack.teardown.ts'] },
          {
            name: 'supabase',
            dependencies: ['supabase-setup'],
            testMatch: ['supabase/**/*.spec.ts'],
            // Real time against a real server: UTC keeps the client's "today" equal to the
            // server's UTC date, which is always a live puzzle.
            use: { ...devices['Desktop Chrome'], baseURL: supabaseBaseURL, timezoneId: 'UTC' },
          },
        ]
      : []),
  ],
  webServer: servers.length ? servers : undefined,
});
