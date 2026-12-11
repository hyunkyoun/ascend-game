/** Sign-up, usernames, and the admin gate (local Supabase stack). */
import { expect, signIn, signUpViaUi, test, uniq } from './fixtures.ts';

test('sign up with email and password, choosing a username', async ({ page, users }) => {
  const username = `e2e_${uniq()}`;
  users.track(username);
  await page.goto('/account');
  await signUpViaUi(page, users, { email: `e2e-${uniq()}@example.com`, username, password: `pw-${uniq()}` });

  await expect(page.getByTestId('account-dashboard')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('account-username')).toHaveText(username);
  await expect(page.getByTestId('account-streak')).toHaveText('0');
  expect((await users.profileByUsername(username))?.username).toBe(username);

  // The top bar now names the player.
  await page.goto('/');
  await expect(page.getByTestId('nav-account')).toHaveText(username);
});

test('a username that is already taken is chosen on the onboarding step instead', async ({ page, users }) => {
  const existing = await users.create();
  const chosen = `e2e_${uniq()}`;
  users.track(chosen);
  const email = `e2e-${uniq()}@example.com`;
  await page.goto('/account');
  await signUpViaUi(page, users, { email, username: existing.username!, password: `pw-${uniq()}` });

  // Either the form says the name is taken, or the account is created without a name and the
  // onboarding step asks for one. Both must end with the player choosing a free name.
  const onboarding = page.getByTestId('account-onboarding');
  const error = page.getByTestId('auth-error');
  await expect(onboarding.or(error)).toBeVisible({ timeout: 20_000 });
  if (await error.isVisible()) {
    await expect(error).toContainText(/taken|in use|already/i);
    await page.getByTestId('auth-username').fill(chosen);
    await page.getByTestId('auth-submit').click();
  } else {
    await page.getByTestId('onboard-username').fill(existing.username!);
    await page.getByTestId('onboard-submit').click();
    await expect(page.getByTestId('onboard-error')).toBeVisible();
    await page.getByTestId('onboard-username').fill(chosen);
    await page.getByTestId('onboard-submit').click();
  }
  await expect(page.getByTestId('account-dashboard')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('account-username')).toHaveText(chosen);
});

test('/admin is refused for guests and for signed-in non-admins', async ({ page, users }) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Admins only' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Sign in with an admin account to use this page.')).toBeVisible();

  const user = await users.create();
  await signIn(page, user);
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Admins only' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('This account does not have admin access.')).toBeVisible();
  // None of the admin UI renders.
  await expect(page.locator('.adm-top')).toHaveCount(0);
});
