/**
 * Micro-benchmark: a 3,000-item answer list (the largest lists the bank produces).
 * Targets: index build < 50ms, every kind of match < 2ms on average. Typical numbers on a
 * laptop are ~15ms and < 0.05ms; the measured numbers are printed. Warm medians are asserted:
 * the build on its scaling (300 vs 3,000 items) plus a loose 10x backstop, matches against 3x
 * the target. Each test has a 30s timeout so a loaded machine can't time it out.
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

/** Median wall time of fn() over `runs` runs, after `warmup` untimed runs (JIT). */
function medianMs(fn: () => void, runs = 9, warmup = 3): { ms: number; times: number[] } {
  for (let k = 0; k < warmup; k++) fn();
  const times: number[] = [];
  for (let k = 0; k < runs; k++) {
    const t0 = Date.now();
    fn();
    times.push(Date.now() - t0);
  }
  return { ms: [...times].sort((a, b) => a - b)[Math.floor(runs / 2)]!, times };
}

/**
 * Median ms per call of fn after a warm-up. Each sample repeats fn until at least 25ms have
 * passed, so fast calls are measured above Date.now()'s 1ms resolution.
 */
function msPerCall(fn: () => void, samples = 5): number {
  fn();
  const out: number[] = [];
  for (let s = 0; s < samples; s++) {
    let reps = 0;
    let elapsed = 0;
    const t0 = Date.now();
    do {
      fn();
      reps++;
      elapsed = Date.now() - t0;
    } while (elapsed < 25);
    out.push(elapsed / reps);
  }
  return [...out].sort((a, b) => a - b)[Math.floor(samples / 2)]!;
}

/** Generous timeout so a loaded machine (the whole suite in parallel) never times these out. */
const PERF_TIMEOUT_MS = 30_000;
/** Loose absolute backstops: 3x the per-call match target, 10x the build target. */
const HEADROOM = 3;
const BUILD_TARGET_MS = 50;
const MATCH_TARGET_MS = 2;

describe('matcher performance (3,000 items)', () => {
  const items = generateItems(3000, 42);

  // Scaling: building for 10x more items may cost ~10-13x (n log n sort), never ~100x.
  it(
    'builds the index in n log n time',
    () => {
      const small = generateItems(300, 42);
      const tSmall = msPerCall(() => buildMatchIndex(small));
      const tLarge = msPerCall(() => buildMatchIndex(items));
      const ratio = tLarge / Math.max(tSmall, 0.2);
      console.log(`[bench] buildMatchIndex(3000 items): ${tLarge.toFixed(1)}ms per build, x${ratio.toFixed(1)} vs 300 items`);
      expect(buildMatchIndex(items).itemCount).toBe(3000);
      expect(ratio).toBeLessThan(50);
      expect(tLarge).toBeLessThan(BUILD_TARGET_MS * 10);
    },
    PERF_TIMEOUT_MS,
  );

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
    const results: Record<string, number> = {};
    for (const [kind, list] of Object.entries(queries)) {
      // one timed run = 4 passes over 500 queries; median of 7 runs, per call
      const { ms } = medianMs(() => {
        for (let rep = 0; rep < 4; rep++) for (const q of list) matchInput(index, q);
      }, 7, 2);
      results[kind] = ms / (list.length * 4);
    }
    console.log(
      `[bench] matchInput avg per call: ${Object.entries(results)
        .map(([k, v]) => `${k} ${v.toFixed(4)}ms`)
        .join(', ')}`,
    );
    for (const v of Object.values(results)) expect(v).toBeLessThan(MATCH_TARGET_MS * HEADROOM);
    // sanity: exact queries really match
    expect(queries.exact.every((q) => matchInput(index, q).ok)).toBe(true);
  }, PERF_TIMEOUT_MS);
});
