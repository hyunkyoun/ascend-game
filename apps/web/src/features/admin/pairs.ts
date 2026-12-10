/** Which (category, axis) choices to offer in the Swap / Pin pickers. Pure. */
import type { Band, Catalog, CategoryRow } from './types.ts';

export interface PairOption {
  categoryId: string;
  categoryName: string;
  axisId: string;
  axisName: string;
  /** From category_axis_pairs; null if the pair was never scored (server then uses 'medium'). */
  band: Band | null;
  playable: boolean;
  scored: boolean;
  /** Category inactive or axis disabled: the server still accepts it, the scheduler would not pick it. */
  inactive: boolean;
}

/**
 * All (category, axis) pairs the server would accept (axis.required_fields ⊆ category.available_fields).
 * By default only playable pairs with an active category and an enabled axis; `includeAll` adds
 * unscored, unplayable and inactive ones (the server accepts those too; it only checks fields).
 */
export function pairOptions(catalog: Catalog, opts: { includeAll?: boolean; categoryId?: string } = {}): PairOption[] {
  const pairByKey = new Map(catalog.pairs.map((p) => [`${p.category_id}|${p.axis_id}`, p]));
  const out: PairOption[] = [];
  for (const c of catalog.categories) {
    if (opts.categoryId && c.id !== opts.categoryId) continue;
    const fields = new Set(c.available_fields);
    for (const a of catalog.axes) {
      if (!a.required_fields.every((f) => fields.has(f))) continue;
      const p = pairByKey.get(`${c.id}|${a.id}`);
      const option: PairOption = {
        categoryId: c.id,
        categoryName: c.name,
        axisId: a.id,
        axisName: a.name,
        band: p?.band ?? null,
        playable: p?.playable ?? false,
        scored: !!p,
        inactive: !c.active || !a.enabled,
      };
      if (!opts.includeAll && (!option.playable || option.inactive)) continue;
      out.push(option);
    }
  }
  out.sort((x, y) => x.categoryName.localeCompare(y.categoryName) || x.axisId.localeCompare(y.axisId));
  return out;
}

/** Categories that have at least one option under the same filter. */
export function categoriesWithOptions(catalog: Catalog, includeAll: boolean): CategoryRow[] {
  const ids = new Set(pairOptions(catalog, { includeAll }).map((o) => o.categoryId));
  return catalog.categories.filter((c) => ids.has(c.id));
}

export function categoryHasYear(catalog: Catalog | null, categoryId: string): boolean {
  return !!catalog?.categories.find((c) => c.id === categoryId)?.available_fields.includes('year');
}

/** Filters options by a free-text query over category name/id and axis name/id. */
export function filterOptions(options: PairOption[], query: string): PairOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  const terms = q.split(/\s+/);
  return options.filter((o) => {
    const hay = `${o.categoryName} ${o.categoryId} ${o.axisName} ${o.axisId} ${o.band ?? ''}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}
