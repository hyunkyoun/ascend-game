/**
 * Upload the generated category bank (data/out) to Supabase.
 *
 *   npm run upload-bank                 # validate, then upsert answer_lists + categories
 *   npm run upload-bank -- --dry-run    # validate only and print counts (no network)
 *   npm run upload-bank -- --deactivate-missing   # also set active=false on DB categories not in the bank
 *   npm run upload-bank -- --activate-new         # new categories without musts start active
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (read from the process env, or from .env at the repo root).
 *
 * Order: NEW categories are first inserted inactive (answer_lists references them), then the
 * changed answer lists are upserted, and only then are the category rows upserted (item_count,
 * fields, tags, active), so a category never goes live pointing at a list that isn't there yet.
 *
 * `active` (see resolveActive): a category whose musts failed in the build (categories.json
 * `musts: "fail"`, also `active: false`) is set inactive. A NEW category starts active only if
 * its musts passed (or, with --activate-new, if it has no musts). Otherwise the DB value is kept,
 * so admin choices survive re-uploads.
 *
 * Every category row carries the same columns, including `updated_at` (the previous value when
 * unchanged): supabase-js bulk upserts send the union of all rows' keys and fill missing ones
 * with NULL, which once wrote updated_at = NULL on unchanged rows.
 * `version` is bumped on categories and answer_lists whose content changed since the last upload.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { CategoryMeta, Item } from '@ascend/engine';
import { normalize } from '../packages/engine/src/validate/normalize.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CATEGORY_ID_RE = /^[a-z0-9-]+$/;
const QID_RE = /^Q\d+$/;
const FIELD_COVERAGE = 0.9;
const CORE_KEYS = new Set(['id', 'name', 'aliases', 'plurals', 'popularity', 'qid', 'sitelinks']);
export const MIN_YEAR = -3500;

/** CategoryMeta as written by the build: plus the musts outcome and an optional active flag. */
export type BankCategory = CategoryMeta & { musts?: 'pass' | 'fail'; active?: boolean };

export interface Bank {
  categories: BankCategory[];
  lists: Map<string, Item[]>;
}

