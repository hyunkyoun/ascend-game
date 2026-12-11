import type { PuzzleLoadResult } from '../data/types.ts';

/** "/puzzle/:number" param -> positive integer, or null for anything else ("0", "-1", "1e3", "07"). */
export function parsePuzzleNumber(param: string | undefined): number | null {
  if (!param || !/^[1-9]\d{0,6}$/.test(param)) return null;
  return Number(param);
}

export type PuzzleRouteView =
  | { kind: 'play' }
  /** Admin preview of a future puzzle: playable, never saved. */
  | { kind: 'preview' }
  /** A past puzzle. `entitled`: the player has the archive (the archive UI isn't built yet). */
  | { kind: 'archive'; entitled: boolean }
  | { kind: 'not-found' }
  | { kind: 'offline' };

/**
 * What "/puzzle/:number" shows for a load result (API.md "Puzzle by number"): today's daily
 * puzzle plays; a past one goes through the archive entitlement; the rest is not found.
 */
export function decidePuzzleRoute(load: PuzzleLoadResult, entitled: boolean): PuzzleRouteView {
  if (load.ok) {
    if (load.mode === 'daily') return { kind: 'play' };
    if (load.preview) return { kind: 'preview' };
    return { kind: 'archive', entitled };
  }
  if (load.reason === 'archive-locked') return { kind: 'archive', entitled: false };
  if (load.reason === 'offline') return { kind: 'offline' };
  return { kind: 'not-found' };
}

/** Invite codes are short base32-ish strings; anything else is ignored rather than stored. */
export function sanitizeInviteCode(code: string | undefined): string | null {
  const c = code?.trim() ?? '';
  return /^[A-Za-z0-9_-]{1,32}$/.test(c) ? c : null;
}
