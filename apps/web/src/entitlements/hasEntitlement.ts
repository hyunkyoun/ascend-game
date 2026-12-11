/**
 * Client mirror of the SQL has_entitlement(): for UI decisions only. Access is enforced on the
 * server (RLS, get_puzzle_by_number, submit-result), so a wrong answer here can only change
 * what the UI offers, never what the player can read or save.
 */
import type { AuthUser, ProfileRepo } from '../data/types.ts';

export type Entitlement = 'archive' | (string & {});

const cache = new Map<string, Promise<string[]>>();

/** Forget cached entitlements (e.g. after a purchase or sign-out). */
export function clearEntitlementCache(userId?: string): void {
  if (userId) cache.delete(userId);
  else cache.clear();
}

/** True if `user` currently holds `entitlement` (my_entitlements). Guests hold none. */
export async function hasEntitlement(user: AuthUser | null, entitlement: Entitlement, profiles: ProfileRepo): Promise<boolean> {
  if (!user) return false;
  let pending = cache.get(user.id);
  if (!pending) {
    pending = profiles.myEntitlements().catch((err) => {
      cache.delete(user.id);
      throw err;
    });
    cache.set(user.id, pending);
  }
  try {
    return (await pending).includes(entitlement);
  } catch {
    return false;
  }
}
