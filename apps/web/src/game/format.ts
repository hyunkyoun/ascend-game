import { comboMultiplier, type RunEvent } from '@ascend/engine';

/** Under this many ms the timer shows tenths and turns urgent. */
export const URGENT_MS = 5_000;

/** "18" at 18.7s, "4.3" under 5s, "0.0" at the end. Always rounds down so it never overstates. */
export function formatTimeLeft(ms: number): string {
  const t = Math.max(0, ms);
  if (t < URGENT_MS) return (Math.floor(t / 100) / 10).toFixed(1);
  return String(Math.floor(t / 1000));
}

/** "2,840". Locale-independent, matches the share text. */
export function formatScore(n: number): string {
  const sign = n < 0 ? '-' : '';
  return sign + String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** "×2.5" */
export function formatMultiplier(m: number): string {
  return `×${m}`;
}

export function comboLabel(bestComboStreak: number): string {
  return bestComboStreak > 0 ? formatMultiplier(comboMultiplier(bestComboStreak)) : '—';
}

export type PopupTone = 'points' | 'tight' | 'combo' | 'fast' | 'time-plus' | 'time-minus';

export interface PopupSpec {
  text: string;
  tone: PopupTone;
}

/** The floating callouts for one run event, in the order they should appear. */
export function popupsForEvent(event: RunEvent | null): PopupSpec[] {
  if (!event) return [];
  if (event.kind === 'rejected') return [{ text: '−1s', tone: 'time-minus' }];
  if (event.kind !== 'accepted') return [];
  const p = event.entry.points;
  const out: PopupSpec[] = [{ text: `+${p.base}`, tone: 'points' }];
  if (p.tight > 0) out.push({ text: `TIGHT +${p.tight}`, tone: 'tight' });
  if (p.comboMultiplier > 1) out.push({ text: `COMBO ${formatMultiplier(p.comboMultiplier)}`, tone: 'combo' });
  if (p.speed > 0) out.push({ text: `FAST +${p.speed}`, tone: 'fast' });
  out.push({ text: '+5s', tone: 'time-plus' });
  return out;
}

/** Screen-reader text for an event (aria-live polite). */
export function announcementFor(event: RunEvent | null, score: number): string {
  if (!event) return '';
  if (event.kind === 'accepted') return `${event.entry.form} accepted, plus ${event.entry.points.total}. Score ${formatScore(score)}.`;
  if (event.kind === 'rejected') return `Not accepted: ${event.message}. Minus 1 second.`;
  return `Time's up. Final score ${formatScore(score)}.`;
}

/** Category hint before the first answer: "Any animal to start". */
export function firstAnswerHint(categoryName: string): string {
  return `Any ${singularLower(categoryName)} to start`;
}

/** Rough singular for category names ("Animals" -> "animal", "Cities" -> "city"). Display only. */
export function singularLower(name: string): string {
  const n = name.trim().toLowerCase();
  if (n.endsWith('ies') && n.length > 4) return `${n.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes)$/.test(n)) return n.slice(0, -2);
  if (n.endsWith('s') && !n.endsWith('ss')) return n.slice(0, -1);
  return n;
}
