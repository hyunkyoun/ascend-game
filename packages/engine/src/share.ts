import type { RunResult } from './types.ts';
import { zoneForAltitude } from './altitude.ts';
import { comboMultiplier } from './scoring/scoring.ts';

/** "2840" -> "2,840". Locale-independent so every device shares the same text. */
function withThousands(n: number): string {
  const sign = n < 0 ? '-' : '';
  const digits = String(Math.abs(Math.round(n)));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Spoiler-free summary for the clipboard. Must include: puzzle number, score,
 * altitude with zone name, best combo multiplier ("—" if none), "(archive)" for archive mode,
 * and the url if given. Must NOT include the category, axis or any answers. Example:
 *
 *   Ascend #42
 *   Altitude 17 · Upper Atmosphere
 *   Score 2,840 · Best combo ×2.5
 *   https://ascend.example
 *
 * Archive runs read "Ascend #42 (archive)" on the first line.
 */
export function buildShareText(result: RunResult, opts: { url?: string } = {}): string {
  const combo = result.bestComboStreak > 0 ? `×${comboMultiplier(result.bestComboStreak)}` : '—';
  const lines = [
    `Ascend #${result.puzzleNumber}${result.mode === 'archive' ? ' (archive)' : ''}`,
    `Altitude ${result.altitude} · ${zoneForAltitude(result.altitude).name}`,
    `Score ${withThousands(result.score)} · Best combo ${combo}`,
  ];
  if (opts.url) lines.push(opts.url);
  return lines.join('\n');
}
