/**
 * Mobile layout checks (step 10 mobile QA): no horizontal overflow on any route at the
 * narrowest supported width (320px, iPhone SE), 44x44 CSS px tap targets on the core screens,
 * and the answer input staying visible on short viewports. Runs in the `mobile` project only.
 *
 * The test.fail() cases are known bugs found in the QA pass; they flip to "unexpectedly
 * passed" once fixed, so the marker can be dropped.
 */
import type { Page } from '@playwright/test';
import { answerInput, expect, openAt, openToday, play, runOutClock, startRun, test } from './helpers.ts';

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'mobile-only layout checks');
});

const MIN_TAP = 44;

/** Horizontal overflow of the document (the page can be scrolled sideways). */
async function horizontalOverflow(page: Page): Promise<{ scrollWidth: number; clientWidth: number }> {
  return page.evaluate(() => ({
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    clientWidth: document.documentElement.clientWidth,
  }));
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const o = await horizontalOverflow(page);
  expect(o.scrollWidth, `page scrolls sideways (${o.scrollWidth} > ${o.clientWidth})`).toBeLessThanOrEqual(o.clientWidth);
}

/** Visible interactive elements smaller than 44x44 CSS px (the decorative scene excluded). */
async function smallTapTargets(page: Page): Promise<string[]> {
  return page.evaluate((min) => {
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [tabindex]:not([tabindex="-1"])';
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (el.closest('[aria-hidden="true"], .sr-only')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < min - 0.5 || r.height < min - 0.5) {
        const id = el.getAttribute('data-testid');
        out.push(`${el.tagName.toLowerCase()}${id ? `[${id}]` : ''} "${(el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
    }
    return out;
  }, MIN_TAP);
}

/** Whether the element's box lies inside the given visible height. */
async function insideHeight(page: Page, testId: string, height: number): Promise<{ top: number; bottom: number; height: number }> {
  const box = await page.getByTestId(testId).boundingBox();
  expect(box, `${testId} is rendered`).not.toBeNull();
  return { top: Math.round(box!.y), bottom: Math.round(box!.y + box!.height), height };
}

test.describe('320px wide (iPhone SE)', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  for (const path of ['/account', '/friends', '/i/abcdefghjk', '/puzzle/1', '/puzzle/999', '/admin', '/no-such-page']) {
    test(`${path} has no horizontal overflow`, async ({ page }) => {
      await openAt(page, { path });
      await expect(page.locator('main, [data-testid], h1').first()).toBeVisible({ timeout: 15_000 });
      await expectNoHorizontalOverflow(page);
    });
  }

  test('pre-run, game and results: no horizontal overflow and 44px tap targets', async ({ page }) => {
    test.slow();
    await openToday(page);
    await expectNoHorizontalOverflow(page);
    expect(await smallTapTargets(page), 'pre-run tap targets').toEqual([]);

    await startRun(page);
    await play(page, 'Cat');
    await play(page, 'Dog');
    await expectNoHorizontalOverflow(page);
    expect(await smallTapTargets(page), 'game tap targets').toEqual([]);

    await runOutClock(page, 60_000);
    await expectNoHorizontalOverflow(page);
    expect(await smallTapTargets(page), 'results tap targets').toEqual([]);
  });

  test('results with long answers have no horizontal overflow', async ({ page }) => {
    test.slow();
    await openToday(page);
    await startRun(page);
    await play(page, 'Cat');
    await runOutClock(page, 60_000);
    // Swap the stored chain for 40-character answers and reload the results.
    await page.evaluate(() => {
      const key = 'ascend:v1';
      const s = JSON.parse(localStorage.getItem(key)!);
      const id = Object.keys(s.results)[0]!;
      const forms = ["Lady and the Tramp II: Scamp's Adventure", 'Korea Aerospace Industries KF-21 Boramae', 'Chongqing Jiangbei International Airport'];
      s.results[id].chain = forms.map((form, i) => ({ itemId: `long${i}`, form, typed: form, atMs: 1000 + i * 900, tight: i === 1, points: { base: 100, tight: i === 1 ? 50 : 0, comboMultiplier: i === 1 ? 2.5 : 0, speed: 25, total: 12345 } }));
      s.results[id].altitude = forms.length;
      localStorage.setItem(key, JSON.stringify(s));
    });
    await page.reload();
    await expect(page.getByTestId('chain-item')).toHaveCount(3, { timeout: 15_000 });
    await expect(page.getByTestId('chain-item').first()).toContainText('Chongqing Jiangbei International Airport');
    await expectNoHorizontalOverflow(page);
  });

  test('account and friends: 44px tap targets', async ({ page }) => {
    // Known bug (App/UI): "Back to today's puzzle" is an inline 150x17 link on /account and a
    // 40px-tall .btn--link on /friends (signed in, every .btn--link is 40px tall).
    test.fail();
    for (const path of ['/account', '/friends']) {
      await openAt(page, { path });
      await expect(page.locator('h1').first()).toBeVisible({ timeout: 15_000 });
      expect(await smallTapTargets(page), `${path} tap targets`).toEqual([]);
    }
  });

  test('on-screen keyboard (visual viewport at 55%) keeps the input, timer and answer to beat visible', async ({ page }) => {
    // Known bug (App/UI): the play stack doesn't shrink, so on a 320x568 phone the input ends
    // below the area the keyboard leaves visible (input bottom ~362px vs 312px visible).
    test.fail();
    await openToday(page);
    await startRun(page);
    await play(page, 'Cat');
    const visible = await page.evaluate(() => {
      const h = Math.round(innerHeight * 0.55);
      Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => h });
      window.visualViewport!.dispatchEvent(new Event('resize'));
      return h;
    });
    await page.clock.runFor(100);
    await expect(page.locator('.game__overlay')).toHaveClass(/is-keyboard/);
    for (const id of ['timer', 'last-answer', 'answer-input']) {
      const b = await insideHeight(page, id, visible);
      expect(b.top, `${id} top`).toBeGreaterThanOrEqual(0);
      expect(b.bottom, `${id} bottom inside the visible ${visible}px`).toBeLessThanOrEqual(visible);
    }
  });
});

test.describe('short landscape phone (740x360)', () => {
  test.use({ viewport: { width: 740, height: 360 } });

  test('the answer input is visible while playing', async ({ page }) => {
    // Known bug (App/UI): the input sits at ~345-393px, below the 360px viewport, and the
    // overlay can't scroll, so the player types blind.
    test.fail();
    await openToday(page);
    await expectNoHorizontalOverflow(page);
    await startRun(page);
    await play(page, 'Cat');
    await expect(answerInput(page)).toBeInViewport({ ratio: 1 });
  });
});
