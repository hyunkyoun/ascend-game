/**
 * One scored run per day, reload-resume, streaks and the daily reset at local midnight.
 * These reload or navigate, so the clock runs in real time ('running' mode) and jumps with
 * clock.fastForward().
 */
import {
  answerInput,
  expect,
  gameScreen,
  openToday,
  play,
  readScore,
  readStore,
  readTimer,
  runOutClock,
  startRun,
  STORE_KEY,
  test,
} from './helpers.ts';
import type { Page } from '@playwright/test';

/**
 * Lets the run time out and waits for the results. Only the fake clock moves the run along
 * (runOutClock keeps jumping it until the results are up), so a slow machine can't make it miss.
 */
async function finishByTimeout(page: Page) {
  await runOutClock(page, 60_000);
}

test.describe('one scored run per day', () => {
  test('after finishing, reloading "/" shows the results and no Start button', async ({ page }) => {
    test.slow(); // a full run plus a reload and a second route
    await openToday(page, { day: 7, clock: 'running' });
    await startRun(page);
    await play(page, 'Cat');
    await play(page, 'Dog');
    await finishByTimeout(page);
    const score = await page.getByTestId('results-score').textContent();

    await page.reload();
    await expect(page.getByTestId('results-screen')).toBeVisible();
    await expect(page.getByTestId('results-score')).toHaveText(score!);
    await expect(page.getByTestId('chain-item')).toHaveCount(2);
    await expect(page.getByTestId('start-button')).toHaveCount(0);
    await expect(answerInput(page)).toHaveCount(0);
    await expect(page.getByTestId('results-screen')).toContainText('You’ve played today’s puzzle.');

    // Today's puzzle by number is locked as well.
    await page.goto('/puzzle/7');
    await expect(page.getByTestId('results-screen')).toBeVisible();
    await expect(page.getByTestId('start-button')).toHaveCount(0);

    // Only one result is stored for the day.
    const store = (await readStore(page)) as { results: Record<string, unknown>; gamesPlayed: number };
    expect(Object.keys(store.results)).toHaveLength(1);
    expect(store.gamesPlayed).toBe(1);
  });
});

test.describe('reload mid-run', () => {
  test('resumes the same chain and score, with the clock still running in wall-clock time', async ({ page }) => {
    await openToday(page, { day: 7, clock: 'running' });
    await startRun(page);
    await play(page, 'Aardvark');
    await play(page, 'Bear');
    await play(page, 'Zebroid'); // a rejection is part of the saved run too
    const score = await readScore(page);
    const before = await readTimer(page); // ~43

    await page.reload();
    // While the page was away 10 more seconds pass.
    await page.clock.fastForward(10_000);
    await expect(gameScreen(page)).toHaveAttribute('data-status', 'running');
    await expect(page.getByTestId('start-button')).toHaveCount(0);
    expect(await readScore(page)).toBe(score);
    await expect(page.getByTestId('altitude')).toHaveText('2');
    await expect(page.getByTestId('last-answer-form')).toHaveText('Bear');
    const after = await readTimer(page);
    expect(after).toBeLessThanOrEqual(before - 10);
    expect(after).toBeGreaterThanOrEqual(before - 16); // 10s jump + real time spent reloading

    // The run carries on: duplicates from before the reload are still duplicates.
    await play(page, 'Aardvark');
    await expect(page.getByTestId('reject-message')).toContainText('Already used');
    await play(page, 'Camel');
    await expect(page.getByTestId('altitude')).toHaveText('3');
  });

  test('a reload after the deadline ends the run with what you had', async ({ page }) => {
    await openToday(page, { day: 7, clock: 'running' });
    await startRun(page);
    await play(page, 'Lion');
    const score = await readScore(page);

    // Leave and come back after the clock would have hit 0 (25s budget).
    await page.goto('about:blank');
    await page.clock.fastForward(40_000);
    await page.goto('/');
    await expect(page.getByTestId('results-screen')).toBeVisible();
    await expect(page.getByTestId('start-button')).toHaveCount(0);
    await expect(page.getByTestId('results-altitude')).toHaveText('1');
    await expect(page.getByTestId('results-score')).toHaveText(String(score));
    await expect(page.getByTestId('chain-item')).toHaveText([/Lion/]);
  });
});

