import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppEnv } from '../lib/env.ts';
import type { StorageLike } from '../lib/browserStorage.ts';
import { isDateKey, dateForPuzzleNumber, puzzleNumberForDate } from '../lib/dates.ts';
import { createCalendar, resolveFixtureLaunchDate } from './calendar.ts';
import { createFixturePuzzleSource } from './fixture/fixturePuzzleSource.ts';
import {
  FixtureAuthRepo,
  FixtureFriendsRepo,
  FixtureProfileRepo,
  FixtureReferralRepo,
  FixtureRejectionLog,
  FixtureResultsRepo,
} from './fixture/fixtureRepos.ts';
import { getSupabase } from './supabase/client.ts';
import { createSupabasePuzzleSource } from './supabase/supabasePuzzleSource.ts';
import {
  SupabaseAuthRepo,
  SupabaseFriendsRepo,
  SupabaseProfileRepo,
  SupabaseReferralRepo,
  SupabaseRejectionLog,
  SupabaseResultsRepo,
} from './supabase/supabaseRepos.ts';
import type { DataLayer, PuzzleCalendar } from './types.ts';

export type * from './types.ts';
export { RepoError } from './types.ts';

export interface DataDeps {
  storage: StorageLike | null;
  /** Today's local date key. */
  today: () => string;
}

export function createFixtureDataLayer(env: AppEnv, deps: DataDeps): DataLayer {
  const launchDate = resolveFixtureLaunchDate(env.launchDate, deps.today(), deps.storage);
  const calendar = createCalendar(launchDate, deps.today);
  return {
    kind: 'fixture',
    ready: () => Promise.resolve(),
    puzzles: createFixturePuzzleSource(calendar),
    auth: new FixtureAuthRepo(deps.storage),
    results: new FixtureResultsRepo(),
    profiles: new FixtureProfileRepo(deps.storage),
    friends: new FixtureFriendsRepo(),
    referrals: new FixtureReferralRepo(),
    rejections: new FixtureRejectionLog(),
  };
}

/** A calendar whose launch date arrives later (app_settings.launch_date). */
function lateCalendar(initial: string, today: () => string): PuzzleCalendar & { setLaunchDate(d: string): void } {
  let launch = initial;
  return {
    get launchDate() {
      return launch;
    },
    setLaunchDate(d) {
      launch = d;
    },
    today,
    todayNumber: () => puzzleNumberForDate(launch, today()),
    numberForDate: (date) => puzzleNumberForDate(launch, date),
    dateForNumber: (number) => dateForPuzzleNumber(launch, number),
  };
}

export function createSupabaseDataLayer(env: AppEnv, deps: DataDeps, sb: SupabaseClient): DataLayer {
  const calendar = lateCalendar(env.launchDate ?? deps.today(), deps.today);
  let loaded: Promise<void> | null = null;
  const ready = () =>
    (loaded ??= (async () => {
      const { data, error } = await sb.from('app_settings').select('launch_date').limit(1).maybeSingle();
      const d = data?.launch_date;
      if (!error && isDateKey(d)) calendar.setLaunchDate(d);
      else if (!env.launchDate) {
        loaded = null; // allow a retry
        throw new Error('Could not load the launch date');
      }
    })());
  return {
    kind: 'supabase',
    ready,
    puzzles: createSupabasePuzzleSource(sb, calendar),
    auth: new SupabaseAuthRepo(sb, env.supabaseUrl!, env.supabaseAnonKey!),
    results: new SupabaseResultsRepo(sb),
    profiles: new SupabaseProfileRepo(sb),
    friends: new SupabaseFriendsRepo(sb),
    referrals: new SupabaseReferralRepo(sb),
    rejections: new SupabaseRejectionLog(sb),
  };
}

/** The shared Supabase client, or null in fixture mode (the admin page takes it). */
export function supabaseClientFor(env: AppEnv): SupabaseClient | null {
  if (env.dataSource !== 'supabase' || !env.supabaseUrl || !env.supabaseAnonKey) return null;
  return getSupabase(env.supabaseUrl, env.supabaseAnonKey);
}

/** Picks the data implementation from VITE_DATA_SOURCE (see lib/env.ts). */
export function createDataLayer(env: AppEnv, deps: DataDeps): DataLayer {
  if (env.dataSource === 'fixture') return createFixtureDataLayer(env, deps);
  const sb = supabaseClientFor(env);
  // Fail loudly: silently serving fixture puzzles in production would be far worse.
  if (!sb) throw new Error('VITE_DATA_SOURCE is "supabase" but VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set.');
  return createSupabaseDataLayer(env, deps, sb);
}
