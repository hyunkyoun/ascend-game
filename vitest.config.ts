import { defineConfig } from 'vitest/config';
import { SKIP_MESSAGE, probeSecurityStack } from './tests/security/stack.ts';

// One project per suite so suites can be run separately:
//   engine/scheduler: tests written by the build agents next to their code
//   spec:     tests written from the spec by the unit test agent (tests/spec)
//   security: RLS / access tests against local Supabase (tests/security)
//   web:      component/unit tests inside apps/web
//
// The security suite needs the local stack (`npx supabase start` + `npx supabase functions serve`).
// If it isn't reachable, a plain `npx vitest run` skips the suite with one message, while
// `npm run test:security` (`--mode security`) or SECURITY_REQUIRE_STACK=1 fails loudly.
export default defineConfig(async ({ mode }) => {
  const requireStack = mode === 'security' || process.env.SECURITY_REQUIRE_STACK === '1';
  const stack = await probeSecurityStack();
  if (!stack.ok) {
    if (requireStack) {
      throw new Error(`Security suite: local Supabase/functions not reachable (${stack.reason}).`);
    }
    console.warn(`[security] ${SKIP_MESSAGE} (${stack.reason})`);
  }
  const securityInclude = stack.ok ? ['tests/security/**/*.test.ts'] : ['tests/security/unreachable.placeholder.ts'];

  return {
    test: {
      passWithNoTests: true,
      projects: [
        { test: { name: 'engine', include: ['packages/engine/src/**/*.test.ts'] } },
        { test: { name: 'scheduler', include: ['packages/scheduler/src/**/*.test.ts'] } },
        { test: { name: 'spec', include: ['tests/spec/**/*.test.ts'] } },
        // groupOrder 1: runs after every other project has finished, so CPU-heavy unit/perf tests
        // can't slow the local stack during its timing and created_at assertions.
        {
          test: {
            name: 'security',
            include: securityInclude,
            testTimeout: 30000,
            fileParallelism: false,
            sequence: { groupOrder: 1 },
          },
        },
        { test: { name: 'scripts', include: ['scripts/**/*.test.ts'] } },
        { test: { name: 'functions', include: ['supabase/functions/**/*.test.ts'] } },
        { test: { name: 'web', include: ['apps/web/src/**/*.test.{ts,tsx}'], environment: 'node' } },
      ],
    },
  };
});
