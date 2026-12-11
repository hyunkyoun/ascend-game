/** Setup project for `supabase`: serve the Edge Functions if the stack is up but they aren't. */
import { test as setup } from '@playwright/test';
import { startFunctionsServe } from '../support/functionsServe.ts';
import { supabaseUnavailableReason } from '../support/supabaseEnv.ts';

setup('edge functions are served', async () => {
  setup.setTimeout(240_000);
  const reason = await supabaseUnavailableReason();
  setup.skip(reason !== null, `Supabase project skipped: ${reason}`);
  const outcome = await startFunctionsServe();
  console.log(outcome === 'started' ? '[e2e] started `supabase functions serve` (stopped in teardown)' : '[e2e] edge functions already served');
});
