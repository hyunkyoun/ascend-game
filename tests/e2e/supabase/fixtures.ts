/**
 * Fixtures for the signed-in flows against the local Supabase stack.
 *
 * - Skips every test (with the reason) when no usable .env is found or the stack isn't up.
 * - `users`: throwaway accounts created through the service role (email pre-confirmed) and
 *   accounts created through the UI are all deleted after the test (auth.admin.deleteUser;
 *   results, friendships and invites cascade). The database is never reset.
 * - Real time only: the server checks run timestamps against its own clock, so these tests
 *   never fake the browser clock. A run with one answer takes ~25s of wall time.
 * - Auth rate limit: the local stack allows 30 sign-ins/sign-ups per 5 minutes per IP; this
 *   project uses about 15 per run, so don't loop it back to back.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';
import { expect, test as base, type Browser, type Page } from '@playwright/test';
import { loadSupabaseEnv, supabaseUnavailableReason } from '../support/supabaseEnv.ts';

export { expect };

/** The app's guest/local store key (apps/web/src/storage/localStore.ts). */
export const STORE_KEY = 'ascend:v1';

export interface TestUser {
  id: string;
  email: string;
  password: string;
  username: string | null;
}

export interface TodayPuzzle {
  id: string;
  number: number;
  date: string;
  categoryName: string;
  /** Names from the answer list; the first answer of a run is always valid. */
  answers: string[];
}

let unavailable: Promise<string | null> | null = null;
const reason = () => (unavailable ??= supabaseUnavailableReason());

/** Short random suffix for unique emails and usernames (usernames: 3-20 of [A-Za-z0-9_]). */
export const uniq = () => randomBytes(5).toString('hex');

export function adminClient(): SupabaseClient {
  const env = loadSupabaseEnv();
  if (!env) throw new Error('No Supabase env');
  return createClient(env.url, env.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

export class UserFactory {
  private readonly ids = new Set<string>();
  private readonly usernames = new Set<string>();
  constructor(private readonly admin: SupabaseClient) {}

  /** A confirmed account with a password and (by default) a username. */
  async create(opts: { username?: string | null } = {}): Promise<TestUser> {
    const username = opts.username === undefined ? `e2e_${uniq()}` : opts.username;
    const email = `e2e-${uniq()}@example.com`;
    const password = `pw-${uniq()}-${uniq()}`;
    const { data, error } = await this.admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: username ? { username } : {},
    });
    if (error || !data.user) throw new Error(`createUser failed: ${error?.message}`);
    this.ids.add(data.user.id);
    return { id: data.user.id, email, password, username };
  }

  /** Accounts the test creates through the UI: deleted by username afterwards. */
  track(username: string): void {
    this.usernames.add(username);
  }

  /** Accounts the test creates through the UI: deleted by email afterwards (works even if no username was ever set). */
  trackEmail(email: string): void {
    this.emails.add(email.toLowerCase());
  }

  private readonly emails = new Set<string>();

  async profileByUsername(username: string): Promise<{ id: string; username: string; referred_by: string | null } | null> {
    const { data } = await this.admin.from('profiles').select('id, username, referred_by').eq('username', username).maybeSingle();
    return data as { id: string; username: string; referred_by: string | null } | null;
  }

  async cleanup(): Promise<void> {
    for (const name of this.usernames) {
      const p = await this.profileByUsername(name).catch(() => null);
      if (p) this.ids.add(p.id);
    }
    if (this.emails.size > 0) {
      // Local stack: a few hundred users at most, so one page is enough.
      const { data } = await this.admin.auth.admin.listUsers({ page: 1, perPage: 1000 }).catch(() => ({ data: null }));
      for (const u of data?.users ?? []) if (u.email && this.emails.has(u.email.toLowerCase())) this.ids.add(u.id);
    }
    for (const id of this.ids) {
      await this.admin.auth.admin.deleteUser(id).catch(() => {});
    }
  }
}

function utcDateKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export async function loadTodayPuzzle(admin: SupabaseClient): Promise<TodayPuzzle> {
  const date = utcDateKey();
  const { data: p, error } = await admin.from('puzzles').select('id, number, date, category_id').eq('date', date).maybeSingle();
  if (error || !p) throw new Error(`No puzzle scheduled for ${date} in the local database`);
  const { data: cat } = await admin.from('categories').select('name').eq('id', p.category_id).single();
  const { data: list } = await admin.from('answer_lists').select('items').eq('category_id', p.category_id).single();
  const answers = ((list?.items ?? []) as { name: string }[]).map((i) => i.name);
  if (answers.length === 0) throw new Error(`Empty answer list for ${p.category_id}`);
  return { id: p.id, number: p.number, date: p.date, categoryName: cat?.name ?? '', answers };
}

