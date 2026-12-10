/**
 * delete-account core (pure: I/O injected). See docs/API.md.
 *
 * Deletes the caller's auth user with the admin API. Everything the user owns goes with it through
 * foreign keys: profiles (on delete cascade from auth.users) -> results, friend requests,
 * friendships, invites they sent, entitlements. References from other people's rows
 * (profiles.referred_by, invites.joined_user_id, pinned_puzzles/puzzle_vetoes.created_by) are set
 * to null. Aggregate puzzle_stats are kept.
 */
import { type AuthUser, type HandlerResponse, fail, isRecord, ok } from '../_shared/core.ts';

export interface DeleteAccountDeps {
  getUser(token: string): Promise<AuthUser | null>;
  /** Admin API deleteUser (hard delete). Throws on failure. */
  deleteUser(userId: string): Promise<void>;
  log(message: string, extra?: unknown): void;
}

export interface DeleteAccountRequest {
  method: string;
  token: string | null;
  body: unknown;
}

export async function handleDeleteAccount(req: DeleteAccountRequest, deps: DeleteAccountDeps): Promise<HandlerResponse> {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.');
  if (!req.token) return fail(401, 'unauthorized', 'Please sign in first.');
  const user = await deps.getUser(req.token);
  if (!user) return fail(401, 'unauthorized', 'Your session has expired. Please sign in again.');
  // An explicit confirmation, so a stray request can't delete an account.
  if (!isRecord(req.body) || req.body.confirm !== true) {
    return fail(400, 'confirmation_required', 'Send { "confirm": true } to delete your account.');
  }
  await deps.deleteUser(user.id);
  deps.log('delete-account: user deleted', { userId: user.id });
  return ok({ deleted: true });
}
