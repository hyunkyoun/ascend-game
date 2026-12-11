import { describe, expect, it } from 'vitest';
import type { Answer, CategoryMeta } from '../types.ts';
import { newer } from './newer.ts';

const meta = (tags: string[]): CategoryMeta => ({ id: 'c', name: 'C', item_count: 0, available_fields: ['year'], tags });
const ans = (form: string, year: number): Answer => ({ item: { id: form, name: form, aliases: [], year }, form, typed: form });

describe('newer instruction varies by category tags', () => {
  it('default wording', () => {
    expect(newer.instruction(meta([]))).toBe('Each answer must be newer than your last.');
    expect(newer.instruction(meta(['film', 'culture']))).toBe('Each answer must be newer than your last.');
  });

  it("'people': birth years", () => {
    expect(newer.instruction(meta(['people', 'science']))).toBe('Each person must be born later than your last.');
  });

  it("'office-holders': start of office", () => {
    expect(newer.instruction(meta(['politics', 'office-holders']))).toBe('Each answer must have taken office later than your last.');
  });

  it("'people' wins when both tags are present", () => {
    expect(newer.instruction(meta(['office-holders', 'people']))).toBe('Each person must be born later than your last.');
  });

  it('tolerates a category without tags', () => {
    expect(newer.instruction({ ...meta([]), tags: undefined as unknown as string[] })).toBe('Each answer must be newer than your last.');
  });

  it('rejectReason stays the same in every category', () => {
    expect(newer.rejectReason(ans('Marie Curie', 1867), ans('Isaac Newton', 1643))).toBe("Must be newer than 'Marie Curie' (1867)");
  });
});
