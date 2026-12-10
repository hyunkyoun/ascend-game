import type { Category, Puzzle } from '@ascend/engine';
import { animals, films } from '../fixtures/categories.ts';
import type { PuzzleCalendar, PuzzleLoadResult, PuzzleSelector, PuzzleSource } from '../types.ts';

const AXES = ['alphabetical', 'longer', 'newer'] as const;

/** Uuid-shaped, deterministic id from the date: 00000000-0000-4000-8000-0000YYYYMMDD. */
export function fixturePuzzleId(date: string): string {
  return `00000000-0000-4000-8000-0000${date.replace(/-/g, '')}`;
}

/**
 * Puzzle #n: axes rotate alphabetical -> longer -> newer. "Newer" needs years, so it always
 * uses Films; the other two alternate between Animals and Films every full rotation.
 */
export function fixturePuzzle(number: number, date: string): Puzzle {
  const k = (((number - 1) % AXES.length) + AXES.length) % AXES.length;
  const axisId = AXES[k]!;
  const round = Math.floor((number - 1) / AXES.length);
  const category: Category = axisId === 'newer' ? films : round % 2 === 0 ? animals : films;
  return { id: fixturePuzzleId(date), number, date, axisId, category };
}

export interface FixtureSourceOptions {
  /** Simulated network latency, ms. */
  latencyMs?: number;
}

export function createFixturePuzzleSource(calendar: PuzzleCalendar, opts: FixtureSourceOptions = {}): PuzzleSource {
  const wait = () => (opts.latencyMs ? new Promise<void>((r) => setTimeout(r, opts.latencyMs)) : Promise.resolve());
  return {
    calendar,
    async loadPuzzle(selector: PuzzleSelector): Promise<PuzzleLoadResult> {
      await wait();
      const today = calendar.todayNumber();
      if (today < 1) return { ok: false, reason: 'not-found' };
      const number = selector.kind === 'today' ? today : selector.number;
      if (!Number.isSafeInteger(number) || number < 1 || number > today) return { ok: false, reason: 'not-found' };
      // No entitlements in fixture mode: past puzzles are locked (the archive isn't built yet).
      if (number < today) return { ok: false, reason: 'archive-locked' };
      return { ok: true, puzzle: fixturePuzzle(number, calendar.dateForNumber(number)), mode: 'daily' };
    },
  };
}