type Fixtures = { admin: SupabaseClient; users: UserFactory; today: TodayPuzzle; stack: void };

export const test = base.extend<Fixtures>({
  stack: [
    async ({}, use, testInfo) => {
      const r = await reason();
      testInfo.skip(r !== null, `Supabase project skipped: ${r}`);
      // A run very close to UTC midnight could straddle two daily puzzles.
      const now = new Date();
      const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
      testInfo.skip(minutes < 2 || minutes > 1435, 'Too close to UTC midnight for a daily-run test');
      await use();
    },
    { auto: true },
  ],
  admin: async ({}, use) => {
    await use(adminClient());
  },
  users: async ({ admin }, use) => {
    const f = new UserFactory(admin);
    await use(f);
    await f.cleanup();
  },
  today: async ({ admin }, use) => {
    await use(await loadTodayPuzzle(admin));
  },
});

/** Signs in through the account page and waits for the dashboard. */
export async function signIn(page: Page, user: TestUser): Promise<void> {
  await page.goto('/account');
  await expect(page.getByTestId('auth-forms')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('tab-sign-in').click();
  await page.getByTestId('auth-email').fill(user.email);
  await page.getByTestId('auth-password').fill(user.password);
  await page.getByTestId('auth-submit').click();
  await expect(page.getByTestId('auth-error')).toHaveCount(0);
  await expect(page.getByTestId(user.username ? 'account-dashboard' : 'account-onboarding')).toBeVisible({ timeout: 20_000 });
}

/** A fresh browser context (another device) signed in as `user`. */
export async function newDevice(browser: Browser, baseURL: string | undefined, user: TestUser): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, timezoneId: 'UTC', locale: 'en-US' });
  const page = await ctx.newPage();
  await signIn(page, user);
  return page;
}

/**
 * Fills the sign-up form on /account (email, username, password) and submits it. The new
 * account is registered with `users` for deletion after the test.
 */
export async function signUpViaUi(page: Page, users: UserFactory, opts: { email: string; username: string; password: string }): Promise<void> {
  users.trackEmail(opts.email);
  await expect(page.getByTestId('auth-forms')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('tab-sign-up').click();
  await page.getByTestId('auth-email').fill(opts.email);
  await page.getByTestId('auth-username').fill(opts.username);
  await page.getByTestId('auth-password').fill(opts.password);
  await page.getByTestId('auth-submit').click();
}

/** Starts today's run, plays the given answers and waits (real time) for the results. */
export async function playDailyRun(page: Page, answers: string[]): Promise<number> {
  await page.goto('/');
  await page.getByTestId('start-button').click();
  await expect(page.getByTestId('game-screen')).toHaveAttribute('data-status', 'running');
  for (const a of answers) {
    const input = page.getByTestId('answer-input');
    await input.fill(a);
    await input.press('Enter');
    await expect(input).toHaveValue('');
  }
  await expect(page.getByTestId('altitude')).toHaveText(String(answers.length));
  // 20s + 5s per answer of wall time, plus the results beat.
  await expect(page.getByTestId('results-screen')).toBeVisible({ timeout: 20_000 + 5_000 * answers.length + 20_000 });
  return Number((await page.getByTestId('results-score').textContent())!.replace(/[^\d]/g, ''));
}

export interface ServerResult {
  score: number;
  altitude: number;
  chain: { form: string }[];
}

/** Polls for the user's stored daily result (submission is asynchronous). */
export async function serverResult(admin: SupabaseClient, userId: string, puzzleId: string): Promise<ServerResult> {
  let found: ServerResult | null = null;
  await expect
    .poll(
      async () => {
        const { data } = await admin.from('results').select('score, altitude, chain').eq('user_id', userId).eq('puzzle_id', puzzleId).maybeSingle();
        found = (data as ServerResult | null) ?? null;
        return found !== null;
      },
      { timeout: 30_000, message: 'result should reach the server' },
    )
    .toBe(true);
  return found!;
}

/** Makes two users friends directly (service role), for tests that aren't about requests. */
export async function makeFriends(admin: SupabaseClient, a: TestUser, b: TestUser): Promise<void> {
  const [user_a, user_b] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
  const { error } = await admin.from('friendships').insert({ user_a, user_b, source: 'request' });
  if (error) throw new Error(`friendship insert failed: ${error.message}`);
}
