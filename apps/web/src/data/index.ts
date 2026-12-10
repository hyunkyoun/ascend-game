import type { AppEnv } from '../lib/env.ts';
import type { StorageLike } from '../lib/browserStorage.ts';
import { createCalendar, resolveFixtureLaunchDate } from './calendar.ts';
import { createFixturePuzzleSource } from './fixture/fixturePuzzleSource.ts';
import { FixtureProfileRepo, FixtureReferralRepo, FixtureRejectionLog, FixtureResultsRepo } from './fixture/fixtureRepos.ts';
import type { DataLayer } from './types.ts';

export type * from './types.ts';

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
    puzzles: createFixturePuzzleSource(calendar),
    results: new FixtureResultsRepo(),
    profiles: new FixtureProfileRepo(deps.storage),
    referrals: new FixtureReferralRepo(),
    rejections: new FixtureRejectionLog(),
  };
}

/**
 * Picks the data implementation from VITE_DATA_SOURCE (see lib/env.ts).
 * Phase 2 adds createSupabaseDataLayer(env, deps) in data/supabase/ and returns it here.
 */
export function createDataLayer(env: AppEnv, deps: DataDeps): DataLayer {
  if (env.dataSource === 'supabase') {
    console.warn('[ascend] VITE_DATA_SOURCE=supabase is not implemented yet; using fixture data.');
  }
  return createFixtureDataLayer(env, deps);
}
