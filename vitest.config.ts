import { defineConfig } from 'vitest/config';

// One project per suite so suites can be run separately:
//   engine/scheduler: tests written by the build agents next to their code
//   spec:     tests written from the spec by the unit test agent (tests/spec)
//   security: RLS / access tests against local Supabase (tests/security)
//   web:      component/unit tests inside apps/web
export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      { test: { name: 'engine', include: ['packages/engine/src/**/*.test.ts'] } },
      { test: { name: 'scheduler', include: ['packages/scheduler/src/**/*.test.ts'] } },
      { test: { name: 'spec', include: ['tests/spec/**/*.test.ts'] } },
      { test: { name: 'security', include: ['tests/security/**/*.test.ts'], testTimeout: 30000, fileParallelism: false } },
      { test: { name: 'scripts', include: ['scripts/**/*.test.ts'] } },
      { test: { name: 'functions', include: ['supabase/functions/**/*.test.ts'] } },
      { test: { name: 'web', include: ['apps/web/src/**/*.test.{ts,tsx}'], environment: 'node' } },
    ],
  },
});
