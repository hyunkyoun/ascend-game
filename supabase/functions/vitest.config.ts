// Runs the Edge Function handler tests in Node:
//   npx vitest run --config supabase/functions/vitest.config.ts
// (Lead: to fold these into the root suite, add a project to vitest.config.ts:
//   { test: { name: 'functions', include: ['supabase/functions/**/*.test.ts'] } })
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'functions',
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**', '_shared/engine/**', '_shared/scheduler/**'],
  },
});