export interface ValidationReport {
  errors: string[];
  warnings: string[];
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

/**
 * Contract checks for one Item (packages/engine/src/types.ts), using the engine's own normalize:
 * names and aliases must not normalize to nothing, an alias must not equal the name (or another
 * alias) after normalization, and years must be integers between MIN_YEAR and the current year.
 * Returns problems as strings.
 */
export function validateItem(item: unknown, where: string, currentYear = new Date().getUTCFullYear()): string[] {
  const problems: string[] = [];
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return [`${where}: not an object`];
  const it = item as Record<string, unknown>;
  if (typeof it.id !== 'string' || it.id.length === 0) problems.push(`${where}: id must be a non-empty string`);
  if (typeof it.name !== 'string' || it.name.trim().length === 0) problems.push(`${where}: name must be a non-empty string`);
  else if (normalize(it.name) === '') problems.push(`${where}: name "${it.name}" normalizes to nothing`);
  if (!isStringArray(it.aliases)) problems.push(`${where}: aliases must be string[]`);
  else {
    const nameKey = typeof it.name === 'string' ? normalize(it.name) : '';
    const seen = new Set<string>();
    for (const alias of it.aliases) {
      const key = normalize(alias);
      if (alias.trim().length === 0 || key === '') problems.push(`${where}: alias "${alias}" normalizes to nothing`);
      else if (key === nameKey) problems.push(`${where}: alias "${alias}" equals the name after normalization`);
      else if (seen.has(key)) problems.push(`${where}: duplicate alias "${alias}" after normalization`);
      seen.add(key);
    }
  }
  if (it.plurals !== undefined && !isStringArray(it.plurals)) problems.push(`${where}: plurals must be string[]`);
  if (it.year !== undefined && !(typeof it.year === 'number' && Number.isInteger(it.year)))
    problems.push(`${where}: year must be an integer`);
  else if (typeof it.year === 'number' && (it.year > currentYear || it.year < MIN_YEAR))
    problems.push(`${where}: year ${it.year} outside ${MIN_YEAR}..${currentYear}`);
  if (it.sitelinks !== undefined && !(typeof it.sitelinks === 'number' && Number.isInteger(it.sitelinks) && it.sitelinks >= 0))
    problems.push(`${where}: sitelinks must be a non-negative integer`);
  if (
    it.popularity !== undefined &&
    !(typeof it.popularity === 'number' && it.popularity >= 0 && it.popularity <= 1)
  )
    problems.push(`${where}: popularity must be a number in 0..1`);
  if (it.qid !== undefined && !(typeof it.qid === 'string' && QID_RE.test(it.qid)))
    problems.push(`${where}: qid must look like Q123`);
  return problems;
}

/** Contract checks for one CategoryMeta plus consistency with its answer list. */
export function validateCategory(meta: unknown, items: Item[] | undefined): ValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (typeof meta !== 'object' || meta === null) return { errors: ['category entry is not an object'], warnings };
  const m = meta as Record<string, unknown>;
  const id = typeof m.id === 'string' ? m.id : '<missing id>';
  if (typeof m.id !== 'string' || !CATEGORY_ID_RE.test(m.id)) errors.push(`${id}: id must match ${CATEGORY_ID_RE}`);
  if (typeof m.name !== 'string' || m.name.trim().length === 0) errors.push(`${id}: name must be a non-empty string`);
  if (typeof m.item_count !== 'number' || !Number.isInteger(m.item_count) || m.item_count < 0)
    errors.push(`${id}: item_count must be a non-negative integer`);
  if (!isStringArray(m.available_fields)) errors.push(`${id}: available_fields must be string[]`);
  if (!isStringArray(m.tags)) errors.push(`${id}: tags must be string[]`);
  if (m.musts !== undefined && m.musts !== 'pass' && m.musts !== 'fail') errors.push(`${id}: musts must be "pass" or "fail"`);
  if (m.active !== undefined && typeof m.active !== 'boolean') errors.push(`${id}: active must be a boolean`);
  if (!items) {
    errors.push(`${id}: answer list file is missing`);
    return { errors, warnings };
  }
  if (!Array.isArray(items)) {
    errors.push(`${id}: answer list is not an array`);
    return { errors, warnings };
  }
  if (items.length !== m.item_count) errors.push(`${id}: item_count ${String(m.item_count)} != list length ${items.length}`);
  const ids = new Set<string>();
  const names = new Map<string, string>();
  const fieldCounts = new Map<string, number>();
  items.forEach((item, i) => {
    errors.push(...validateItem(item, `${id}[${i}]`));
    if (typeof item?.id === 'string') {
      if (ids.has(item.id)) errors.push(`${id}: duplicate item id ${item.id}`);
      ids.add(item.id);
    }
    if (typeof item?.name === 'string') {
      // Two items with the same matcher key are indistinguishable to players.
      const key = normalize(item.name);
      const prev = names.get(key);
      if (prev) errors.push(`${id}: duplicate name "${item.name}" after normalization (${prev}, ${item.id})`);
      names.set(key, item.id);
    }
    for (const key of Object.keys(item ?? {})) {
      if (!CORE_KEYS.has(key)) fieldCounts.set(key, (fieldCounts.get(key) ?? 0) + 1);
    }
  });
  if (isStringArray(m.available_fields)) {
    for (const field of m.available_fields) {
      const share = (fieldCounts.get(field) ?? 0) / Math.max(1, items.length);
      if (share < FIELD_COVERAGE) errors.push(`${id}: available field "${field}" only on ${(share * 100).toFixed(0)}% of items`);
    }
  }
  return { errors, warnings };
}

/** Read data/out/categories.json and every data/out/lists/<id>.json. */
export function readBank(dir: string): Bank {
  const categoriesPath = join(dir, 'categories.json');
  if (!existsSync(categoriesPath)) throw new Error(`${categoriesPath} not found; run data/build/build_bank.py first`);
  const categories = JSON.parse(readFileSync(categoriesPath, 'utf8')) as BankCategory[];
  if (!Array.isArray(categories)) throw new Error('categories.json must be an array');
  const lists = new Map<string, Item[]>();
  for (const meta of categories) {
    const path = join(dir, 'lists', `${meta.id}.json`);
    if (existsSync(path)) lists.set(meta.id, JSON.parse(readFileSync(path, 'utf8')) as Item[]);
  }
  return { categories, lists };
}

export function validateBank(bank: Bank): ValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const meta of bank.categories) {
    if (seen.has(meta.id)) errors.push(`duplicate category id ${meta.id}`);
    seen.add(meta.id);
    const report = validateCategory(meta, bank.lists.get(meta.id));
    errors.push(...report.errors);
    warnings.push(...report.warnings);
  }
  return { errors, warnings };
}

/** Load .env from the repo root into process.env (existing variables win). */
export function loadDotEnv(root = ROOT): void {
  const path = join(root, '.env');
  if (existsSync(path) && typeof process.loadEnvFile === 'function') process.loadEnvFile(path);
}

