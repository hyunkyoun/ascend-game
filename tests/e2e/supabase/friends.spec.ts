/** Friends: requests, spoiler-safe "today" board, and referral auto-friending (local stack). */
import { createClient } from '@supabase/supabase-js';
import { loadSupabaseEnv } from '../support/supabaseEnv.ts';
import { expect, makeFriends, newDevice, playDailyRun, signIn, signUpViaUi, test, uniq, type TestUser } from './fixtures.ts';

test('friend requests: send, accept and decline', async ({ page, browser, baseURL, users }) => {
  test.slow();
  const [a, b, c] = await Promise.all([users.create(), users.create(), users.create()]);

  // A asks B and C.
  await signIn(page, a);
  await page.goto('/friends');
  await expect(page.getByTestId('friends-page')).toBeVisible({ timeout: 20_000 });
  for (const other of [b, c]) {
    await page.getByTestId('friend-username').fill(other.username!);
    await page.getByTestId('friend-send').click();
    await expect(page.getByTestId('friend-note')).toHaveText('Request sent');
    await expect(page.locator(`[data-testid="outgoing-request"][data-username="${other.username}"]`)).toBeVisible();
  }

  // B accepts.
  const pageB = await newDevice(browser, baseURL, b);
  await pageB.goto('/friends');
  const fromA = pageB.locator(`[data-testid="incoming-request"][data-username="${a.username}"]`);
  await expect(fromA).toBeVisible({ timeout: 20_000 });
  await fromA.getByTestId('request-accept').click();
  await expect(pageB.getByTestId('friend-note')).toHaveText('Friend added');
  await expect(fromA).toHaveCount(0);
  await expect(pageB.locator(`[data-testid="friend-row"][data-username="${a.username}"]`)).toBeVisible();

  // C declines.
  const pageC = await newDevice(browser, baseURL, c);
  await pageC.goto('/friends');
  const fromA2 = pageC.locator(`[data-testid="incoming-request"][data-username="${a.username}"]`);
  await expect(fromA2).toBeVisible({ timeout: 20_000 });
  await fromA2.getByTestId('request-decline').click();
  await expect(fromA2).toHaveCount(0);
  await expect(pageC.locator(`[data-testid="friend-row"][data-username="${a.username}"]`)).toHaveCount(0);
  await pageC.reload();
  await expect(pageC.getByTestId('friends-panel')).toBeVisible({ timeout: 20_000 });
  await expect(pageC.locator(`[data-testid="incoming-request"][data-username="${a.username}"]`)).toHaveCount(0);

  // A: friends with B only.
  await page.reload();
  await expect(page.locator(`[data-testid="friend-row"][data-username="${b.username}"]`)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(`[data-testid="friend-row"][data-username="${c.username}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-testid="outgoing-request"][data-username="${b.username}"]`)).toHaveCount(0);

  await pageB.context().close();
  await pageC.context().close();
});

/** Submits a one-answer daily run for `user` straight to submit-result (as the app would). */
async function submitRunViaApi(user: TestUser, puzzleId: string, answer: string): Promise<void> {
  const env = loadSupabaseEnv()!;
  const sb = createClient(env.url, env.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: signInError } = await sb.auth.signInWithPassword({ email: user.email, password: user.password });
  if (signInError) throw new Error(`sign-in failed: ${signInError.message}`);
  // Started a minute ago, so the 25s run has finished by the server's clock too.
  const { error } = await sb.functions.invoke('submit-result', {
    body: { puzzleId, mode: 'daily', startedAt: new Date(Date.now() - 60_000).toISOString(), attempts: [{ input: answer, atMs: 1_500 }] },
  });
  if (error) throw new Error(`submit-result failed: ${error.message}`);
  await sb.auth.signOut();
}

test("friends' answers stay hidden until you finish, then show", async ({ page, admin, users, today }) => {
  test.slow();
  const [done, me] = await Promise.all([users.create(), users.create()]);
  await makeFriends(admin, done, me);
  await submitRunViaApi(done, today.id, today.answers[0]!);
  const { data: theirs } = await admin.from('results').select('score').eq('user_id', done.id).eq('puzzle_id', today.id).single();

  await signIn(page, me);
  const board = page.waitForResponse((r) => r.url().includes('/rpc/friends_today') && r.ok());
  await page.goto('/friends');
  const rows = (await (await board).json()) as Record<string, unknown>[];
  // Before I finish, the server itself withholds score, altitude and chain (not just the UI).
  const row = rows.find((r) => Object.values(r).includes(done.username));
  expect(row, 'friend appears on the board').toBeTruthy();
  for (const [k, v] of Object.entries(row!)) {
    if (/score|altitude|chain/i.test(k)) expect(v, `friends_today.${k} before finishing`).toBeNull();
  }
  const friendRow = page.locator(`[data-testid="friends-today-row"][data-username="${done.username}"]`);
  await expect(friendRow.getByTestId('friend-status')).toHaveText('Finished');
  await expect(friendRow.getByTestId('friend-score')).toHaveCount(0);
  await expect(page.getByText(today.answers[0]!, { exact: true })).toHaveCount(0);

  // After my own run, their score and climb are visible on my results.
  await playDailyRun(page, [today.answers[0]!]);
  const after = page.locator(`[data-testid="friends-today-row"][data-username="${done.username}"]`);
  await expect(after.getByTestId('friend-score')).toHaveText(theirs!.score.toLocaleString('en-US'), { timeout: 30_000 });
  await after.getByTestId('friend-chain-toggle').click();
  await expect(after.getByTestId('friend-chain')).toContainText(today.answers[0]!);
});

test('signing up from an invite link makes you friends with the inviter', async ({ page, admin, users }) => {
  const inviter = await users.create();
  const { data: p } = await admin.from('profiles').select('referral_code').eq('id', inviter.id).single();
  const code = p!.referral_code as string;

  await page.goto(`/i/${code}`);
  await expect(page.getByTestId('invite-title')).toHaveText(`${inviter.username} invited you to Ascend`, { timeout: 20_000 });
  // No sign-up wall: the visitor can go straight to the game.
  await page.getByTestId('invite-play').click();
  await expect(page.getByTestId('start-button')).toBeVisible({ timeout: 20_000 });

  const username = `e2e_${uniq()}`;
  await page.goto('/account');
  await signUpViaUi(page, users, { email: `e2e-${uniq()}@example.com`, username, password: `pw-${uniq()}` });
  await expect(page.getByTestId('account-dashboard')).toBeVisible({ timeout: 20_000 });

  await expect
    .poll(async () => (await users.profileByUsername(username))?.referred_by ?? null, { timeout: 20_000 })
    .toBe(inviter.id);
  await page.goto('/friends');
  await expect(page.locator(`[data-testid="friend-row"][data-username="${inviter.username}"]`)).toBeVisible({ timeout: 20_000 });
});
