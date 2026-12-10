/**
 * In-memory stand-in for the SupabaseClient surface the admin page uses: `auth.getSession`,
 * `auth.onAuthStateChange`, `rpc`, `from(...).select/eq/order/limit/maybeSingle` and
 * `functions.invoke('schedule-puzzles')`. It mimics the admin RPC semantics from docs/API.md
 * (ASD01 for live/past dates, ASD04 for missing fields, sibling resolution, ...).
 *
 * Used by unit tests and by the dev-only `/admin?mock=1` switch. Never shipped in production
 * (AdminRoute imports it dynamically behind `import.meta.env.DEV`).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AnswerItem,
  AxisRow,
  Band,
  CategoryRow,
  PairRow,
  PuzzleSource,
  RejectionRow,
  SchedulerRunRow,
  SchedulerWarning,
} from '../types.ts';

export interface FakeOptions {
  /** Epoch ms used for the live window. Default: Date.now() at creation. */
  now?: number;
  signedIn?: boolean;
  isAdmin?: boolean;
  /** Artificial latency per call (ms). */
  latencyMs?: number;
  /** RPC names that fail with a generic error (to exercise rollback). */
  failRpcs?: string[];
  /** get_answer_list return shape: bare Item[] (current) or { items, version } (planned). Default 'object'. */
  answerListShape?: 'array' | 'object';
  /** Make the answer_lists table read return no rows (exercises the get_answer_list fallback). */
  hideAnswerListsTable?: boolean;
  /** Seed data size: 'full' (dev page) or 'small' (tests). */
  size?: 'full' | 'small';
}

interface PuzzleRec {
  id: string;
  number: number;
  date: string;
  category_id: string;
  axis_id: string;
  band: Band;
  source: PuzzleSource;
}

type Result = { data: unknown; error: null } | { data: null; error: { code: string; message: string; details: null; hint: null } };

const pgError = (code: string, message: string): Result => ({ data: null, error: { code, message, details: null, hint: null } });
const ok = (data: unknown): Result => ({ data, error: null });

function ymd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

