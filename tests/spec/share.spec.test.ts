import { describe, expect, it } from 'vitest';
import type { ChainEntry, RunResult } from '@ascend/engine';
import { buildShareText } from '@ascend/engine';

const entry = (itemId: string, form: string, typed: string, atMs: number): ChainEntry => ({
  itemId,
  form,
  typed,
  atMs,
  tight: false,
  points: { base: 100, tight: 0, comboMultiplier: 0, speed: 0, total: 100 },
});

/** Distinctive answer texts, so a leak can't hide inside ordinary words. */
const CHAIN: ChainEntry[] = [
  entry('a1', 'Aardvark', 'aardvarks', 1_000),
  entry('a2', 'Alligator', 'Aligator', 2_000),
  entry('a7', 'Mountain lion', 'mountain lions', 3_000),
  entry('a15', 'Hippopotamus', 'Hippopotamus', 4_000),
  entry('a18', 'Kangaroo', 'Kangeroo', 5_000),
  entry('a23', 'Penguin', 'Pengiun', 6_000),
];

function result(overrides: Partial<RunResult> = {}): RunResult {
  return {
    puzzleId: '00000000-0000-4000-8000-000000000042',
    puzzleNumber: 42,
    mode: 'daily',
    score: 2840,
    altitude: 17,
    bestComboStreak: 4,
    chain: CHAIN,
    attempts: CHAIN.map((e) => ({ input: e.typed, atMs: e.atMs })),
    startedAt: '2027-02-11T12:00:00.000Z',
    endedAt: '2027-02-11T12:01:00.000Z',
    ...overrides,
  };
}

describe('buildShareText: required content', () => {
  it('contains the puzzle number', () => {
    expect(buildShareText(result())).toContain('#42');
  });

  it('contains the score', () => {
    expect(buildShareText(result())).toMatch(/2,?840/);
  });

  it('contains the altitude and its zone name', () => {
    const text = buildShareText(result());
    expect(text).toMatch(/\b17\b/);
    expect(text).toContain('Upper Atmosphere');
  });

  it('names the zone for other altitudes too', () => {
    expect(buildShareText(result({ altitude: 0, score: 0, bestComboStreak: 0 }))).toContain('Street Level');
    expect(buildShareText(result({ altitude: 8 }))).toContain('Clouds');
    expect(buildShareText(result({ altitude: 36 }))).toContain('Deep Space');
  });

  it('contains the best combo as a multiplier', () => {
    expect(buildShareText(result({ bestComboStreak: 4 }))).toContain('×2.5');
    expect(buildShareText(result({ bestComboStreak: 2 }))).toContain('×1.5');
    expect(buildShareText(result({ bestComboStreak: 9 }))).toContain('×3');
  });

  it('shows "—" for the best combo when there was none', () => {
    const text = buildShareText(result({ bestComboStreak: 0 }));
    expect(text).toContain('—');
    expect(text).not.toContain('×');
  });
});

describe('buildShareText: mode and url', () => {
  it('marks archive plays with "(archive)"', () => {
    expect(buildShareText(result({ mode: 'archive' }))).toContain('(archive)');
  });

  it('does not mention archive for daily plays', () => {
    expect(buildShareText(result({ mode: 'daily' })).toLowerCase()).not.toContain('archive');
  });

  it('includes the url when given', () => {
    expect(buildShareText(result(), { url: 'https://ascend.example/puzzle/42' })).toContain('https://ascend.example/puzzle/42');
  });

  it('contains no url when none is given', () => {
    expect(buildShareText(result())).not.toMatch(/https?:\/\//);
    expect(buildShareText(result(), {})).not.toMatch(/https?:\/\//);
  });
});

describe('buildShareText: spoiler-free', () => {
  const texts = () => [
    buildShareText(result()),
    buildShareText(result({ mode: 'archive' }), { url: 'https://ascend.example' }),
  ];

  it('never contains any answer form or typed text', () => {
    for (const text of texts()) {
      const lower = text.toLowerCase();
      for (const e of CHAIN) {
        expect(lower).not.toContain(e.form.toLowerCase());
        expect(lower).not.toContain(e.typed.toLowerCase());
      }
    }
  });

  it('never contains the category name or the axis name', () => {
    for (const text of texts()) {
      const lower = text.toLowerCase();
      for (const word of ['animals', 'alphabetical', 'longer', 'newer']) expect(lower).not.toContain(word);
    }
  });
});
