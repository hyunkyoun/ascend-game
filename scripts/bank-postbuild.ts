/**
 * Post-build step of data/build/build_bank.py, run with the real game engine:
 *
 *   npx tsx scripts/bank-postbuild.ts --dir data/out --musts musts.json --out result.json
 *
 * 1. Plurals: drops every explicit plural that the engine already derives by rule from the
 *    item's name or aliases (pluralForms), so lists ship only irregular plurals ("Mice", "Geese").
 *    List files are rewritten in place (one item per line) when something changed.
 * 2. Musts: checks each category's must-have answers ({categoryId: string[]}) with matchInput.
 *    A must counts as found only on an exact or plural match (a typo match could hit a different
 *    item). Missed musts are reported per category; build_bank.py deactivates categories that
 *    miss more than two.
 *
 * Writes {"pluralsPruned": n, "musts": {categoryId: {total, missed: string[], matched: {must: name}}}}.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Item } from '@ascend/engine';
import { buildMatchIndex, matchInput, normalize } from '../packages/engine/src/index.ts';
import { pluralForms } from '../packages/engine/src/validate/plurals.ts';

export interface MustsResult {
  total: number;
  missed: string[];
  matched: Record<string, string>;
}

/** The item's explicit plurals minus those the engine produces by rule. Returns null if unchanged. */
export function pruneRulePlurals(item: Item): string[] | null {
  if (!item.plurals || item.plurals.length === 0) return null;
  const derived = new Set<string>();
  for (const form of [item.name, ...item.aliases]) for (const p of pluralForms(form)) derived.add(normalize(p));
  const kept = item.plurals.filter((p) => !derived.has(normalize(p)));
  return kept.length === item.plurals.length ? null : kept;
}

export function checkMusts(items: Item[], musts: string[]): MustsResult {
  const index = buildMatchIndex(items);
  const missed: string[] = [];
  const matched: Record<string, string> = {};
  for (const must of musts) {
    const r = matchInput(index, must);
    if (r.ok && r.via !== 'typo') matched[must] = r.item.name;
    else missed.push(must);
  }
  return { total: musts.length, missed, matched };
}

function writeList(path: string, items: Item[]): void {
  writeFileSync(path, '[\n' + items.map((it) => JSON.stringify(it)).join(',\n') + '\n]\n', 'utf8');
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function main(argv: string[]): number {
  const dir = resolve(arg(argv, '--dir') ?? 'data/out');
  const mustsPath = arg(argv, '--musts');
  const outPath = arg(argv, '--out');
  const listsDir = join(dir, 'lists');
  const musts: Record<string, string[]> = mustsPath ? JSON.parse(readFileSync(mustsPath, 'utf8')) : {};

  let pluralsPruned = 0;
  const lists = new Map<string, Item[]>();
  for (const file of readdirSync(listsDir).filter((f) => f.endsWith('.json')).sort()) {
    const path = join(listsDir, file);
    const items = JSON.parse(readFileSync(path, 'utf8')) as Item[];
    let changed = false;
    const out = items.map((item) => {
      const kept = pruneRulePlurals(item);
      if (kept === null) return item;
      changed = true;
      pluralsPruned += (item.plurals?.length ?? 0) - kept.length;
      const { plurals: _old, ...rest } = item;
      // Keep the key order of the build (plurals right after aliases).
      const next: Item = { id: rest.id, name: rest.name, aliases: rest.aliases };
      if (kept.length > 0) next.plurals = kept;
      return Object.assign(next, rest);
    });
    if (changed) writeList(path, out);
    lists.set(file.slice(0, -5), out);
  }

  const results: Record<string, MustsResult> = {};
  for (const [categoryId, list] of Object.entries(musts)) {
    const items = lists.get(categoryId);
    if (items) results[categoryId] = checkMusts(items, list);
  }
  const failing = Object.entries(results).filter(([, r]) => r.missed.length > 2);
  console.log(`plurals pruned: ${pluralsPruned}; musts checked: ${Object.keys(results).length}, failing: ${failing.length}`);
  for (const [id, r] of failing) console.log(`  ${id}: missed ${r.missed.join(', ')}`);
  if (outPath) writeFileSync(outPath, JSON.stringify({ pluralsPruned, musts: results }), 'utf8');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!existsSync(resolve(arg(process.argv, '--dir') ?? 'data/out', 'lists'))) {
    console.error('lists directory not found');
    process.exit(1);
  }
  process.exit(main(process.argv.slice(2)));
}
