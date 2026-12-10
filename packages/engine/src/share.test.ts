import { describe, expect, it } from 'vitest';
import type { RunResult } from './types.ts';
import { buildShareText } from './share.ts';

const result = (over: Partial<RunResult> = {}): RunResult => ({
  puzzleId: 'p',
  puzzleNumber: 42,
  mode: 'daily',
  score: 2840,
  altitude: 17,
  bestComboStreak: 4,
  chain: [
    {
      itemId: 'a19',
      form: 'Lion',
      typed: 'lion',
      atMs: 1000,
      tight: false,
      points: { base: 100, tight: 0, comboMultiplier: 0, speed: 25, total: 125 },
    },
  ],
  attempts: [{ input: 'lion', atMs: 1000 }],
  startedAt: '2027-01-01T00:00:00.000Z',
  endedAt: '2027-01-01T00:01:00.000Z',
  ...over,
});

describe('buildShareText', () => {
  it('matches the documented example', () => {
    expect(buildShareText(result(), { url: 'https://ascend.example' })).toBe(
      ['Ascend #42', 'Altitude 17 · Upper Atmosphere', 'Score 2,840 · Best combo ×2.5', 'https://ascend.example'].join('\n'),
    );
  });

  it('omits the url line when no url is given', () => {
    expect(buildShareText(result())).toBe('Ascend #42\nAltitude 17 · Upper Atmosphere\nScore 2,840 · Best combo ×2.5');
  });

  it('marks archive runs on the first line', () => {
    expect(buildShareText(result({ mode: 'archive' })).split('\n')[0]).toBe('Ascend #42 (archive)');
  });

  it('shows "—" when there was no combo and caps the multiplier at ×3', () => {
    expect(buildShareText(result({ bestComboStreak: 0 }))).toContain('Best combo —');
    expect(buildShareText(result({ bestComboStreak: 1 }))).toContain('Best combo ×1');
    expect(buildShareText(result({ bestComboStreak: 9 }))).toContain('Best combo ×3');
  });

  it('uses the zone name for the altitude', () => {
    expect(buildShareText(result({ altitude: 0 }))).toContain('Altitude 0 · Street Level');
    expect(buildShareText(result({ altitude: 8 }))).toContain('Altitude 8 · Clouds');
    expect(buildShareText(result({ altitude: 40 }))).toContain('Altitude 40 · Deep Space');
  });

  it('formats thousands without depending on the locale', () => {
    expect(buildShareText(result({ score: 0 }))).toContain('Score 0 ·');
    expect(buildShareText(result({ score: 999 }))).toContain('Score 999 ·');
    expect(buildShareText(result({ score: 1000 }))).toContain('Score 1,000 ·');
    expect(buildShareText(result({ score: 1234567 }))).toContain('Score 1,234,567 ·');
  });

  it('never leaks answers', () => {
    const text = buildShareText(result());
    expect(text).not.toMatch(/lion/i);
  });
});
