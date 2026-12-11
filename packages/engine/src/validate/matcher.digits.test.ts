import { describe, expect, it } from 'vitest';
import type { Item } from '../types.ts';
import { animals } from '../../../../tests/fixtures/puzzles.ts';
import { buildMatchIndex, matchInput } from './matcher.ts';

const item = (id: string, name: string, extra: Partial<Item> = {}): Item => ({ id, name, aliases: [], ...extra });

const index = buildMatchIndex([
  item('ps3', 'PlayStation 3', { aliases: ['PS3'] }),
  item('doom3', 'Doom 3'),
  item('halo3', 'Halo 3'),
  item('ha3', 'Home Alone 3'),
  item('ap13', 'Apollo 13'),
  item('tiger', 'Tiger'),
  item('st', 'Stargate'),
]);

describe('typos never cross a difference in digits', () => {
  it('does not credit a different number', () => {
    expect(matchInput(index, 'playstation 4').ok).toBe(false);
    expect(matchInput(index, 'home alone 2').ok).toBe(false);
    expect(matchInput(index, 'apollo 31').ok).toBe(false);
    expect(matchInput(index, 'apollo 1').ok).toBe(false);
  });

  it('does not credit a numbered item for an input without digits, or the reverse', () => {
    expect(matchInput(index, 'doom').ok).toBe(false);
    expect(matchInput(index, 'halo').ok).toBe(false);
    expect(matchInput(index, 'home alone').ok).toBe(false);
    expect(matchInput(index, 'tiger2').ok).toBe(false);
    expect(matchInput(index, 'stargate1').ok).toBe(false);
  });

  it('still allows letter typos when the digits match', () => {
    expect(matchInput(index, 'playstaton 3')).toMatchObject({ ok: true, via: 'typo', form: 'PlayStation 3' });
    expect(matchInput(index, 'apolo 13')).toMatchObject({ ok: true, via: 'typo', form: 'Apollo 13' });
    expect(matchInput(index, 'home alnoe 3')).toMatchObject({ ok: true, via: 'typo', form: 'Home Alone 3' });
    expect(matchInput(index, 'tigre')).toMatchObject({ ok: true, via: 'typo', form: 'Tiger' });
  });

  it('leaves exact matches alone', () => {
    expect(matchInput(index, 'Halo 3')).toMatchObject({ ok: true, via: 'exact', form: 'Halo 3' });
    expect(matchInput(index, 'ps3')).toMatchObject({ ok: true, via: 'exact', form: 'PS3' });
  });

  it('a numbered sequel no longer makes a typo of the original ambiguous', () => {
    // "quakee" is one edit from both "quake" and "quake2"; only the digit-free one counts.
    const idx = buildMatchIndex([item('q1', 'Quake'), item('q2', 'Quake 2')]);
    expect(matchInput(idx, 'quakee')).toMatchObject({ ok: true, via: 'typo', item: { id: 'q1' } });
    expect(matchInput(idx, 'quakee 2')).toMatchObject({ ok: true, via: 'typo', item: { id: 'q2' } });
  });

  it('does not change matching for lists without digits', () => {
    const idx = buildMatchIndex(animals.items);
    expect(matchInput(idx, 'elephnat')).toMatchObject({ ok: true, form: 'Elephant' });
    expect(matchInput(idx, 'elephnat2').ok).toBe(false);
  });
});
