/**
 * Micro-benchmark: a 3,000-item answer list (the largest lists the bank produces).
 * Targets (asserted): index build < 50ms, every kind of match < 2ms on average. Typical numbers
 * on a laptop are ~10ms and < 0.3ms; the measured numbers are printed.
 */
import { describe, expect, it } from 'vitest';
import type { Item } from '../types.ts';
import { buildMatchIndex, matchInput } from './matcher.ts';

// The engine compiles without DOM/Node typings; the test runner provides console.
declare const console: { log(...args: unknown[]): void };

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = ['ka', 'lo', 'mi', 'ne', 'ra', 'to', 'shi', 'ban', 'der', 'pol', 'qui', 'zor', 'vel', 'ath', 'ung', 'fe', 'gro', 'ix', 'yu', 'cho'];

function generateItems(n: number, seed: number): Item[] {
  const r = rng(seed);
  const word = () => {
    const parts = 1 + Math.floor(r() * 4);
    let w = '';
    for (let i = 0; i < parts; i++) w += SYLLABLES[Math.floor(r() * SYLLABLES.length)];
    return w[0]!.toUpperCase() + w.slice(1);
  };
  const name = () => (r() < 0.3 ? `${word()} ${word().toLowerCase()}` : word());
  const items: Item[] = [];
  for (let i = 0; i < n; i++) {
    const aliases = r() < 0.4 ? [name()] : [];
    if (r() < 0.1) aliases.push(name());
    items.push({ id: `g${i}`, name: name(), aliases, plurals: r() < 0.05 ? [name() + 'en'] : undefined, year: 1800 + Math.floor(r() * 225) });
  }
  return items;
}

function typo(s: string, r: () => number): string {
  const i = Math.floor(r() * s.length);
  const op = Math.floor(r() * 3);
  if (op === 0) return s.slice(0, i) + s.slice(i + 1); // delete
  if (op === 1) return s.slice(0, i) + 'x' + s.slice(i); // insert
  return s.slice(0, i) + 'q' + s.slice(i + 1); // substitute
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

describe('matcher performance (3,000 items)', () => {
  const items = generateItems(3000, 42);

  it('builds the index quickly', () => {
    buildMatchIndex(items); // warm-up (JIT)
    const times: number[] = [];
    for (let k = 0; k < 7; k++) {
      const t0 = Date.now();
      buildMatchIndex(items);
      times.push(Date.now() - t0);
    }
    const ms = median(times);
    console.log(`[bench] buildMatchIndex(3000 items): median ${ms}ms (runs: ${times.join(', ')})`);
    expect(ms).toBeLessThan(50);
  });

  it('matches quickly: exact, plural, typo and miss', () => {
    const index = buildMatchIndex(items);
    const r = rng(7);
    const queries = { exact: [] as string[], plural: [] as string[], typo: [] as string[], miss: [] as string[] };
    for (let k = 0; k < 500; k++) {
      const it = items[Math.floor(r() * items.length)]!;
      queries.exact.push(it.name);
      queries.plural.push(it.name + 's');
      queries.typo.push(typo(it.name.toLowerCase(), r));
      queries.miss.push(`zzq${k}wvy${Math.floor(r() * 1e6)}`);
    }
    for (const q of queries.typo) matchInput(index, q); // warm-up
    const results: Record<string, number> = {};
    for (const [kind, list] of Object.entries(queries)) {
      const t0 = Date.now();
      for (let rep = 0; rep < 4; rep++) for (const q of list) matchInput(index, q);
      results[kind] = (Date.now() - t0) / (list.length * 4);
    }
    console.log(
      `[bench] matchInput avg per call: ${Object.entries(results)
        .map(([k, v]) => `${k} ${v.toFixed(4)}ms`)
        .join(', ')}`,
    );
    for (const v of Object.values(results)) expect(v).toBeLessThan(2);
    // sanity: exact queries really match
    expect(queries.exact.every((q) => matchInput(index, q).ok)).toBe(true);
  });
});