/** Key-order-independent JSON, so unchanged lists don't look changed after a jsonb round trip. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Split rows into batches of at most `maxRows` rows and roughly `maxBytes` of JSON. */
export function batchRows<T>(rows: T[], maxRows: number, maxBytes: number): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const row of rows) {
    const rowSize = JSON.stringify(row).length;
    if (current.length > 0 && (current.length >= maxRows || size + rowSize > maxBytes)) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(row);
    size += rowSize;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

async function withRetry<T>(label: string, fn: () => Promise<T>, attempts = 4): Promise<T> {
  let delay = 1000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts) throw err;
      console.warn(`  ${label} failed (${(err as Error).message}); retry ${attempt}/${attempts - 1} in ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
      delay *= 2;
    }
  }
}

export interface ExistingCategory {
  version: number;
  active: boolean;
  updated_at: string | null;
  /** canonicalJson of the bank-owned columns (id, name, item_count, available_fields, tags). */
  json: string;
}

export interface CategoryRow {
  id: string;
  name: string;
  item_count: number;
  available_fields: string[];
  tags: string[];
  active: boolean;
  version: number;
  updated_at: string;
  changed: boolean;
}

/**
 * The `active` value to upload: musts failed -> false; new category -> true only if its musts
 * passed (or it has none and `activateNew`); existing category -> keep the DB value.
 */
export function resolveActive(meta: BankCategory, prev: ExistingCategory | undefined, activateNew = false): boolean {
  if (meta.musts === 'fail' || meta.active === false) return false;
  if (!prev) return meta.musts === 'pass' || activateNew;
  return prev.active;
}

/** Category rows with identical keys: version bumped and updated_at = now only when something changed. */
export function planCategoryRows(
  categories: BankCategory[],
  existing: Map<string, ExistingCategory>,
  now: string,
  activateNew = false,
): CategoryRow[] {
  return categories.map((meta) => {
    const base = { id: meta.id, name: meta.name, item_count: meta.item_count, available_fields: meta.available_fields, tags: meta.tags };
    const prev = existing.get(meta.id);
    const active = resolveActive(meta, prev, activateNew);
    const contentChanged = !prev || prev.json !== canonicalJson(base);
    const changed = contentChanged || prev.active !== active;
    return {
      ...base,
      active,
      version: prev ? prev.version + (contentChanged ? 1 : 0) : 1,
      updated_at: changed || !prev.updated_at ? now : prev.updated_at,
      changed,
    };
  });
}

export function planListRows(
  bank: Bank,
  existing: Map<string, { version: number; json: string }>,
  now: string,
): { category_id: string; items: Item[]; version: number; updated_at: string; changed: boolean }[] {
  return bank.categories.map((meta) => {
    const items = bank.lists.get(meta.id) ?? [];
    const prev = existing.get(meta.id);
    const changed = !prev || prev.json !== canonicalJson(items);
    return { category_id: meta.id, items, version: prev ? prev.version + (changed ? 1 : 0) : 1, updated_at: now, changed };
  });
}

async function upload(bank: Bank, deactivateMissing: boolean, options: { activateNew: boolean }): Promise<void> {
  loadDotEnv();
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (env or .env)');
  const { createClient } = await import('@supabase/supabase-js');
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  // Existing versions and content, to bump `version` only when something changed.
  const existingLists = new Map<string, { version: number; json: string }>();
  const pageSize = 25;
  for (let from = 0; ; from += pageSize) {
    const { data } = await withRetry('read answer_lists', async () => {
      const res = await db.from('answer_lists').select('category_id, version, items').order('category_id').range(from, from + pageSize - 1);
      if (res.error) throw new Error(res.error.message);
      return res;
    });
    for (const row of data ?? []) existingLists.set(row.category_id as string, { version: row.version as number, json: canonicalJson(row.items) });
    if (!data || data.length < pageSize) break;
  }
  const existingCats = new Map<string, ExistingCategory>();
  {
    const res = await withRetry('read categories', async () => {
      const r = await db.from('categories').select('id, name, item_count, available_fields, tags, version, active, updated_at');
      if (r.error) throw new Error(r.error.message);
      return r;
    });
    for (const row of res.data ?? []) {
      const { version, active, updated_at, ...rest } = row as Record<string, unknown> & {
        version: number;
        active: boolean;
        updated_at: string | null;
      };
      existingCats.set(rest.id as string, { version, active, updated_at, json: canonicalJson(rest) });
    }
  }

  const now = new Date().toISOString();
  const categoryRows = planCategoryRows(bank.categories, existingCats, now, options.activateNew);
  const listRows = planListRows(bank, existingLists, now);
  const strip = <T extends { changed: boolean }>(rows: T[]) => rows.map(({ changed: _changed, ...rest }) => rest);

  // 1. New categories exist (inactive) before their answer lists reference them.
  const fresh = categoryRows.filter((r) => !existingCats.has(r.id)).map((r) => ({ ...strip([r])[0]!, active: false }));
  for (const [i, batch] of batchRows(fresh, 200, 2_000_000).entries()) {
    await withRetry(`new categories batch ${i + 1}`, async () => {
      const { error } = await db.from('categories').insert(batch);
      if (error) throw new Error(error.message);
    });
  }
  if (fresh.length > 0) console.log(`categories: inserted ${fresh.length} new (inactive until their lists are in)`);

  // 2. Answer lists.
  const changedLists = listRows.filter((r) => r.changed);
  const listBatches = batchRows(strip(changedLists), 50, 4_000_000);
  for (const [i, batch] of listBatches.entries()) {
    await withRetry(`answer_lists batch ${i + 1}`, async () => {
      const { error } = await db.from('answer_lists').upsert(batch, { onConflict: 'category_id' });
      if (error) throw new Error(error.message);
    });
    console.log(`  answer_lists batch ${i + 1}/${listBatches.length}: ${batch.length} rows`);
  }
  console.log(`answer_lists: ${changedLists.length} new or changed, ${listRows.length - changedLists.length} unchanged`);

  // 3. Category rows (metadata and active flag); every row carries the same columns.
  const catBatches = batchRows(strip(categoryRows), 200, 2_000_000);
  for (const [i, batch] of catBatches.entries()) {
    await withRetry(`categories batch ${i + 1}`, async () => {
      const { error } = await db.from('categories').upsert(batch, { onConflict: 'id' });
      if (error) throw new Error(error.message);
    });
  }
  const inactive = categoryRows.filter((r) => !r.active).map((r) => r.id);
  console.log(
    `categories: upserted ${categoryRows.length} (${categoryRows.filter((r) => r.changed).length} new or changed, ` +
      `${inactive.length} inactive${inactive.length ? ': ' + inactive.slice(0, 30).join(', ') : ''})`,
  );

  if (deactivateMissing) {
    const bankIds = new Set(bank.categories.map((c) => c.id));
    const missing = [...existingCats.keys()].filter((id) => !bankIds.has(id));
    if (missing.length > 0) {
      const { error } = await db.from('categories').update({ active: false }).in('id', missing);
      if (error) throw new Error(error.message);
    }
    console.log(`deactivated ${missing.length} categories not in the bank`);
  }
}

function printSummary(bank: Bank, report: ValidationReport): void {
  const items = bank.categories.reduce((n, c) => n + (bank.lists.get(c.id)?.length ?? 0), 0);
  const fieldCounts = new Map<string, number>();
  for (const c of bank.categories) for (const f of c.available_fields) fieldCounts.set(f, (fieldCounts.get(f) ?? 0) + 1);
  console.log(`categories: ${bank.categories.length}`);
  console.log(`items: ${items}`);
  console.log(
    `available_fields: ${[...fieldCounts.entries()].sort().map(([f, n]) => `${f}=${n}`).join(', ') || 'none'}`,
  );
  const sizes = bank.categories.map((c) => c.item_count).sort((a, b) => a - b);
  if (sizes.length > 0) {
    console.log(`items per category: min ${sizes[0]}, median ${sizes[Math.floor(sizes.length / 2)]}, max ${sizes[sizes.length - 1]}`);
  }
  console.log(`warnings: ${report.warnings.length}`);
  for (const w of report.warnings.slice(0, 20)) console.log(`  warn: ${w}`);
  if (report.warnings.length > 20) console.log(`  ... ${report.warnings.length - 20} more`);
  console.log(`errors: ${report.errors.length}`);
  for (const e of report.errors.slice(0, 50)) console.log(`  error: ${e}`);
}

async function main(argv: string[]): Promise<number> {
  const dryRun = argv.includes('--dry-run');
  const deactivateMissing = argv.includes('--deactivate-missing');
  const dirFlag = argv.indexOf('--dir');
  const dir = dirFlag >= 0 && argv[dirFlag + 1] ? resolve(argv[dirFlag + 1]!) : join(ROOT, 'data', 'out');
  const bank = readBank(dir);
  const report = validateBank(bank);
  printSummary(bank, report);
  if (report.errors.length > 0) {
    console.error('validation failed; nothing uploaded');
    return 1;
  }
  if (dryRun) {
    console.log('dry run: validation passed, nothing uploaded');
    return 0;
  }
  await upload(bank, deactivateMissing, { activateNew: argv.includes('--activate-new') });
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
