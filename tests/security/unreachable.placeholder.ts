// Used by vitest.config.ts INSTEAD of the security suite when the local stack isn't reachable and the
// run didn't require it (plain `npx vitest run`). `npm run test:security` requires the stack and fails.
import { it } from 'vitest';
import { SKIP_MESSAGE } from './stack.ts';

it.skip(SKIP_MESSAGE, () => {});
