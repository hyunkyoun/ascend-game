/** Teardown for `supabase`: stop `supabase functions serve` if the setup started it. */
import { test as teardown } from '@playwright/test';
import { stopFunctionsServe } from '../support/functionsServe.ts';

teardown('stop edge functions started by setup', async () => {
  teardown.setTimeout(120_000);
  if (stopFunctionsServe()) console.log('[e2e] stopped `supabase functions serve`');
});
