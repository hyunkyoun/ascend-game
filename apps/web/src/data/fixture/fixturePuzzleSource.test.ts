import { describe, expect, it } from 'vitest';
import { getAxis } from '@ascend/engine';
import { createCalendar, FIXTURE_LAUNCH_KEY, resolveFixtureLaunchDate } from '../calendar.ts';
import { createFixturePuzzleSource, fixturePuzzle, fixturePuzzleId } from './fixturePuzzleSource.ts';
import { memoryStorage } from '../../lib/browserStorage.ts';

const source = (launch: string, today: string) => createFixturePuzzleSource(createCalendar(launch, () => today));

describe('fixture puzzle source', () => {
  it("serves today's puzzle as daily with the right number and date", async () => {
    const r = await source('2026-11-10', '2026-12-10').loadPuzzle({ kind: 'today' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.mode).toBe('daily');
    expect(r.puzzle.number).toBe(31);
    expect(r.puzzle.date).toBe('2026-12-10');
    expect(r.puzzle.id).toBe(fixturePuzzleId('2026-12-10'));
  });

  it('serves today by number, locks past numbers and hides future/invalid ones', async () => {
    const s = source('2026-11-10', '2026-12-10');
    expect((await s.loadPuzzle({ kind: 'number', number: 31 })).ok).toBe(true);
    expect(await s.loadPuzzle({ kind: 'number', number: 30 })).toEqual({ ok: false, reason: 'archive-locked' });
    expect(await s.loadPuzzle({ kind: 'number', number: 1 })).toEqual({ ok: false, reason: 'archive-locked' });
    expect(await s.loadPuzzle({ kind: 'number', number: 32 })).toEqual({ ok: false, reason: 'not-found' });
    expect(await s.loadPuzzle({ kind: 'number', number: 0 })).toEqual({ ok: false, reason: 'not-found' });
    expect(await s.loadPuzzle({ kind: 'number', number: 2.5 })).toEqual({ ok: false, reason: 'not-found' });
  });

  it('has no puzzle before launch', async () => {
    expect(await source('2027-01-01', '2026-12-10').loadPuzzle({ kind: 'today' })).toEqual({ ok: false, reason: 'not-found' });
  });

  it('rotates axes alphabetical -> longer -> newer, with newer always on films', () => {
    const axes = [1, 2, 3, 4, 5, 6, 7].map((n) => fixturePuzzle(n, '2026-01-01').axisId);
    expect(axes).toEqual(['alphabetical', 'longer', 'newer', 'alphabetical', 'longer', 'newer', 'alphabetical']);
    for (let n = 1; n <= 30; n++) {
      const p = fixturePuzzle(n, '2026-01-01');
      if (p.axisId === 'newer') expect(p.category.id).toBe('test-films');
      // every pairing is valid for its axis
      for (const f of getAxis(p.axisId).requiredFields) expect(p.category.available_fields).toContain(f);
    }
    const cats = new Set([1, 2, 4, 5].map((n) => fixturePuzzle(n, 'x').category.id));
    expect(cats).toEqual(new Set(['test-animals', 'test-films']));
  });

  it('is deterministic', () => {
    expect(fixturePuzzle(12, '2026-02-02')).toEqual(fixturePuzzle(12, '2026-02-02'));
  });
});

describe('resolveFixtureLaunchDate', () => {
  it('prefers an explicit launch date', () => {
    expect(resolveFixtureLaunchDate('2026-01-01', '2026-12-10', null)).toBe('2026-01-01');
  });

  it('defaults to 30 days ago and pins it so numbers stay stable', () => {
    const storage = memoryStorage();
    expect(resolveFixtureLaunchDate(null, '2026-12-10', storage)).toBe('2026-11-10');
    expect(storage.getItem(FIXTURE_LAUNCH_KEY)).toBe('2026-11-10');
    expect(resolveFixtureLaunchDate(null, '2026-12-11', storage)).toBe('2026-11-10');
  });

  it('ignores a garbage or future pinned value', () => {
    const storage = memoryStorage();
    storage.setItem(FIXTURE_LAUNCH_KEY, 'nope');
    expect(resolveFixtureLaunchDate(null, '2026-12-10', storage)).toBe('2026-11-10');
    storage.setItem(FIXTURE_LAUNCH_KEY, '2030-01-01');
    expect(resolveFixtureLaunchDate(null, '2026-12-10', storage)).toBe('2026-11-10');
  });
});
