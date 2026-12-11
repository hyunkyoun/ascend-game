import { defineConfig, devices } from '@playwright/test';

/**
 * E2E runs against its own Vite dev server on port 5174 (never collides with a normal
 * `npm run dev` on 5173), always on the local fixture data with a pinned launch date so
 * puzzle numbers only depend on the (faked) clock: 2026-12-01 is Ascend #1.
 * Set E2E_BASE_URL to point the suite at an already-running deployment instead.
 */
const E2E_PORT = Number(process.env.E2E_PORT ?? 5174);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${E2E_PORT}`;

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
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Fixed zone so "local midnight" means the same thing on every machine.
    timezoneId: 'America/Los_Angeles',
    locale: 'en-US',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        // Call the workspace script directly: the root "dev" script nests another `npm run`,
        // which would swallow the --port flag.
        command: `npm run dev -w @ascend/web -- --port ${E2E_PORT} --strictPort`,
        url: baseURL,
        reuseExistingServer: process.env.E2E_REUSE_SERVER === '1',
        timeout: 120000,
        env: {
          VITE_DATA_SOURCE: 'fixture',
          VITE_LAUNCH_DATE: '2026-12-01',
          VITE_PUBLIC_URL: baseURL,
          VITE_SUPABASE_URL: '',
          VITE_SUPABASE_ANON_KEY: '',
        },
      },
});
