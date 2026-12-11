/** Email invites (send-invite, daily limit) and account deletion (local stack). */
import { expect, signIn, test, uniq } from './fixtures.ts';

test('email invites say "Invite sent", and the 11th of the day is refused', async ({ page, users }) => {
  test.slow();
  const user = await users.create();
  await signIn(page, user);
  const panel = page.getByTestId('invite-panel');
  await expect(panel).toBeVisible();

  const send = async (n: number) => {
    await page.getByTestId('invite-email').fill(`e2e-invitee-${uniq()}-${n}@example.com`);
    await page.getByTestId('invite-send').click();
    await expect(page.getByTestId('invite-send')).toHaveText('Send', { timeout: 20_000 });
  };
  for (let n = 1; n <= 10; n++) {
    await send(n);
    await expect(page.getByTestId('invite-form-note'), `invite #${n}`).toHaveText('Invite sent');
  }
  await send(11);
  await expect(page.getByTestId('invite-form-note')).toHaveText(/sent a lot of invites today/);
});

test('deleting the account signs out and removes it from the server', async ({ page, admin, users }) => {
  const user = await users.create();
  await signIn(page, user);
  await page.getByTestId('delete-account').click();
  await page.getByTestId('delete-confirm-button').click();

  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
  await expect(page.getByTestId('nav-account')).toHaveText('Sign in', { timeout: 20_000 });
  await expect
    .poll(async () => (await admin.auth.admin.getUserById(user.id)).data.user ?? null, { timeout: 20_000 })
    .toBeNull();
  const { data: profile } = await admin.from('profiles').select('id').eq('id', user.id).maybeSingle();
  expect(profile).toBeNull();
});
