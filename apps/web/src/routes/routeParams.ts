/** "/puzzle/:number" param -> positive integer, or null for anything else ("0", "-1", "1e3", "07"). */
export function parsePuzzleNumber(param: string | undefined): number | null {
  if (!param || !/^[1-9]\d{0,6}$/.test(param)) return null;
  return Number(param);
}

export type PuzzleRoute = { kind: 'today' } | { kind: 'archive'; number: number } | { kind: 'not-found' };

/**
 * Where "/puzzle/:number" leads, given today's number: today's number plays the game,
 * a past number is the archive, anything else is not found.
 */
export function resolvePuzzleRoute(param: string | undefined, todayNumber: number): PuzzleRoute {
  const n = parsePuzzleNumber(param);
  if (n === null || todayNumber < 1 || n > todayNumber) return { kind: 'not-found' };
  return n === todayNumber ? { kind: 'today' } : { kind: 'archive', number: n };
}

/** Invite codes are short base32-ish strings; anything else is ignored rather than stored. */
export function sanitizeInviteCode(code: string | undefined): string | null {
  const c = code?.trim() ?? '';
  return /^[A-Za-z0-9_-]{1,32}$/.test(c) ? c : null;
}