test.describe('streaks (guest, localStorage)', () => {
  test('completing today\'s daily run sets the streak to 1', async ({ page }) => {
    await openToday(page, { day: 7, clock: 'running' });
    await expect(page.getByTestId('prerun-streak')).toHaveCount(0);
    await startRun(page);
    await play(page, 'Owl'); // unknown; a run with no answers still counts as played
    await play(page, 'Ox');
    await finishByTimeout(page);
    await expect(page.getByTestId('streak')).toContainText(/^1\s*day$/);
    expect(await readStore(page)).toMatchObject({ streak: 1, lastDailyNumber: 7 });
  });

  /** Seeds the guest store as if puzzle `lastDailyNumber` had been completed. */
  async function seedStreak(page: Page, streak: number, lastDailyNumber: number) {
    await page.evaluate(
      ([key, s, last]) =>
        localStorage.setItem(
          key as string,
          JSON.stringify({ v: 1, streak: s, maxStreak: s, lastDailyNumber: last, gamesPlayed: s, bestScore: 100, results: {}, inProgress: null, referralCode: null }),
        ),
      [STORE_KEY, streak, lastDailyNumber],
    );
    await page.reload();
  }

  test('yesterday completed: today extends the streak', async ({ page }) => {
    await openToday(page, { day: 7, clock: 'running' });
    await seedStreak(page, 3, 6);
    await expect(page.getByTestId('prerun-streak')).toContainText('3-day streak');
    await startRun(page);
    await play(page, 'Cat');
    await finishByTimeout(page);
    await expect(page.getByTestId('streak')).toContainText(/^4\s*days$/);
    expect(await readStore(page)).toMatchObject({ streak: 4, maxStreak: 4, lastDailyNumber: 7 });
  });

  test('a missed day restarts the streak at 1', async ({ page }) => {
    await openToday(page, { day: 7, clock: 'running' });
    await seedStreak(page, 3, 5);
    await expect(page.getByTestId('prerun-streak')).toHaveCount(0);
    await startRun(page);
    await play(page, 'Cat');
    await finishByTimeout(page);
    await expect(page.getByTestId('streak')).toContainText(/^1\s*day$/);
    expect(await readStore(page)).toMatchObject({ streak: 1, maxStreak: 3 });
  });

  test('consecutive days played in the browser build the streak (day 7 then day 8)', async ({ page }) => {
    test.slow(); // two full runs
    await openToday(page, { day: 7, time: '23:58:00', clock: 'running' });
    await startRun(page);
    await play(page, 'Cat');
    await finishByTimeout(page);
    await expect(page.getByTestId('streak')).toContainText(/^1\s*day$/);

    // Past local midnight: puzzle #8 (Longer · Animals).
    await page.clock.fastForward(5 * 60_000);
    await page.goto('/');
    await expect(page.getByTestId('pre-run')).toContainText('Puzzle #8');
    await expect(page.getByTestId('prerun-streak')).toContainText('1-day streak');
    await startRun(page);
    await play(page, 'Ox');
    await finishByTimeout(page);
    await expect(page.getByTestId('results-screen')).toContainText('Ascend #8');
    await expect(page.getByTestId('streak')).toContainText(/^2\s*days$/);
  });
});

test.describe('daily reset at local midnight', () => {
  test('the next visit after midnight shows the next puzzle, playable again', async ({ page }) => {
    test.slow(); // a full run plus three navigations
    await openToday(page, { day: 7, time: '23:59:00', clock: 'running' });
    await expect(page.getByTestId('pre-run')).toContainText('Puzzle #7');
    await startRun(page);
    await play(page, 'Cat');
    await finishByTimeout(page); // now ~00:00:00 on Dec 8 or just before

    await page.clock.fastForward(2 * 60_000);
    await page.goto('/');
    await expect(page.getByTestId('pre-run')).toContainText('Puzzle #8');
    await expect(page.getByTestId('start-button')).toBeVisible();

    // Yesterday's puzzle is now the archive; today's number plays.
    await page.goto('/puzzle/7');
    await expect(page.getByTestId('archive-coming-soon')).toBeVisible();
    await page.goto('/puzzle/8');
    await expect(page.getByTestId('start-button')).toBeVisible();
  });

  test('an open tab picks up the new puzzle when the player returns to it after midnight', async ({ page }) => {
    await openToday(page, { day: 7, time: '23:59:30', clock: 'running' });
    await expect(page.getByTestId('pre-run')).toContainText('Puzzle #7');
    await page.clock.fastForward(60_000);
    // Coming back to the tab (focus) re-reads the local day.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByTestId('pre-run')).toContainText('Puzzle #8');
  });

  test('a run in progress at midnight is not yanked away', async ({ page }) => {
    await openToday(page, { day: 7, time: '23:59:50', clock: 'running' });
    await startRun(page);
    await play(page, 'Cat');
    await page.clock.fastForward(12_000); // past midnight, ~13s left
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(gameScreen(page)).toHaveAttribute('data-status', 'running');
    await play(page, 'Dog');
    await expect(page.getByTestId('altitude')).toHaveText('2');
  });

  test('a run that crosses midnight still shows its own results when it ends', async ({ page }) => {
    // KNOWN BUG (App/UI, apps/web/src/routes/TodayRoute.tsx): once useLocalDay() has seen the new
    // day during the run (focus/visibility event), the effect that waits for `running` to turn
    // false swaps in the next day's PuzzleGate the instant the run ends. The result is recorded,
    // but the player never sees the results of the run they just finished: the screen jumps
    // straight to Puzzle #8's Start card. Remove test.fail() once fixed.
    test.fail();
    await openToday(page, { day: 7, time: '23:59:50', clock: 'running' });
    await startRun(page);
    await play(page, 'Cat');
    await page.clock.fastForward(12_000); // past midnight, run still going
    // The player switches away and back (or the window regains focus) during the run.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(gameScreen(page)).toHaveAttribute('data-status', 'running');

    // Let the clock run out: the player should see the results of the run they just played.
    await page.clock.fastForward(30_000);
    await expect(page.getByTestId('results-screen')).toBeVisible();
    await expect(page.getByTestId('results-screen')).toContainText('Ascend #7');
    await expect(page.getByTestId('results-altitude')).toHaveText('1');
  });
});
