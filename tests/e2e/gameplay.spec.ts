/**
 * Core run rules: hidden category, timer, accept/reject feedback, scoring and popups, focus.
 * Puzzle #7 (2026-12-07): Alphabetical · Animals. Clock paused: time only moves via advance()
 * (clock.fastForward) and the one-frame runFor() inside expectTimer.
 */
import {
  activeTestId,
  advance,
  answerInput,
  expect,
  expectedPoints,
  expectPopups,
  expectRejected,
  expectScore,
  expectTimer,
  FRAME_MS,
  gameScreen,
  openToday,
  play,
  readScore,
  runOutClock,
  startRun,
  test,
} from './helpers.ts';

test.beforeEach(async ({ page }) => {
  await openToday(page, { day: 7 });
});

test('category stays hidden until Start, then the run begins with the input focused', async ({ page }) => {
  const screen = gameScreen(page);
  await expect(screen).toHaveAttribute('data-status', 'ready');
  await expect(page.getByTestId('pre-run')).toContainText('Puzzle #7');
  await expect(page.getByTestId('category-card')).toHaveCount(0);
  await expect(answerInput(page)).toHaveCount(0);
  // Neither the category nor the rule leaks anywhere on the page before Start.
  await expect(page.locator('body')).not.toContainText('Animals');
  await expect(page.locator('body')).not.toContainText('alphabet');
  // ...not even in hidden markup (screen-reader text, attributes) or the tab title.
  const html = await page.evaluate(() => document.documentElement.outerHTML.replace(/<script[\s\S]*?<\/script>/g, ''));
  expect(html).not.toMatch(/animal/i);
  expect(html).not.toMatch(/alphabet/i);
  expect(await page.title()).not.toMatch(/animal/i);

  await startRun(page);
  const card = page.getByTestId('category-card');
  await expect(card).toContainText('Animals');
  await expect(card).toContainText('Each answer must come later in the alphabet than your last.');
  await expect(answerInput(page)).toBeFocused();
  expect(await activeTestId(page)).toBe('answer-input');
});

test('timer: starts at 20s, +5s per correct answer, -1s per wrong one, no cap, ends at 0', async ({ page }) => {
  test.slow(); // many steps, each waiting on the page; give a loaded machine room
  await startRun(page);
  // Painted on Start, before any time passes.
  await expect(page.getByTestId('timer')).toHaveText('20');

  // Elapsed time is tracked in comments (each expectTimer adds a 20ms frame).
  await advance(page, 500);
  await expectTimer(page, '19'); // 19.48 left

  await play(page, 'Aardvark'); // correct: +5
  await expectTimer(page, '24'); // 24.46

  await play(page, 'Zebroid'); // unknown: -1
  await expectTimer(page, '23'); // 23.44
  await play(page, 'Aardvark'); // duplicate: -1
  await expectTimer(page, '22'); // 22.42
  await play(page, 'Bear'); // correct: +5
  await play(page, 'Alligator'); // rule-breaking (not after Bear): -1
  await expectTimer(page, '26'); // 26.40

  // No cap: keep answering well past the starting 20 seconds.
  for (const a of ['Camel', 'Dog', 'Eagle', 'Fox', 'Giraffe']) await play(page, a);
  await expectTimer(page, '51'); // 51.38

  // Under 5 seconds the clock shows tenths and turns urgent.
  await advance(page, 47_000);
  await expectTimer(page, '4.3'); // 4.36
  await expect(page.locator('.hud-timer')).toHaveClass(/is-urgent/);

  await advance(page, 4_000);
  await expectTimer(page, '0.3'); // 0.34
  await expect(gameScreen(page)).toHaveAttribute('data-status', 'running');

  // The run ends when the timer hits 0.
  await advance(page, 400);
  await page.clock.runFor(FRAME_MS);
  await expect(gameScreen(page)).toHaveAttribute('data-status', 'ended');
  await expect(page.getByTestId('timer')).toHaveText('0.0');
  await expect(answerInput(page)).toBeDisabled();
});

test('accepted answers update the answer to beat, the score and the altitude', async ({ page }) => {
  await startRun(page);
  await expect(page.getByTestId('last-answer')).toContainText('Any animal to start');
  await expect(page.getByTestId('score')).toHaveText('0');
  await expect(page.getByTestId('altitude')).toHaveText('0');

  await play(page, 'Cougar');
  await expect(page.getByTestId('last-answer-form')).toHaveText('Cougar');
  await expect(page.getByTestId('altitude')).toHaveText('1');
  await expect(page.getByTestId('score')).not.toHaveText('0');

  // Answers are matched case-insensitively and plurals map to the singular form.
  await play(page, 'wolves');
  await expect(page.getByTestId('last-answer-form')).toHaveText('Wolf');
  await expect(page.getByTestId('altitude')).toHaveText('2');
});

