import type { RunResult } from './types.ts';
import { notImplemented } from './notImplemented.ts';

/**
 * Spoiler-free summary for the clipboard. Must include: puzzle number, score,
 * altitude with zone name, best combo multiplier ("—" if none), "(archive)" for archive mode,
 * and the url if given. Must NOT include the category, axis or any answers. Example:
 *
 *   Ascend #42
 *   Altitude 17 · Upper Atmosphere
 *   Score 2,840 · Best combo ×2.5
 *   https://ascend.example
 */
export function buildShareText(result: RunResult, opts: { url?: string } = {}): string {
  return notImplemented('buildShareText');
}
