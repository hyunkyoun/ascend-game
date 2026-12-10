import { describe, expect, it } from 'vitest';
import type { Axis } from '@ascend/engine';
import { alphabetical, axisFitsCategory, getAxis, hasAxis, listAxes, longer, newer, registerAxis } from '@ascend/engine';
import { animals, films } from '../fixtures/puzzles.ts';
import { meta } from './helpers.ts';

describe('axis registry', () => {
  it('registers alphabetical, longer and newer on import, in that order', () => {
    expect(listAxes().map((x) => x.id).slice(0, 3)).toEqual(['alphabetical', 'longer', 'newer']);
  });

  it('getAxis returns the registered axis objects', () => {
    expect(getAxis('alphabetical')).toBe(alphabetical);
    expect(getAxis('longer')).toBe(longer);
    expect(getAxis('newer')).toBe(newer);
  });

  it('hasAxis reports registered and unknown ids', () => {
    expect(hasAxis('alphabetical')).toBe(true);
    expect(hasAxis('longer')).toBe(true);
    expect(hasAxis('newer')).toBe(true);
    expect(hasAxis('shorter')).toBe(false);
  });

  it('getAxis throws for an unknown id', () => {
    expect(() => getAxis('does-not-exist')).toThrow();
  });

  it('registerAxis throws when the id is already registered', () => {
    expect(() => registerAxis(alphabetical)).toThrow();
    expect(() => registerAxis({ ...newer })).toThrow();
  });

  it('registerAxis adds a new axis at the end of listAxes, and a second registration throws', () => {
    const custom: Axis = { ...alphabetical, id: 'spec-custom-axis', name: 'Spec Custom' };
    registerAxis(custom);
    expect(hasAxis('spec-custom-axis')).toBe(true);
    expect(getAxis('spec-custom-axis')).toBe(custom);
    expect(listAxes().at(-1)).toBe(custom);
    expect(() => registerAxis(custom)).toThrow();
  });
});

describe('axisFitsCategory', () => {
  it('axes with no required fields fit every category', () => {
    expect(axisFitsCategory(alphabetical, animals)).toBe(true);
    expect(axisFitsCategory(longer, animals)).toBe(true);
    expect(axisFitsCategory(alphabetical, films)).toBe(true);
  });

  it('newer fits only categories that have "year"', () => {
    expect(axisFitsCategory(newer, films)).toBe(true);
    expect(axisFitsCategory(newer, animals)).toBe(false);
    expect(axisFitsCategory(newer, meta('Buildings', ['height_m']))).toBe(false);
    expect(axisFitsCategory(newer, meta('Bridges', ['height_m', 'year']))).toBe(true);
  });
});
