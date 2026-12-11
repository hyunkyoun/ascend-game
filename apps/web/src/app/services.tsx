import { createContext, useContext, type ReactNode } from 'react';
import type { DataLayer } from '../data/types.ts';
import type { LocalStore } from '../storage/localStore.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppEnv } from '../lib/env.ts';
import type { SyncService } from '../features/sync/syncService.ts';

/** App-wide singletons: server access (data), local state (store), sync and config (env). */
export interface Services {
  env: AppEnv;
  data: DataLayer;
  store: LocalStore;
  /** Local -> server result sync (submissions, retries, guest claims). */
  sync: SyncService;
  /** The shared Supabase client (null in fixture mode). */
  supabase: SupabaseClient | null;
  /** Epoch-ms clock for run timing (monotonic in the browser). */
  now: () => number;
}

const ServicesContext = createContext<Services | null>(null);

export function ServicesProvider({ value, children }: { value: Services; children: ReactNode }) {
  return <ServicesContext.Provider value={value}>{children}</ServicesContext.Provider>;
}

export function useServices(): Services {
  const v = useContext(ServicesContext);
  if (!v) throw new Error('useServices() needs a <ServicesProvider>');
  return v;
}
