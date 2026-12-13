import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DifficultyStats, Item } from '@ascend/engine';
import { DEFAULT_SCHEDULER_CONFIG } from '@ascend/scheduler';
import { buildMatchIndex, matchInput } from '../packages/engine/src/index.ts';
import { checkMusts, pruneRulePlurals } from './bank-postbuild.ts';
import { difficultyScore } from './score-pairs.ts';
import {
  planCategoryRows,
  planListRows,
  resolveActive,
  validateCategory,
  validateItem,
  type BankCategory,
  type ExistingCategory,
} from './upload-bank.ts';

const item = (id: string, name: string, extra: Partial<Item> = {}): Item => ({ id, name, aliases: [], ...extra });

describe('upload-bank validation with the engine normalize', () => {
  it('rejects aliases equal to the name, empty-normalizing aliases and duplicate alias keys', () => {
    expect(validateItem(item('a', 'The Lion King', { aliases: ['Lion King'] }), 'x')[0]).toMatch(/equals the name/);
    expect(validateItem(item('a', 'Lion', { aliases: ['!!'] }), 'x')[0]).toMatch(/normalizes to nothing/);
    expect(validateItem(item('a', 'Lion', { aliases: ['Puma', 'puma'] }), 'x')[0]).toMatch(/duplicate alias/);
    expect(validateItem(item('a', '???'), 'x')[0]).toMatch(/normalizes to nothing/);
  });

  it('checks the year range and sitelinks', () => {
    expect(validateItem(item('a', 'Lion', { year: 2030 }), 'x', 2026)).toHaveLength(1);
    expect(validateItem(item('a', 'Lion', { year: -4000 }), 'x', 2026)).toHaveLength(1);
    expect(validateItem(item('a', 'Lion', { year: -3000, sitelinks: 12 }), 'x', 2026)).toEqual([]);
    expect(validateItem(item('a', 'Lion', { sitelinks: -1 }), 'x')).toHaveLength(1);
  });

  it('treats names that normalize alike as duplicates', () => {
    const report = validateCategory(
      { id: 'c', name: 'C', item_count: 2, available_fields: [], tags: [] },
      [item('1', 'Café'), item('2', 'the cafe')],
    );
    expect(report.errors.join('\n')).toMatch(/duplicate name/);
  });
});

describe('upload-bank category rows', () => {
  const meta = (id: string, extra: Partial<BankCategory> = {}): BankCategory => ({
    id,
    name: id,
    item_count: 1,
    available_fields: [],
    tags: [],
    ...extra,
  });
  const prev = (active: boolean, json: string, updated_at: string | null = '2026-01-01T00:00:00.000Z'): ExistingCategory => ({
    version: 3,
    active,
    updated_at,
    json,
  });

  it('resolves active: musts fail -> off, new -> only if musts pass, existing -> keep', () => {
    expect(resolveActive(meta('a', { musts: 'fail' }), prev(true, ''))).toBe(false);
    expect(resolveActive(meta('a', { musts: 'pass' }), undefined)).toBe(true);
    expect(resolveActive(meta('a'), undefined)).toBe(false);
    expect(resolveActive(meta('a'), undefined, true)).toBe(true);
    expect(resolveActive(meta('a', { musts: 'pass' }), prev(false, ''))).toBe(false);
    expect(resolveActive(meta('a'), prev(true, ''))).toBe(true);
  });

  it('gives every row the same keys and a non-null updated_at (partial re-upload)', () => {
    const unchangedJson = JSON.stringify({ available_fields: [], id: 'same', item_count: 1, name: 'same', tags: [] });
    const existing = new Map<string, ExistingCategory>([
      ['same', prev(true, unchangedJson)],
      ['changed', prev(true, 'old')],
      ['nulled', prev(true, JSON.stringify({ available_fields: [], id: 'nulled', item_count: 1, name: 'nulled', tags: [] }), null)],
    ]);
    const now = '2026-12-10T00:00:00.000Z';
    const rows = planCategoryRows([meta('same'), meta('changed'), meta('new', { musts: 'pass' }), meta('nulled')], existing, now);
    const keys = rows.map((r) => Object.keys(r).sort().join(','));
    expect(new Set(keys).size).toBe(1);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.same).toMatchObject({ changed: false, version: 3, updated_at: '2026-01-01T00:00:00.000Z', active: true });
    expect(by.changed).toMatchObject({ changed: true, version: 4, updated_at: now });
    expect(by.new).toMatchObject({ changed: true, version: 1, updated_at: now, active: true });
    expect(by.nulled!.updated_at).toBe(now); // repairs rows an earlier upload nulled
    for (const r of rows) expect(r.updated_at).toBeTruthy();
  });

  it('list rows always carry updated_at', () => {
    const rows = planListRows(
      { categories: [meta('a')], lists: new Map([['a', [item('1', 'Lion')]]]) },
      new Map(),
      '2026-12-10T00:00:00.000Z',
    );
    expect(rows[0]).toMatchObject({ category_id: 'a', version: 1, changed: true, updated_at: '2026-12-10T00:00:00.000Z' });
  });
});

