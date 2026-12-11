/**
 * prefers-reduced-motion: the game still gives feedback (reason text + flash class) and
 * never crashes. Uncaught page errors fail every test via the auto fixture in helpers.ts.
 */
import { answerInput, expect, expectRejected, openToday, play, runOutClock, startRun, test } from './helpers.ts';

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('rejections still give feedback with reduced motion', async ({ page }) => {
  await openToday(page, { day: 7 });
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  await startRun(page);

  await play(page, 'Moose');
  await expectRejected(page, "'Moose' isn't in Animals");
  await play(page, 'Lion');
  await play(page, 'Cat');
  await expectRejected(page, "Must come after 'Lion' alphabetically");
  await play(page, 'Lion');
  await expectRejected(page, "Already used 'Lion'");
  await expect(answerInput(page)).toBeFocused();

  // Accepted answers and the end of the run work too.
  await play(page, 'Tiger');
  await expect(page.getByTestId('last-answer-form')).toHaveText('Tiger');
  await runOutClock(page);
  await expect(page.getByTestId('results-altitude')).toHaveText('2');
});