/** Small deterministic PRNG so the mock page looks the same on every load. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CATEGORY_SEED: [string, string, string[], string[], string[]][] = [
  ['animals', 'Animals', [], ['nature'], ['Lion', 'Otter', 'Puma', 'Quail', 'Raven', 'Sloth', 'Tapir', 'Walrus', 'Zebra', 'Badger', 'Cheetah', 'Dingo']],
  ['films', 'Films', ['year'], ['culture'], ['Alien', 'Brazil', 'Casablanca', 'Dune', 'Heat', 'Jaws', 'Psycho', 'Vertigo', 'Rocky', 'Up']],
  ['fruits', 'Fruits', [], ['food'], ['Apple', 'Banana', 'Cherry', 'Date', 'Fig', 'Grape', 'Kiwi', 'Lemon', 'Mango', 'Papaya']],
  ['countries', 'Countries', [], ['places'], ['Austria', 'Brazil', 'Chile', 'Denmark', 'Egypt', 'France', 'Ghana', 'Japan', 'Kenya', 'Peru']],
  ['albums', 'Albums', ['year'], ['culture', 'music'], ['Abbey Road', 'Blue', 'Rumours', 'Thriller', 'Nevermind', 'OK Computer', 'Purple Rain']],
  ['inventions', 'Inventions', ['year'], ['science'], ['Telephone', 'Radio', 'Laser', 'Transistor', 'Printing press', 'Compass', 'Steam engine']],
  ['birds', 'Birds', [], ['nature'], ['Albatross', 'Crow', 'Eagle', 'Finch', 'Heron', 'Kestrel', 'Magpie', 'Owl', 'Robin', 'Swan']],
  ['rivers', 'Rivers', [], ['places'], ['Amazon', 'Danube', 'Ganges', 'Mekong', 'Nile', 'Rhine', 'Thames', 'Volga', 'Yangtze']],
  ['board-games', 'Board games', ['year'], ['games'], ['Chess', 'Go', 'Monopoly', 'Risk', 'Scrabble', 'Catan', 'Clue', 'Othello']],
  ['vegetables', 'Vegetables', [], ['food'], ['Asparagus', 'Beet', 'Carrot', 'Leek', 'Onion', 'Pea', 'Potato', 'Radish', 'Turnip']],
  ['elements', 'Chemical elements', ['year'], ['science'], ['Argon', 'Boron', 'Carbon', 'Helium', 'Iron', 'Neon', 'Oxygen', 'Zinc']],
  ['dog-breeds', 'Dog breeds', [], ['nature'], ['Beagle', 'Boxer', 'Collie', 'Dachshund', 'Husky', 'Poodle', 'Pug', 'Whippet']],
];

const INPUTS = [
  'mountain lion', 'girafe', 'the godfather', 'kiwi fruit', 'holland', 'mississipi', 'pokemon', 'tomatoe',
  'abbey rd', 'blue whale', 'great dane', 'ok computer', 'barn owl', 'sweet potato', 'czechia', 'st bernard',
  'bluejay', 'hydrogen', 'monopoly deal', 'star wars', 'potatoes', 'gold', 'uno', 'jackfruit', 'burma', 'rhine river',
  'the beatles', 'iphone', 'grizzly', 'blackberry',
];

export function createFakeAdminClient(opts: FakeOptions = {}): SupabaseClient & { calls: { name: string; args: unknown }[] } {
  const now = opts.now ?? Date.now();
  const latency = opts.latencyMs ?? 0;
  const fail = new Set(opts.failRpcs ?? []);
  const small = opts.size === 'small';
  const rand = rng(42);
  const calls: { name: string; args: unknown }[] = [];
  const session = opts.signedIn === false ? null : { access_token: 'fake-token', user: { id: 'admin-1' } };
  const isAdmin = opts.isAdmin !== false;

  const liveStart = ymd(now - 12 * 3_600_000);
  const liveEnd = ymd(now + 14 * 3_600_000);
  const launch = addDays(liveStart, small ? -10 : -60);
  const numberOf = (date: string) => diffDays(date, launch) + 1;

  // ---- catalog
  const categories: CategoryRow[] = [];
  const lists = new Map<string, { items: AnswerItem[]; version: number }>();
  for (const [id, name, fields, tags, names] of small ? CATEGORY_SEED.slice(0, 4) : CATEGORY_SEED) {
    const items: AnswerItem[] = names.map((n, i) => {
      const item: AnswerItem = { id: `${id.slice(0, 3)}${i + 1}`, name: n, aliases: [] };
      if (fields.includes('year')) item.year = 1900 + Math.floor(rand() * 120);
      return item;
    });
    if (id === 'animals') items[2]!.aliases = ['Cougar', 'Mountain lion'];
    categories.push({ id, name, item_count: items.length, available_fields: fields, tags, active: id !== 'dog-breeds' });
    lists.set(id, { items, version: 3 });
  }
  const axes: AxisRow[] = [
    { id: 'alphabetical', name: 'Alphabetical', required_fields: [], enabled: true },
    { id: 'longer', name: 'Longer', required_fields: [], enabled: true },
    { id: 'newer', name: 'Newer', required_fields: ['year'], enabled: true },
  ];
  const bandOf: Record<string, Band> = { alphabetical: 'easy', longer: 'medium', newer: 'hard' };
  const pairs: PairRow[] = [];
  for (const c of categories) {
    for (const a of axes) {
      if (!a.required_fields.every((f) => c.available_fields.includes(f))) continue;
      if (c.id === 'rivers' && a.id === 'longer') continue; // unscored pair
      pairs.push({
        category_id: c.id,
        axis_id: a.id,
        playable: !(c.id === 'vegetables' && a.id === 'alphabetical'),
        difficulty: Math.round(rand() * 100) / 100,
        band: bandOf[a.id]!,
      });
    }
  }
  const playable = pairs.filter((p) => p.playable);

  // ---- puzzles: launch .. liveEnd + 30 (a few future gaps)
  const puzzles = new Map<string, PuzzleRec>();
  const pins = new Map<string, { category_id: string; axis_id: string; note: string | null }>();
  let uuid = 1;
  const newId = () => `00000000-0000-4000-8000-${String(uuid++).padStart(12, '0')}`;
  const lastDate = addDays(liveEnd, small ? 10 : 30);
  let prevAxis = '';
  for (let d = launch, i = 0; d <= lastDate; d = addDays(d, 1), i++) {
    const future = d > liveEnd;
    if (future && (i % 11 === 7 || d === addDays(liveEnd, 9))) continue; // unfilled dates
    let p = playable[Math.floor(rand() * playable.length)]!;
    for (let t = 0; t < 10 && p.axis_id === prevAxis; t++) p = playable[Math.floor(rand() * playable.length)]!;
    prevAxis = p.axis_id;
    puzzles.set(d, { id: newId(), number: numberOf(d), date: d, category_id: p.category_id, axis_id: p.axis_id, band: p.band, source: 'scheduler' });
  }
  const pinDate = addDays(liveEnd, 5);
  pins.set(pinDate, { category_id: 'films', axis_id: 'newer', note: 'Oscars week' });
  puzzles.set(pinDate, { id: newId(), number: numberOf(pinDate), date: pinDate, category_id: 'films', axis_id: 'newer', band: 'hard', source: 'pinned' });
  const adminDate = addDays(liveEnd, 3);
  if (puzzles.has(adminDate)) puzzles.get(adminDate)!.source = 'admin';

  // ---- stats + rejections for past/live puzzles
  const stats = new Map<string, { plays: number; account_plays: number; sum_altitude: number; sum_score: number }>();
  const rejections: RejectionRow[] = [];
  let rejId = 1;
  for (const p of puzzles.values()) {
    if (p.date > liveEnd) continue;
    const isLive = p.date >= liveStart;
    const plays = isLive ? Math.floor(rand() * 40) : Math.floor(20 + rand() * 400);
    if (plays === 0 || (!isLive && rand() < 0.06)) continue;
    const difficulty = p.band === 'easy' ? 1.3 : p.band === 'medium' ? 1 : 0.7;
    const avgAlt = (6 + rand() * 12) * difficulty;
    stats.set(p.id, {
      plays,
      account_plays: Math.floor(plays * (0.3 + rand() * 0.4)),
      sum_altitude: Math.round(avgAlt * plays),
      sum_score: Math.round(avgAlt * (160 + rand() * 60) * plays),
    });
  }
  const recent = [...puzzles.values()].filter((p) => p.date <= liveEnd).slice(small ? -6 : -25);
  const reasons = ['unknown', 'unknown', 'unknown', 'rule', 'duplicate'] as const;
  const rejCount = small ? 8 : 70;
  for (let i = 0; i < rejCount; i++) {
    const p = recent[i % recent.length]!;
    const input = INPUTS[i % INPUTS.length]!;
    const reason = reasons[Math.floor(rand() * reasons.length)]!;
    const list = lists.get(p.category_id)!;
    const first = now - Math.floor(rand() * 20 * 86_400_000);
    rejections.push({
      id: rejId++,
      puzzle_id: p.id,
      puzzle_number: p.number,
      puzzle_date: p.date,
      category_id: p.category_id,
      category_name: categories.find((c) => c.id === p.category_id)!.name,
      axis_id: p.axis_id,
      normalized: input.toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]/g, ''),
      reason,
      example_input: i % 3 === 0 ? input.replace(/\b\w/g, (m) => m.toUpperCase()) : input,
      prev_form: reason === 'unknown' && i % 2 ? null : list.items[i % list.items.length]!.name,
      count: Math.max(1, Math.floor(Math.pow(rand(), 3) * 240)),
      first_seen: new Date(first).toISOString(),
      last_seen: new Date(first + Math.floor(rand() * (now - first))).toISOString(),
      reviewed: i % 9 === 4,
      resolution: i % 9 === 4 ? 'ignored' : null,
    });
  }
  // duplicate normalized text in the same category, to show sibling resolution
  if (rejections.length > 3) {
    const src = rejections[0]!;
    const twin = recent.find((p) => p.category_id === src.category_id && p.id !== src.puzzle_id);
    if (twin) rejections.push({ ...src, id: rejId++, puzzle_id: twin.id, puzzle_number: twin.number, puzzle_date: twin.date, count: 3 });
  }

  const runs: SchedulerRunRow[] = [
    {
      id: 1,
      ran_at: new Date(Date.parse(`${ymd(now)}T00:05:02Z`) - (Date.parse(`${ymd(now)}T00:05:02Z`) > now ? 86_400_000 : 0)).toISOString(),
      inserted: 1,
      warnings: [...puzzlesGaps()].slice(0, 3).map((date) => ({ date, reason: 'No playable pair satisfies the cooldowns for this date' })),
    },
  ];

  function puzzlesGaps(): string[] {
    const out: string[] = [];
    for (let d = addDays(liveEnd, 1); d <= addDays(liveEnd, 30); d = addDays(d, 1)) if (!puzzles.has(d)) out.push(d);
    return out;
  }

  // ---- RPC implementations
  const requireAdmin = (): Result | null => (session && isAdmin ? null : pgError('ASA03', 'Admins only.'));
  const requireEditable = (date: unknown): Result | null =>
    typeof date !== 'string' || date <= liveEnd
      ? pgError('ASD01', `Live and past puzzles can't be changed. Pick a date after ${liveEnd}.`)
      : date < launch
        ? pgError('ASD02', 'That date is before launch.')
        : null;
  const checkPair = (categoryId: unknown, axisId: unknown): { band: Band } | Result => {
    const c = categories.find((x) => x.id === categoryId);
    if (!c) return pgError('ASD03', 'Unknown category.');
    const a = axes.find((x) => x.id === axisId);
    if (!a) return pgError('ASD03', 'Unknown axis.');
    if (!a.required_fields.every((f) => c.available_fields.includes(f)))
      return pgError('ASD04', "That axis needs data this category doesn't have.");
    return { band: pairs.find((p) => p.category_id === c.id && p.axis_id === a.id)?.band ?? 'medium' };
  };
  const puzzleJson = (date: string) => {
    const p = puzzles.get(date)!;
    return { id: p.id, number: p.number, date: p.date, category_id: p.category_id, axis_id: p.axis_id, band: p.band, source: p.source };
  };
  const upsert = (date: string, categoryId: string, axisId: string, band: Band, source: PuzzleSource) => {
    const existing = puzzles.get(date);
    puzzles.set(date, { id: existing?.id ?? newId(), number: numberOf(date), date, category_id: categoryId, axis_id: axisId, band, source });
  };

  const rpcs: Record<string, (a: Record<string, unknown>) => Result> = {
    is_admin: () => ok(!!session && isAdmin),
    get_answer_list: (a) => {
      const p = [...puzzles.values()].find((x) => x.id === a.p_puzzle_id);
      const readable = p && (isAdmin || (p.date >= liveStart && p.date <= liveEnd));
      if (!p || !readable) return pgError('ASP01', 'Puzzle not found.');
      const l = lists.get(p.category_id)!;
      const items = l.items.map((i) => ({ ...i }));
      return ok(opts.answerListShape === 'array' ? items : { items, version: l.version });
    },
    admin_upcoming: (a) => {
      const denied = requireAdmin();
      if (denied) return denied;
      const days = Math.min(Math.max(Number(a.p_days ?? 30), 1), 120);
      const rows = [];
      for (let d = liveStart; d <= addDays(liveEnd, days); d = addDays(d, 1)) {
        const p = puzzles.get(d);
        const pin = pins.get(d);
        rows.push({
          date: d,
          number: p?.number ?? null,
          puzzle_id: p?.id ?? null,
          category_id: p?.category_id ?? null,
          category_name: p ? categories.find((c) => c.id === p.category_id)!.name : null,
          axis_id: p?.axis_id ?? null,
          band: p?.band ?? null,
          source: p?.source ?? null,
          pinned: !!pin,
          pin_note: pin?.note ?? null,
          live: d >= liveStart && d <= liveEnd,
          editable: d > liveEnd,
        });
      }
      return ok(rows);
    },
    admin_set_puzzle: (a) => {
      const e = requireAdmin() ?? requireEditable(a.p_date);
      if (e) return e;
      const pair = checkPair(a.p_category_id, a.p_axis_id);
      if ('error' in pair) return pair;
      const date = a.p_date as string;
      pins.delete(date);
      upsert(date, a.p_category_id as string, a.p_axis_id as string, pair.band, 'admin');
      return ok(puzzleJson(date));
    },
    admin_veto: (a) => {
      const e = requireAdmin() ?? requireEditable(a.p_date);
      if (e) return e;
      const date = a.p_date as string;
      const deleted = puzzles.delete(date);
      pins.delete(date);
      return ok({ deleted });
    },
    admin_pin: (a) => {
      const e = requireAdmin() ?? requireEditable(a.p_date);
      if (e) return e;
      const pair = checkPair(a.p_category_id, a.p_axis_id);
      if ('error' in pair) return pair;
      const date = a.p_date as string;
      pins.set(date, { category_id: a.p_category_id as string, axis_id: a.p_axis_id as string, note: (a.p_note as string | null) ?? null });
      upsert(date, a.p_category_id as string, a.p_axis_id as string, pair.band, 'pinned');
      return ok(puzzleJson(date));
    },
    admin_unpin: (a) => {
      const e = requireAdmin() ?? requireEditable(a.p_date);
      if (e) return e;
      const date = a.p_date as string;
      const unpinned = pins.delete(date);
      if (puzzles.get(date)?.source === 'pinned') puzzles.delete(date);
      return ok({ unpinned });
    },
    admin_rejections: (a) => {
      const denied = requireAdmin();
      if (denied) return denied;
      const limit = Math.min(Math.max(Number(a.p_limit ?? 50), 1), 500);
      const offset = Math.max(Number(a.p_offset ?? 0), 0);
      const only = a.p_only_unreviewed !== false;
      const rows = rejections
        .filter((r) => !only || !r.reviewed)
        .sort((x, y) => y.count - x.count || y.last_seen.localeCompare(x.last_seen) || x.id - y.id)
        .slice(offset, offset + limit)
        .map((r) => ({ ...r }));
      return ok(rows);
    },
    admin_resolve_rejection: (a) => {
      const denied = requireAdmin();
      if (denied) return denied;
      const action = a.p_action;
      if (action !== 'added_item' && action !== 'added_alias' && action !== 'ignored')
        return pgError('ASD05', 'Action must be added_item, added_alias or ignored.');
      const r = rejections.find((x) => x.id === a.p_id);
      if (!r) return pgError('ASD05', 'Rejection not found.');
      const list = lists.get(r.category_id);
      let changed = false;
      if (action !== 'ignored' && !list) return pgError('ASD03', 'That category has no answer list.');
      if (action === 'added_item') {
        const item = a.p_item as AnswerItem | null;
        if (!item || typeof item.id !== 'string' || !item.id.trim() || typeof item.name !== 'string' || !item.name.trim())
          return pgError('ASD06', 'Item must have a string id and name; aliases/plurals must be arrays; year a number.');
        if (list!.items.some((x) => x.id === item.id.trim())) return pgError('ASD06', 'An item with that id already exists.');
        list!.items.push({ ...item, id: item.id.trim(), name: item.name.trim(), aliases: item.aliases ?? [] });
        changed = true;
      } else if (action === 'added_alias') {
        if (!a.p_alias_for_item_id) return pgError('ASD07', 'Pick the item this alias belongs to.');
        const target = list!.items.find((x) => x.id === a.p_alias_for_item_id);
        if (!target) return pgError('ASD07', 'No item with that id in this category.');
        const alias = String((a.p_item as { alias?: string } | null)?.alias ?? r.example_input).trim().slice(0, 200);
        if (!alias) return pgError('ASD07', 'The alias is empty.');
        const known = [target.name, ...(target.aliases ?? [])].some((x) => x.toLowerCase() === alias.toLowerCase());
        if (!known) {
          target.aliases = [...(target.aliases ?? []), alias];
          changed = true;
        }
      }
      if (changed) {
        list!.version++;
        const c = categories.find((x) => x.id === r.category_id)!;
        c.item_count = list!.items.length;
      }
      let resolved = 0;
      for (const x of rejections) {
        if (x.id === r.id || (x.category_id === r.category_id && x.normalized === r.normalized && !x.reviewed)) {
          x.reviewed = true;
          x.resolution = action;
          resolved++;
        }
      }
      return ok({ resolved, changed, version: list?.version ?? 1, item_count: list?.items.length ?? 0 });
    },
    admin_puzzle_stats: (a) => {
      const denied = requireAdmin();
      if (denied) return denied;
      const to = (a.p_to as string | undefined) ?? liveEnd;
      let from = (a.p_from as string | undefined) ?? addDays(liveStart, -30);
      if (diffDays(to, from) > 400) from = addDays(to, -400);
      const rows = [...puzzles.values()]
        .filter((p) => p.date >= from && p.date <= to)
        .sort((x, y) => y.date.localeCompare(x.date))
        .map((p) => {
          const s = stats.get(p.id);
          const rs = rejections.filter((r) => r.puzzle_id === p.id);
          return {
            puzzle_id: p.id,
            number: p.number,
            date: p.date,
            category_id: p.category_id,
            category_name: categories.find((c) => c.id === p.category_id)!.name,
            axis_id: p.axis_id,
            band: p.band,
            source: p.source,
            plays: s?.plays ?? 0,
            account_plays: s?.account_plays ?? 0,
            guest_plays: s ? s.plays - s.account_plays : 0,
            avg_altitude: s ? Math.round((s.sum_altitude / s.plays) * 100) / 100 : null,
            avg_score: s ? Math.round((s.sum_score / s.plays) * 10) / 10 : null,
            rejections: rs.reduce((n, r) => n + r.count, 0),
            distinct_rejections: rs.length,
          };
        });
      return ok(rows);
    },
  };

  const tables: Record<string, () => Record<string, unknown>[]> = {
    categories: () => (session && isAdmin ? categories.map((c) => ({ ...c })) : []),
    axes: () => (session && isAdmin ? axes.map((x) => ({ ...x })) : []),
    category_axis_pairs: () => (session && isAdmin ? pairs.map((p) => ({ ...p })) : []),
    scheduler_runs: () => (session && isAdmin ? runs.map((r) => ({ ...r })) : []),
    answer_lists: () =>
      session && isAdmin && !opts.hideAnswerListsTable
        ? [...lists.entries()].map(([category_id, l]) => ({ category_id, items: l.items.map((i) => ({ ...i })), version: l.version }))
        : [],
  };

  const delay = <T>(v: T): Promise<T> => (latency > 0 ? new Promise((res) => setTimeout(() => res(v), latency)) : Promise.resolve(v));

  function from(table: string) {
    let rows = (tables[table] ?? (() => []))();
    let single = false;
    const builder = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        rows = rows.filter((r) => r[col] === val);
        return builder;
      },
      order: (col: string, o?: { ascending?: boolean }) => {
        const dir = o?.ascending === false ? -1 : 1;
        rows = [...rows].sort((x, y) => String(x[col]).localeCompare(String(y[col])) * dir);
        return builder;
      },
      limit: (n: number) => {
        rows = rows.slice(0, n);
        return builder;
      },
      maybeSingle: () => {
        single = true;
        return builder;
      },
      then<R1, R2>(onOk: (v: Result) => R1, onErr?: (e: unknown) => R2) {
        calls.push({ name: `from:${table}`, args: null });
        return delay(ok(single ? (rows[0] ?? null) : rows)).then(onOk, onErr);
      },
    };
    return builder;
  }

  const client = {
    calls,
    auth: {
      getSession: () => Promise.resolve({ data: { session }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    rpc: (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      if (fail.has(name)) return delay(pgError('XX000', `Simulated failure in ${name}.`));
      const impl = rpcs[name];
      return delay(impl ? impl(args) : pgError('PGRST202', `Could not find the function public.${name}`));
    },
    from,
    functions: {
      invoke: (name: string) => {
        calls.push({ name: `fn:${name}`, args: null });
        if (name !== 'schedule-puzzles') return delay({ data: null, error: { message: 'not found', context: null } });
        if (!session) return delay({ data: null, error: fnError(401, 'unauthorized', 'Missing scheduler secret or admin token.') });
        if (!isAdmin) return delay({ data: null, error: fnError(403, 'forbidden', 'Admins only.') });
        const fromDate = addDays(liveEnd, 1);
        const warnings: SchedulerWarning[] = [];
        let inserted = 0;
        for (let d = fromDate, i = 0; i < 30; d = addDays(d, 1), i++) {
          if (puzzles.has(d)) continue;
          if (d === addDays(liveEnd, 9)) {
            warnings.push({ date: d, reason: 'No playable pair satisfies the cooldowns for this date' });
            continue;
          }
          const p = playable[Math.floor(rand() * playable.length)]!;
          upsert(d, p.category_id, p.axis_id, p.band, 'scheduler');
          inserted++;
        }
        runs.unshift({ id: runs.length + 1, ran_at: new Date().toISOString(), inserted, warnings });
        return delay({ data: { ok: true, trigger: 'admin', fromDate, horizonDays: 30, inserted, warnings }, error: null });
      },
    },
  };
  return client as unknown as SupabaseClient & { calls: { name: string; args: unknown }[] };
}

function fnError(status: number, code: string, message: string) {
  const body = JSON.stringify({ error: code, message });
  return { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: new Response(body, { status }) };
}
