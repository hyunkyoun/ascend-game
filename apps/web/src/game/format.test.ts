import { describe, expect, it } from 'vitest';
import type { ChainEntry, RunEvent } from '@ascend/engine';
import { announcementFor, comboLabel, firstAnswerHint, formatScore, formatTimeLeft, popupsForEvent, singularLower } from './format.ts';

const entry = (points: Partial<ChainEntry['points']>): ChainEntry => ({
  itemId: 'a19',
  form: 'Lion',
  typed: 'lion',
  atMs: 1000,
  tight: (points.tight ?? 0) > 0,
  points: { base: 120, tight: 0, comboMultiplier: 0, speed: 0, total: 120, ...points },
});

describe('timer formatting', () => {
  it('shows whole seconds from 5s up and tenths below, never rounding up', () => {
    expect(formatTimeLeft(20_000)).toBe('20');
    expect(formatTimeLeft(18_700)).toBe('18');
    expect(formatTimeLeft(5_000)).toBe('5');
    expect(formatTimeLeft(4_999)).toBe('4.9');
    expect(formatTimeLeft(430)).toBe('0.4');
    expect(formatTimeLeft(0)).toBe('0.0');
    expect(formatTimeLeft(-50)).toBe('0.0');
  });
});

describe('numbers', () => {
  it('formats scores and combos', () => {
    expect(formatScore(2840)).toBe('2,840');
    expect(formatScore(1234567)).toBe('1,234,567');
    expect(formatScore(0)).toBe('0');
    expect(comboLabel(0)).toBe('—');
    expect(comboLabel(4)).toBe('×2.5');
    expect(comboLabel(9)).toBe('×3');
  });
});

describe('popupsForEvent', () => {
  it('shows base points and +5s for a plain answer', () => {
    const ev: RunEvent = { kind: 'accepted', entry: entry({}), comboStreak: 0 };
    expect(popupsForEvent(ev).map((p) => p.text)).toEqual(['+120', '+5s']);
  });

  it('adds TIGHT, COMBO (only above ×1) and FAST', () => {
    const first: RunEvent = { kind: 'accepted', entry: entry({ tight: 50, comboMultiplier: 1, speed: 25, total: 195 }), comboStreak: 1 };
    expect(popupsForEvent(first).map((p) => p.text)).toEqual(['+120', 'TIGHT +50', 'FAST +25', '+5s']);
    const third: RunEvent = { kind: 'accepted', entry: entry({ tight: 100, comboMultiplier: 2, total: 220 }), comboStreak: 3 };
    expect(popupsForEvent(third).map((p) => p.text)).toEqual(['+120', 'TIGHT +100', 'COMBO ×2', '+5s']);
  });

  it('shows −1s on a rejection and nothing on end', () => {
    expect(popupsForEvent({ kind: 'rejected', reject: 'unknown', message: 'x', typed: 'x' })).toEqual([{ text: '−1s', tone: 'time-minus' }]);
    expect(popupsForEvent({ kind: 'ended' })).toEqual([]);
    expect(popupsForEvent(null)).toEqual([]);
  });
});

describe('copy helpers', () => {
  it('builds the first-answer hint from the category name', () => {
    expect(firstAnswerHint('Animals')).toBe('Any animal to start');
    expect(firstAnswerHint('Cities')).toBe('Any city to start');
    expect(firstAnswerHint('Dishes')).toBe('Any dish to start');
    expect(singularLower('Chess')).toBe('chess');
  });

  it('announces accepted and rejected answers', () => {
    expect(announcementFor({ kind: 'accepted', entry: entry({}), comboStreak: 0 }, 1200)).toBe('Lion accepted, plus 120. Score 1,200.');
    expect(announcementFor({ kind: 'rejected', reject: 'rule', message: "Must come after 'Lion' alphabetically", typed: 'cat' }, 0)).toContain(
      "Must come after 'Lion'",
    );
  });
});
