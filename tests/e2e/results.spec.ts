/**
 * Results screen (guest): score, altitude, best combo, full chain, spoiler-free copy text,
 * guest account prompts. Puzzle #7 (Alphabetical · Animals), clock paused.
 */
import { advance, expect, expectedPoints, openToday, play, runOutClock, startRun, test } from './helpers.ts';

const CHAIN = ['Aardvark', 'Alligator', 'Bear', 'Beaver', 'Dolphin'];

test('results show score, altitude, best combo and the whole chain', async ({ page }) => {
  await openToday(page, { day: 7 });
  await startRun(page);
  for (const a of CHAIN) {
    await advance(page, 4_000); // never fast, to keep the arithmetic simple
    await play(page, a);
  }
  await runOutClock(page);

  const expected =
    expectedPoints(1) + expectedPoints(2, { combo: 1 }) + expectedPoints(3, { combo: 2 }) + expectedPoints(4, { combo: 3 }) + expectedPoints(5);
  const results = page.getByTestId('results-screen');
  await expect(page.getByTestId('results-score')).toHaveText(expected.toLocaleString('en-US'));
  await expect(page.getByTestId('results-altitude')).toHaveText('5');
  await expect(results).toContainText('You reached the Skyscrapers');
  await expect(page.getByTestId('results-combo')).toContainText('×2');
  await expect(results).toContainText('Ascend #7');

  // Full chain, summit first.
  const rows = page.getByTestId('chain-item');
  await expect(rows).toHaveCount(CHAIN.length);
  for (const [k, form] of [...CHAIN].reverse().entries()) await expect(rows.nth(k)).toContainText(form);
});

test('a run with no answers reports Street Level and an empty climb', async ({ page }) => {
  await openToday(page, { day: 7 });
  await startRun(page);
  await runOutClock(page);
  await expect(page.getByTestId('results-score')).toHaveText('0');
  await expect(page.getByTestId('results-altitude')).toHaveText('0');
  await expect(page.getByTestId('results-combo')).toContainText('—');
  await expect(page.getByTestId('chain-item')).toHaveCount(0);
});

test('guest results show the invite note and no invite controls', async ({ page }) => {
  await openToday(page, { day: 7 });
  await startRun(page);
  await play(page, 'Lion');
  await runOutClock(page);
  await expect(page.getByTestId('invite-guest-note')).toHaveText('Create an account to invite friends');
  await expect(page.getByTestId('invite-friends')).toHaveCount(0);
  await expect(page.getByTestId('invite-email')).toHaveCount(0);
  // Fixture mode has no accounts (data.auth.available = false), so the "Create an account to
  // keep your streak…" card is not offered here; tests/e2e/supabase/ checks it with a backend.
  await expect(page.getByTestId('account-prompt')).toHaveCount(0);
});

test('"Copy result" copies a spoiler-free summary', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL! });
  await openToday(page, { day: 7 });
  await startRun(page);
  for (const a of CHAIN) {
    await advance(page, 4_000);
    await play(page, a);
  }
  await runOutClock(page);

  const score = await page.getByTestId('results-score').textContent();
  await page.getByTestId('copy-result').click();
  await expect(page.getByTestId('copy-result')).toHaveText('Copied');
  const text = await page.evaluate(() => navigator.clipboard.readText());

  expect(text).toContain('Ascend #7');
  expect(text).toContain(`Score ${score}`);
  expect(text).toMatch(/Altitude 5 · Skyscrapers/);
  expect(text).toContain('Best combo ×2');

  // No spoilers: no category, rule, or answers.
  const lower = text.toLowerCase();
  for (const spoiler of ['animal', 'alphabet', ...CHAIN.map((c) => c.toLowerCase())]) {
    expect(lower, `share text leaks "${spoiler}"`).not.toContain(spoiler);
  }
});
