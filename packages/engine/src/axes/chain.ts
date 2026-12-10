/**
 * Shared chain analysis for "strictly increasing scalar" axes (internal, not exported
 * from the package). Such an axis maps each form of an item to a value; a chain is valid
 * exactly when its values strictly increase. So the longest chain is the largest set of
 * items that can be given pairwise-distinct values (one form each), sorted ascending.
 * That is a maximum bipartite matching between items and distinct values.
 *
 * Only forms that the match index really resolves to the item count: if "Puma" is an alias
 * of two items, typing it only ever reaches one of them, so only that one can use it.
 * Every tie-break is by item id, so results don't depend on the order of the list.
 */
import type { DifficultyStats, Item } from '../types.ts';
import { DIFFICULTY } from '../scoring/config.ts';
import { buildMatchIndex, matchInput } from '../validate/matcher.ts';
import { compareItems } from './fields.ts';

export interface ChainOption<V> {
  form: string;
  value: V;
}

export interface ChainLink<V> {
  item: Item;
  form: string;
  value: V;
}

export interface ScalarAxisModel<V extends string | number> {
  /** The values an item can take, one per usable form (name first). Empty = item can't be played. */
  options(item: Item): ChainOption<V>[];
  /** Whether a step from value a to a larger value b is tight. */
  isTight(a: V, b: V): boolean;
}

/** Whether typing `form` reaches `item` in a puzzle whose list is `pool`. */
type Resolver = (item: Item, form: string) => boolean;

function compareValues<V extends string | number>(a: V, b: V): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Resolver for the playable items of a list (the items the run engine would put in the puzzle). */
function resolverFor<V extends string | number>(items: Item[], model: ScalarAxisModel<V>): Resolver {
  const index = buildMatchIndex(items.filter((it) => model.options(it).length > 0));
  return (item, form) => {
    const m = matchInput(index, form);
    return m.ok && m.item === item;
  };
}

/** Longest strictly increasing chain (each item at most once), in ascending order. */
export function longestChain<V extends string | number>(
  items: Item[],
  model: ScalarAxisModel<V>,
  resolve: Resolver = resolverFor(items, model),
): ChainLink<V>[] {
  const sorted = [...items].sort(compareItems);
  const valueIdx = new Map<V, number>();
  const values: V[] = [];
  /** Per item: [valueIndex, form] pairs, deduplicated by value, name first. */
  const opts: { v: number; form: string }[][] = [];
  for (const item of sorted) {
    const seen = new Set<number>();
    const list: { v: number; form: string }[] = [];
    for (const o of model.options(item)) {
      if (!resolve(item, o.form)) continue;
      let v = valueIdx.get(o.value);
      if (v === undefined) {
        v = values.length;
        values.push(o.value);
        valueIdx.set(o.value, v);
      }
      if (!seen.has(v)) {
        seen.add(v);
        list.push({ v, form: o.form });
      }
    }
    opts.push(list);
  }

  const owner = new Int32Array(values.length).fill(-1); // value -> item index (in `sorted`)
  const ownerForm: string[] = new Array<string>(values.length).fill('');
  let matched = 0;

  // Greedy pass: most items have a value nobody else wants.
  const pending: number[] = [];
  for (let i = 0; i < opts.length; i++) {
    const list = opts[i]!;
    if (list.length === 0) continue;
    const free = list.find((o) => owner[o.v] === -1);
    if (free) {
      owner[free.v] = i;
      ownerForm[free.v] = free.form;
      matched++;
    } else pending.push(i);
  }

  // Augmenting paths (Kuhn), iterative so long paths can't overflow the stack.
  const visited = new Int32Array(values.length).fill(-1);
  const stackItem: number[] = [];
  const stackPos: number[] = [];
  /** viaOpt[k] = the option of stackItem[k-1] whose value is held by stackItem[k]. */
  const viaOpt: { v: number; form: string }[] = [];
  const augment = (root: number, stamp: number): boolean => {
    stackItem.length = 0;
    stackPos.length = 0;
    viaOpt.length = 0;
    stackItem.push(root);
    stackPos.push(0);
    viaOpt.push({ v: -1, form: '' });
    while (stackItem.length > 0) {
      const top = stackItem.length - 1;
      const i = stackItem[top]!;
      const list = opts[i]!;
      if (stackPos[top]! >= list.length) {
        stackItem.pop();
        stackPos.pop();
        viaOpt.pop();
        continue;
      }
      const o = list[stackPos[top]!]!;
      stackPos[top]!++;
      if (visited[o.v] === stamp) continue;
      visited[o.v] = stamp;
      const holder = owner[o.v]!;
      if (holder !== -1) {
        stackItem.push(holder);
        stackPos.push(0);
        viaOpt.push(o);
        continue;
      }
      // Free value found: shift every value along the path back by one item.
      owner[o.v] = i;
      ownerForm[o.v] = o.form;
      for (let k = top; k >= 1; k--) {
        const via = viaOpt[k]!;
        owner[via.v] = stackItem[k - 1]!;
        ownerForm[via.v] = via.form;
      }
      return true;
    }
    return false;
  };
  for (let k = 0; k < pending.length && matched < values.length; k++) {
    if (augment(pending[k]!, k)) matched++;
  }

  const chain: ChainLink<V>[] = [];
  for (let v = 0; v < values.length; v++) {
    const i = owner[v]!;
    if (i !== -1) chain.push({ item: sorted[i]!, form: ownerForm[v]!, value: values[v]! });
  }
  chain.sort((a, b) => compareValues(a.value, b.value));
  return chain;
}

/** Number of tight steps along a chain. */
function tightSteps<V extends string | number>(chain: ChainLink<V>[], model: ScalarAxisModel<V>): number {
  let n = 0;
  for (let k = 1; k < chain.length; k++) if (model.isTight(chain[k - 1]!.value, chain[k]!.value)) n++;
  return n;
}

/**
 * DifficultyStats for a scalar axis. tightDensity is measured on the longest chain taken in
 * ascending order, i.e. the greedy chain that always steps to the closest next value
 * (the tight-preferring choice). Forms are resolved against the whole list, also for the
 * well-known subset (the puzzle always contains every item). Extra stats:
 *   itemCount       items given
 *   playableCount   items with at least one usable form/value for this axis
 *   distinctValues  distinct values across all forms (letters, years, keys, ...)
 *   tightSteps      tight steps along that chain
 */
export function scalarDifficultyStats<V extends string | number>(items: Item[], model: ScalarAxisModel<V>): DifficultyStats {
  const resolve = resolverFor(items, model);
  const chain = longestChain(items, model, resolve);
  const common = items.filter((it) => typeof it.popularity === 'number' && it.popularity >= DIFFICULTY.commonPopularity);
  const tight = tightSteps(chain, model);
  const distinct = new Set<V>();
  let playable = 0;
  for (const it of items) {
    const o = model.options(it);
    if (o.length > 0) playable++;
    for (const x of o) distinct.add(x.value);
  }
  return {
    maxChain: chain.length,
    maxChainCommon: longestChain(common, model, resolve).length,
    commonCount: common.length,
    tightDensity: chain.length > 1 ? tight / (chain.length - 1) : 0,
    itemCount: items.length,
    playableCount: playable,
    distinctValues: distinct.size,
    tightSteps: tight,
  };
}
