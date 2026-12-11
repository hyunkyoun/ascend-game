/**
 * Routes (PLAN §9): /puzzle/:n, /i/:code, unknown paths. Today is 2026-12-07 = Ascend #7.
 */
import { expect, openAt, play, readStore, startRun, test } from './helpers.ts';

test('/puzzle/<today> plays today\'s puzzle', async ({ page }) => {
  await openAt(page, { day: 7, path: '/puzzle/7' });
  await expect(page.getByTestId('pre-run')).toContainText('Puzzle #7');
  await startRun(page);
  await play(page, 'Cat');
  await expect(page.getByTestId('altitude')).toHaveText('1');
});

for (const past of [6, 1]) {
  test(`/puzzle/${past} (past) shows "Archive coming soon"`, async ({ page }) => {
    await openAt(page, { day: 7, path: `/puzzle/${past}` });
    const archive = page.getByTestId('archive-coming-soon');
    await expect(archive).toContainText('Archive coming soon');
    await expect(archive).toContainText(`Puzzle #${past}`);
    await expect(page.getByTestId('start-button')).toHaveCount(0);
  });
}

for (const bad of ['8', '9999999', '0', '-1', '07', 'abc', '1e3', '7.0']) {
  test(`/puzzle/${bad} shows not found`, async ({ page }) => {
    await openAt(page, { day: 7, path: `/puzzle/${bad}` });
    await expect(page.getByTestId('not-found')).toBeVisible();
    await expect(page.getByTestId('start-button')).toHaveCount(0);
  });
}

test('unknown paths show not found with a way back to today', async ({ page }) => {
  await openAt(page, { day: 7, path: '/definitely/not/here' });
  await expect(page.getByTestId('not-found')).toBeVisible();
  await page.getByRole('link', { name: 'Play today’s puzzle' }).click();
  await expect(page.getByTestId('start-button')).toBeVisible();
});

test('/i/<code> shows who invited you, stores the code and lets you play without signing up', async ({ page }) => {
  await openAt(page, { day: 7, path: '/i/FRIEND42' });
  await expect(page.getByTestId('invite-landing')).toBeVisible();
  const title = page.getByTestId('invite-title');
  await expect(title).toHaveText(/^\S+ invited you to Ascend$/);
  const inviter = (await title.locator('.page__name').textContent())?.trim();
  expect(inviter).toBeTruthy();

  expect(await readStore(page)).toMatchObject({ referralCode: 'FRIEND42' });

  await page.getByTestId('invite-play').click();
  await expect(page).toHaveURL(/\/$/);
  await startRun(page);
  await play(page, 'Cat');
  await expect(page.getByTestId('altitude')).toHaveText('1');
  // The referral code survives playing.
  expect(await readStore(page)).toMatchObject({ referralCode: 'FRIEND42' });
});

test('/i/<invalid code> is not stored', async ({ page }) => {
  await openAt(page, { day: 7, path: '/i/bad%20code!' });
  await expect(page.getByTestId('not-found')).toBeVisible();
  const store = await readStore(page);
  expect(store?.referralCode ?? null).toBeNull();
});
