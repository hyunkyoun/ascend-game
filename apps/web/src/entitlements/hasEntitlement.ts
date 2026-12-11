/**
 * Client mirror of the SQL has_entitlement(): for UI decisions only. Access is enforced on the
 * server (RLS, get_puzzle_by_number, submit-result), so a wrong answer here can only change
 * what the UI offers, never what the player can read or save.
 */
import type { AuthUser, ProfileRepo } from '../data/types.ts';

export type Entitlement = 'archive' | (string & {});

/** Cached answers expire after this long (a purchase elsewhere shows up within it). */
export const ENTITLEMENT_TTL_MS = 5 * 60 * 1000;

const cache = new Map<string, { at: number; list: Promise<string[]> }>();

/** Forget cached entitlements (any auth change, or after a purchase). */
export function clearEntitlementCache(userId?: string): void {
  if (userId) cache.delete(userId);
  else cache.clear();
}

/** True if `user` currently holds `entitlement` (my_entitlements). Guests hold none. */
export async function hasEntitlement(
  user: AuthUser | null,
  entitlement: Entitlement,
  profiles: ProfileRepo,
  now: () => number = Date.now,
): Promise<boolean> {
  if (!user) return false;
  let entry = cache.get(user.id);
  if (!entry || now() - entry.at > ENTITLEMENT_TTL_MS) {
    const list = profiles.myEntitlements().catch((err) => {
      if (cache.get(user.id)?.list === list) cache.delete(user.id);
      throw err;
    });
    entry = { at: now(), list };
    cache.set(user.id, entry);
  }
  try {
    return (await entry.list).includes(entitlement);
  } catch {
    return false;
  }
}