test('rejects unknown, rule-breaking and duplicate answers with a reason and a shake', async ({ page }) => {
  await startRun(page);
  await play(page, 'Cougar');
  const score = await readScore(page);

  await play(page, 'Zebroid');
  await expectRejected(page, "'Zebroid' isn't in Animals");
  await expect(page.getByTestId('popup')).toHaveText(['−1s']);

  await play(page, 'Bear');
  await expectRejected(page, "Must come after 'Cougar' alphabetically");

  // Same item by another name (Puma is an alias of Cougar) is a duplicate.
  await play(page, 'Puma');
  await expectRejected(page, "Already used 'Cougar'");
  await play(page, 'cougar');
  await expectRejected(page, "Already used 'Cougar'");

  // None of that moved the chain or the score.
  await expect(page.getByTestId('last-answer-form')).toHaveText('Cougar');
  await expect(page.getByTestId('altitude')).toHaveText('1');
  expect(await readScore(page)).toBe(score);

  // The input stays usable and focused after rejections.
  await expect(answerInput(page)).toBeFocused();
  await play(page, 'Dog');
  await expect(page.getByTestId('last-answer-form')).toHaveText('Dog');
  // An accepted answer clears the reject reason.
  await expect(page.getByTestId('reject-message')).toHaveText('');
});

test('empty submits are ignored (no penalty)', async ({ page }) => {
  await startRun(page);
  await advance(page, 500);
  await answerInput(page).fill('   ');
  await answerInput(page).press('Enter');
  await expectTimer(page, '19'); // 19.48: no -1s
  await expect(answerInput(page)).toBeFocused();
  await expect(page.getByTestId('reject-message')).toHaveText('');
});

test('scoring: base 100+10(n-1), tight +50 with combo multiplier, fast +25, popups', async ({ page }) => {
  test.slow(); // a full run with many steps
  await startRun(page);
  let total = 0;

  // 1. Aardvark at 0.5s: first answer is never tight; fast (<= 3s from start).
  await advance(page, 500);
  await play(page, 'Aardvark');
  total += expectedPoints(1, { fast: true });
  await expectScore(page, total); // 125
  await expectPopups(page, ['+100', 'FAST +25', '+5s'], ['TIGHT', 'COMBO']);

  // 2. Alligator 4s later: same first letter = tight (combo ×1, no COMBO popup), not fast.
  await advance(page, 4_000);
  await play(page, 'Alligator');
  total += expectedPoints(2, { combo: 1 });
  await expectScore(page, total);
  await expectPopups(page, ['+110', 'TIGHT +50'], ['COMBO', 'FAST']);

  // 3. Bear: next letter = tight, 2nd in a row -> ×1.5.
  await advance(page, 4_000);
  await play(page, 'Bear');
  total += expectedPoints(3, { combo: 2 });
  await expectScore(page, total);
  await expectPopups(page, ['+120', 'TIGHT +75', 'COMBO ×1.5'], ['FAST']);

  // A wrong answer in between doesn't break the combo (PLAN §4).
  await play(page, 'Unicorn');
  await expectRejected(page, /isn't in Animals/);

  // 4. Beaver exactly 3.000s after Bear: tight ×2 and still fast (the window is inclusive).
  await advance(page, 3_000);
  await play(page, 'Beaver');
  total += expectedPoints(4, { combo: 3, fast: true });
  await expectScore(page, total);
  await expectPopups(page, ['+130', 'TIGHT +100', 'COMBO ×2', 'FAST +25']);
  await expect(page.getByTestId('popup').filter({ hasText: 'COMBO ×2' })).toBeVisible();

  // 5. Giraffe 3.001s later: not tight (b -> g), not fast; resets the combo.
  await advance(page, 3_001);
  await play(page, 'Giraffe');
  total += expectedPoints(5);
  await expectScore(page, total);
  await expectPopups(page, ['+140', '+5s'], ['TIGHT', 'COMBO', 'FAST']);

  // 6. Goose: tight again, combo restarted at ×1.
  await advance(page, 5_000);
  await play(page, 'Goose');
  total += expectedPoints(6, { combo: 1 });
  await expectScore(page, total);
  await expectPopups(page, ['+150', 'TIGHT +50'], ['COMBO', 'FAST']);
  await expect(page.getByTestId('altitude')).toHaveText('6');

  await runOutClock(page);
  await expect(page.getByTestId('results-score')).toHaveText(total.toLocaleString('en-US'));
  await expect(page.getByTestId('results-combo')).toContainText('×2');
});

test('the input keeps focus after every submit', async ({ page }) => {
  await startRun(page);
  for (const answer of ['Bear', 'Aardvark' /* rule */, 'Bear' /* duplicate */, 'Nope' /* unknown */, 'Camel']) {
    await play(page, answer);
    await expect(answerInput(page)).toBeFocused();
    expect(await activeTestId(page)).toBe('answer-input');
  }
});
