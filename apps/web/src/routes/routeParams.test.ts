import { describe, expect, it } from 'vitest';
import type { Puzzle } from '@ascend/engine';
import { decidePuzzleRoute, parsePuzzleNumber, sanitizeInviteCode } from './routeParams.ts';

const puzzle = {} as Puzzle;

describe('puzzle route resolution', () => {
  it('parses only plain positive integers', () => {
    expect(parsePuzzleNumber('42')).toBe(42);
    for (const bad of [undefined, '', '0', '-1', '07', '1e3', '4.2', 'abc', '12345678']) expect(parsePuzzleNumber(bad)).toBeNull();
  });

  it('plays daily puzzles, gates past ones on the archive entitlement, previews future ones', () => {
    expect(decidePuzzleRoute({ ok: true, puzzle, mode: 'daily' }, false)).toEqual({ kind: 'play' });
    expect(decidePuzzleRoute({ ok: true, puzzle, mode: 'archive' }, true)).toEqual({ kind: 'archive', entitled: true });
    expect(decidePuzzleRoute({ ok: true, puzzle, mode: 'archive', preview: true }, false)).toEqual({ kind: 'preview' });
    expect(decidePuzzleRoute({ ok: false, reason: 'archive-locked' }, true)).toEqual({ kind: 'archive', entitled: false });
    expect(decidePuzzleRoute({ ok: false, reason: 'offline' }, false)).toEqual({ kind: 'offline' });
    expect(decidePuzzleRoute({ ok: false, reason: 'not-found' }, false)).toEqual({ kind: 'not-found' });
  });

  it('accepts reasonable invite codes only', () => {
    expect(sanitizeInviteCode('abc')).toBe('abc');
    expect(sanitizeInviteCode(' K7Q2M9XZ4A ')).toBe('K7Q2M9XZ4A');
    expect(sanitizeInviteCode('')).toBeNull();
    expect(sanitizeInviteCode('<script>')).toBeNull();
    expect(sanitizeInviteCode('a'.repeat(33))).toBeNull();
  });
});