describe('bank-postbuild', () => {
  it('drops plurals the engine derives by rule and keeps irregular ones', () => {
    expect(pruneRulePlurals(item('1', 'Caddisfly', { plurals: ['Caddisflies'] }))).toEqual([]);
    // The engine's own irregular table already knows mice and cacti.
    expect(pruneRulePlurals(item('2', 'Mouse', { plurals: ['Mice'] }))).toEqual([]);
    expect(pruneRulePlurals(item('3', 'Cactus', { plurals: ['Cacti', 'Cactuses'] }))).toEqual([]);
    expect(pruneRulePlurals(item('4', 'Seraph', { aliases: ['Angel'], plurals: ['Seraphim', 'Angels'] }))).toEqual(['Seraphim']);
    expect(pruneRulePlurals(item('5', 'Kibbutz', { plurals: ['Kibbutzim'] }))).toBeNull();
    expect(pruneRulePlurals(item('6', 'Lion'))).toBeNull();
  });

  it('checks musts with the matcher (exact or plural, not typo)', () => {
    const items = [item('1', 'Lion'), item('2', 'United States', { aliases: ['USA'] }), item('3', 'Mouse')];
    const r = checkMusts(items, ['lion', 'USA', 'mice', 'Lino', 'Tiger']);
    expect(r.total).toBe(5);
    expect(r.missed).toEqual(['Lino', 'Tiger']);
    expect(r.matched).toMatchObject({ lion: 'Lion', USA: 'United States', mice: 'Mouse' });
  });
});

describe('difficulty weights per axis', () => {
  const T = DEFAULT_SCHEDULER_CONFIG.playable;
  const s = (tightDensity: number): DifficultyStats => ({ maxChain: 100, maxChainCommon: 30, commonCount: 60, tightDensity });

  it('barely uses tight density for alphabetical', () => {
    const alphaSpread = difficultyScore(s(0), T, 'alphabetical') - difficultyScore(s(1), T, 'alphabetical');
    const newerSpread = difficultyScore(s(0), T, 'newer') - difficultyScore(s(1), T, 'newer');
    expect(alphaSpread).toBeCloseTo(0.05, 3);
    expect(newerSpread).toBeCloseTo(0.25, 3);
  });

  it('keeps the 0..1 endpoints for every axis', () => {
    for (const axis of ['alphabetical', 'longer', 'newer']) {
      expect(difficultyScore({ maxChain: 15, maxChainCommon: 15, commonCount: 20, tightDensity: 0 }, T, axis)).toBe(1);
      expect(difficultyScore({ maxChain: 200, maxChainCommon: 60, commonCount: 160, tightDensity: 1 }, T, axis)).toBe(0);
    }
  });
});

// Regression probes over the built bank (data/build/probes.json): what a guess must credit, or
// that it must credit nothing (a wrong-sense alias or a typo match onto the wrong item).
describe('bank probes (data/build/probes.json)', () => {
  const probesPath = new URL('../data/build/probes.json', import.meta.url);
  const listsDir = new URL('../data/out/lists/', import.meta.url);
  const probes: Record<string, Record<string, string | null>> = existsSync(probesPath)
    ? JSON.parse(readFileSync(probesPath, 'utf8'))
    : {};
  for (const [categoryId, cases] of Object.entries(probes)) {
    if (categoryId.startsWith('_')) continue; // "_comment"
    it(`${categoryId}: ${Object.keys(cases).length} probes`, () => {
      const items = JSON.parse(readFileSync(new URL(`${categoryId}.json`, listsDir), 'utf8')) as Item[];
      const index = buildMatchIndex(items);
      const wrong: string[] = [];
      for (const [input, expected] of Object.entries(cases)) {
        const r = matchInput(index, input);
        const got = r.ok ? r.item.name : null;
        if (got !== expected) wrong.push(`${input} -> ${got ?? 'no match'} (expected ${expected ?? 'no match'})`);
      }
      expect(wrong).toEqual([]);
    });
  }
});
