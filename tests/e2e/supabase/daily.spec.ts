/**
 * Signed-in daily runs against the local stack: stored on the server, score shown = server
 * score, one run per day across tabs and devices, and guest -> account migration.
 * Real time: each run below plays one answer and waits ~25s for the clock to run out.
 */
import {
  expect,
  newDevice,
  playDailyRun,
  serverResult,
  signIn,
  signUpViaUi,
  STORE_KEY,
  test,
  uniq,
} from './fixtures.ts';

test('a signed-in daily run is stored, shows the server score, and locks other tabs and devices', async ({
  page,
  context,
  browser,
  baseURL,
  admin,
  users,
  today,
}) => {
  test.slow();
  const user = await users.create();
  await signIn(page, user);

  // A second tab, open on the Start screen before the run.
  const tab2 = await context.newPage();
  await tab2.goto('/');
  await expect(tab2.getByTestId('start-button')).toBeVisible({ timeout: 20_000 });

  const shown = await playDailyRun(page, [today.answers[0]!]);
  const server = await serverResult(admin, user.id, today.id);
  expect(server.altitude).toBe(1);
  expect(server.chain.map((c) => c.form)).toEqual([today.answers[0]]);
  expect(shown).toBe(server.score);
  await expect(page.getByTestId('results-score')).toHaveText(server.score.toLocaleString('en-US'));

  // The other tab locks onto the finished run: results, no Start.
  await expect(tab2.getByTestId('results-screen')).toBeVisible({ timeout: 20_000 });
  await expect(tab2.getByTestId('start-button')).toHaveCount(0);
  await expect(tab2.getByTestId('results-score')).toHaveText(server.score.toLocaleString('en-US'));

  // A tab opened afterwards shows the result straight away.
  const tab3 = await context.newPage();
  await tab3.goto('/');
  await expect(tab3.getByTestId('results-screen')).toBeVisible({ timeout: 20_000 });
  await expect(tab3.getByTestId('results-screen')).toContainText('You’ve played today’s puzzle.');
  await expect(tab3.getByTestId('start-button')).toHaveCount(0);

  // Another device (no local data) gets the server's copy: still one run per day.
  const device2 = await newDevice(browser, baseURL, user);
  await device2.goto('/');
  await expect(device2.getByTestId('results-screen')).toBeVisible({ timeout: 20_000 });
  await expect(device2.getByTestId('start-button')).toHaveCount(0);
  await expect(device2.getByTestId('results-score')).toHaveText(server.score.toLocaleString('en-US'));
  await device2.context().close();
});

test('a guest run, then signing up, moves the result and the streak to the new account', async ({ page, admin, users, today }) => {
  test.slow();
  const guestScore = await playDailyRun(page, [today.answers[0]!]);
  await expect(page.getByTestId('account-prompt')).toBeVisible();

  await page.getByTestId('results-create-account').click();
  const username = `e2e_${uniq()}`;
  await signUpViaUi(page, users, { email: `e2e-${uniq()}@example.com`, username, password: `pw-${uniq()}` });
  await expect(page.getByTestId('account-dashboard')).toBeVisible({ timeout: 20_000 });

  // The claim runs in the background after sign-up; the dashboard reflects it.
  const profile = await users.profileByUsername(username);
  expect(profile).not.toBeNull();
  const server = await serverResult(admin, profile!.id, today.id);
  expect(server.score).toBe(guestScore);
  await expect(async () => {
    await page.reload();
    await expect(page.getByTestId('account-streak')).toHaveText('1', { timeout: 3_000 });
    await expect(page.getByTestId('account-games')).toHaveText('1', { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('history-row').filter({ hasText: `#${today.number}` })).toContainText(guestScore.toLocaleString('en-US'));

  // Today's puzzle stays locked for the account.
  await page.goto('/');
  await expect(page.getByTestId('results-screen')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('start-button')).toHaveCount(0);
  await expect(page.getByTestId('results-score')).toHaveText(guestScore.toLocaleString('en-US'));
});

/** Seeds a finished guest result for today, so the guest results screen shows without a 25s run. */
async function seedGuestResult(page: import('@playwright/test').Page, today: { id: string; number: number; answers: string[] }) {
  await page.goto('/');
  await page.evaluate(
    ([key, id, number, form]) => {
      const now = Date.now();
      const result = {
        puzzleId: id,
        puzzleNumber: number,
        mode: 'daily',
        score: 125,
        altitude: 1,
        bestComboStreak: 0,
        chain: [{ itemId: 'seed', form, typed: form, atMs: 1000, tight: false, points: { base: 100, tight: 0, comboMultiplier: 0, speed: 25, total: 125 } }],
        attempts: [{ input: form, atMs: 1000 }],
        startedAt: new Date(now - 60_000).toISOString(),
        endedAt: new Date(now - 35_000).toISOString(),
      };
      localStorage.setItem(
        key as string,
        JSON.stringify({ v: 1, streak: 1, maxStreak: 1, lastDailyNumber: number, gamesPlayed: 1, bestScore: 125, results: { [id as string]: result }, inProgress: null, referralCode: null }),
      );
    },
    [STORE_KEY, today.id, today.number, today.answers[0]!] as const,
  );
  await page.reload();
  await expect(page.getByTestId('results-screen')).toBeVisible({ timeout: 20_000 });
}

test('guest results invite the player to create an account', async ({ page, today }) => {
  await seedGuestResult(page, today);
  const prompt = page.getByTestId('account-prompt');
  await expect(prompt).toBeVisible();
  await expect(prompt.getByTestId('invite-guest-note')).toHaveText('Create an account to invite friends');
  await expect(page.getByTestId('invite-friends')).toHaveCount(0);
  await page.getByTestId('results-create-account').click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByTestId('auth-forms')).toBeVisible();
});

test('guest results use the spec wording for the account prompt', async ({ page, today }) => {
  // BUG (App/UI, apps/web/src/game/ResultsScreen.tsx): the spec copy is "Create an account to
  // keep your streak, add friends, and more." The app says "Create an account to keep your
  // streak, invite friends, and compare climbs." Remove test.fail() once the copy matches.
  test.fail();
  await seedGuestResult(page, today);
  await expect(page.getByTestId('account-prompt')).toContainText('Create an account to keep your streak, add friends, and more.', {
    timeout: 5_000,
  });
});
