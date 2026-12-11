/**
 * Shared helpers for the Ascend playthrough tests (guest flows, fixture data).
 *
 * Time model
 * - playwright.config.ts pins VITE_LAUNCH_DATE=2026-12-01 (Ascend #1) and the browser time zone
 *   (America/Los_Angeles, UTC-8 in December), so the puzzle shown only depends on the faked clock.
 * - Fixture rotation (apps/web/src/data/fixture/fixturePuzzleSource.ts):
 *     #7  2026-12-07  Alphabetical · Animals
 *     #8  2026-12-08  Longer       · Animals
 *     #9  2026-12-09  Newer        · Films
 *     #10 2026-12-10  Alphabetical · Films
 * - Two clock modes:
 *   'paused'  : clock.install + pauseAt after load; time only moves with clock.runFor(). Exact timer
 *               and speed-bonus checks. Do NOT reload in this mode: Playwright restarts
 *               performance.now() on a new document but keeps the paused Date, so the app's
 *               monotonic clock (timeOrigin + performance.now()) would disagree with Date.now().
 *   'running' : clock.install only; time flows in real time and jumps with clock.fastForward().
 *               Consistent across reloads/navigation, so it's used for resume and midnight tests.
 */
import { expect, test as base, type Locator, type Page } from '@playwright/test';

export const LAUNCH_DATE = '2026-12-01';
/** America/Los_Angeles in December. */
export const TZ_OFFSET = '-08:00';
export const STORE_KEY = 'ascend:v1';

/** Local wall-clock time on a December 2026 day. */
export function localTime(day: number, hhmmss = '09:00:00'): Date {
  return new Date(`2026-12-${String(day).padStart(2, '0')}T${hhmmss}${TZ_OFFSET}`);
}

/** The puzzle number for a December 2026 day (launch is Dec 1 = #1). */
export const puzzleNumberForDay = (day: number) => day;

/**
 * Test fixture: fails any test where the page throws an uncaught error, so "no crash" is
 * checked everywhere, not just where it's asserted.
 */
