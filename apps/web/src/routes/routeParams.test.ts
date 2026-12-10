import { describe, expect, it } from 'vitest';
import { parsePuzzleNumber, resolvePuzzleRoute, sanitizeInviteCode } from './routeParams.ts';

describe('puzzle route resolution', () => {
  it('parses only plain positive integers', () => {
    expect(parsePuzzleNumber('42')).toBe(42);
    for (const bad of [undefined, '', '0', '-1', '07', '1e3', '4.2', 'abc', '12345678']) expect(parsePuzzleNumber(bad)).toBeNull();
  });

  it("plays today's number, archives past ones, hides the rest", () => {
    expect(resolvePuzzleRoute('31', 31)).toEqual({ kind: 'today' });
    expect(resolvePuzzleRoute('30', 31)).toEqual({ kind: 'archive', number: 30 });
    expect(resolvePuzzleRoute('1', 31)).toEqual({ kind: 'archive', number: 1 });
    expect(resolvePuzzleRoute('32', 31)).toEqual({ kind: 'not-found' });
    expect(resolvePuzzleRoute('x', 31)).toEqual({ kind: 'not-found' });
    expect(resolvePuzzleRoute('1', 0)).toEqual({ kind: 'not-found' });
  });

  it('accepts reasonable invite codes only', () => {
    expect(sanitizeInviteCode('abc')).toBe('abc');
    expect(sanitizeInviteCode(' K7Q2M9XZ4A ')).toBe('K7Q2M9XZ4A');
    expect(sanitizeInviteCode('')).toBeNull();
    expect(sanitizeInviteCode('<script>')).toBeNull();
    expect(sanitizeInviteCode('a'.repeat(33))).toBeNull();
  });
});