export const test = base.extend<{ pageErrors: Error[] }>({
  pageErrors: [
    async ({ page }, use) => {
      const errors: Error[] = [];
      page.on('pageerror', (e) => errors.push(e));
      await use(errors);
      expect(errors.map((e) => e.message), 'uncaught page errors').toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export interface OpenOptions {
  /** Day of December 2026 (default 7: Alphabetical · Animals). */
  day?: number;
  /** Local time of day, "HH:MM:SS". */
  time?: string;
  /** Path to open (default "/"). */
  path?: string;
  clock?: 'paused' | 'running';
}

/** Installs the fake clock at the given local time and opens the page. */
export async function openAt(page: Page, opts: OpenOptions = {}): Promise<Date> {
  const { day = 7, time = '09:00:00', path = '/', clock = 'paused' } = opts;
  const t0 = localTime(day, time);
  await page.clock.install({ time: t0 });
  await page.goto(path);
  if (clock === 'paused') {
    // Freeze well after page load; the date doesn't change (all tests run far from midnight).
    await page.clock.pauseAt(new Date(t0.getTime() + 30_000));
  }
  return t0;
}

/** Opens today's puzzle and waits for the pre-run screen. */
export async function openToday(page: Page, opts: OpenOptions = {}): Promise<void> {
  await openAt(page, opts);
  await expect(page.getByTestId('start-button')).toBeVisible({ timeout: CLOCK_EXPECT_TIMEOUT });
}

export const gameScreen = (page: Page) => page.getByTestId('game-screen');
export const answerInput = (page: Page) => page.getByTestId('answer-input');

/** Presses Start and waits until the run is live. */
export async function startRun(page: Page): Promise<void> {
  await page.getByTestId('start-button').click();
  await expect(gameScreen(page)).toHaveAttribute('data-status', 'running', { timeout: CLOCK_EXPECT_TIMEOUT });
  await expect(answerInput(page)).toBeEnabled({ timeout: CLOCK_EXPECT_TIMEOUT });
}

/** Types an answer and submits it with Enter (the input keeps focus, like a real player). */
export async function play(page: Page, answer: string): Promise<void> {
  const input = answerInput(page);
  await input.fill(answer);
  await input.press('Enter');
  await expect(input).toHaveValue('', { timeout: CLOCK_EXPECT_TIMEOUT });
}

/** The timer as a number of seconds ("24" -> 24, "4.3" -> 4.3). */
export async function readTimer(page: Page): Promise<number> {
  const text = (await page.getByTestId('timer').textContent())?.trim() ?? '';
  const value = Number(text);
  if (text === '' || Number.isNaN(value)) throw new Error(`Unreadable timer: "${text}"`);
  return value;
}

/** One animation frame of fake time. */
export const FRAME_MS = 20;

/**
 * Timeout for expectations that wait on the fake clock or on app work it triggers. Generous on
 * purpose: on a loaded machine (other browsers, builds) the page can lag well behind the test.
 */
export const CLOCK_EXPECT_TIMEOUT = 15_000;

/**
 * Jumps the fake clock forward by exactly `ms`. Uses clock.fastForward (due timers fire at most
 * once) rather than runFor, which would execute every animation frame in between: thousands of
 * frames of scene animation per call, which starves the page on a busy machine.
 */
export async function advance(page: Page, ms: number): Promise<void> {
  await page.clock.fastForward(ms);
}

/**
 * Checks the timer text. The timer is painted from requestAnimationFrame, which (with a paused
 * fake clock) only fires when time moves, so this advances the clock by one frame (FRAME_MS)
 * first. Tests keep the clock half a second off whole seconds so the frame never changes the
 * displayed (rounded-down) second.
 */
export async function expectTimer(page: Page, text: string | RegExp): Promise<void> {
  await page.clock.runFor(FRAME_MS);
  await expect(page.getByTestId('timer')).toHaveText(text, { timeout: CLOCK_EXPECT_TIMEOUT });
}

/** Parses "1,234" style numbers. */
export const parseNumber = (s: string | null) => Number((s ?? '').replace(/[^\d-]/g, ''));

export async function readScore(page: Page): Promise<number> {
  return parseNumber(await page.getByTestId('score').textContent());
}

/** Texts of the floating popups currently on screen (both the timer and the points layer). */
export async function popupTexts(page: Page): Promise<string[]> {
  return (await page.getByTestId('popup').allTextContents()).map((t) => t.trim());
}

/**
 * Waits until the popups on screen include every text in `include` and none starting with a
 * prefix in `exclude`. Popups are set from an effect one render after the answer lands, so
 * this retries instead of reading once.
 */
export async function expectPopups(page: Page, include: string[], exclude: string[] = []): Promise<void> {
  await expect
    .poll(async () => {
      const texts = await popupTexts(page);
      const ok = include.every((t) => texts.includes(t)) && !texts.some((t) => exclude.some((p) => t.startsWith(p)));
      return ok ? 'ok' : texts;
    }, {
      message: `popups should include ${JSON.stringify(include)} and nothing starting with ${JSON.stringify(exclude)}`,
      timeout: CLOCK_EXPECT_TIMEOUT,
    })
    .toBe('ok');
}

/** Score in the HUD, formatted like the app ("1,234"). Retries. */
export async function expectScore(page: Page, score: number): Promise<void> {
  await expect(page.getByTestId('score')).toHaveText(score.toLocaleString('en-US'), { timeout: CLOCK_EXPECT_TIMEOUT });
}

/**
 * Lets the run's clock run out and waits for the results screen. Works in both clock modes and
 * never depends on real time passing: it keeps jumping the fake clock until the run has ended
 * (the run can have any amount of time banked) and the results, which slide in after a short
 * setTimeout beat, are on screen.
 */
export async function runOutClock(page: Page, firstJumpMs = 5_000): Promise<void> {
  const results = page.getByTestId('results-screen');
  await advance(page, firstJumpMs);
  await expect(async () => {
    if (await results.isVisible()) return;
    await advance(page, 10_000);
    await expect(results).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: CLOCK_EXPECT_TIMEOUT * 2 });
  await expect(gameScreen(page)).toHaveAttribute('data-status', 'ended');
}

/** The focused element's data-testid (document.activeElement). */
export async function activeTestId(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null);
}

/** Reads the guest store from localStorage. */
export async function readStore(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  }, STORE_KEY);
}

/** Expected points for an accepted answer (spec: 100 + 10(n-1), tight +50×combo, fast +25). */
export function expectedPoints(n: number, opts: { combo?: number; fast?: boolean } = {}): number {
  const multipliers = [1, 1.5, 2, 2.5, 3];
  const tight = opts.combo ? Math.round(50 * multipliers[Math.min(opts.combo, 5) - 1]!) : 0;
  return 100 + 10 * (n - 1) + tight + (opts.fast ? 25 : 0);
}

/** Asserts the reject feedback: a reason is shown and the field gets its shake/flash class. */
export async function expectRejected(page: Page, reason: string | RegExp): Promise<void> {
  await expect(page.getByTestId('reject-message')).toHaveText(reason);
  await expect(answerField(page)).toHaveClass(/is-rejected/);
}

export const answerField = (page: Page): Locator => page.locator('.answer__field');
