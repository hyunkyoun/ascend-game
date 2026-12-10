import { isDateKey } from './dates.ts';

export type DataSourceKind = 'fixture' | 'supabase';

export interface AppEnv {
  dataSource: DataSourceKind;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  /** Explicit VITE_LAUNCH_DATE, or null to use the data source's default. */
  launchDate: string | null;
  /** Base URL used in share text and invite links. */
  publicUrl: string;
}

export interface RawEnv {
  VITE_DATA_SOURCE?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  VITE_LAUNCH_DATE?: string;
  VITE_PUBLIC_URL?: string;
}

function clean(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/**
 * Parses Vite env vars. VITE_DATA_SOURCE picks the implementation; when it is unset the app
 * uses Supabase only if VITE_SUPABASE_URL is set, otherwise the local fixture data.
 */
export function parseEnv(raw: RawEnv, fallbackOrigin: string): AppEnv {
  const supabaseUrl = clean(raw.VITE_SUPABASE_URL);
  const requested = clean(raw.VITE_DATA_SOURCE)?.toLowerCase();
  const dataSource: DataSourceKind =
    requested === 'fixture' || requested === 'supabase' ? requested : supabaseUrl ? 'supabase' : 'fixture';
  const launch = clean(raw.VITE_LAUNCH_DATE);
  return {
    dataSource,
    supabaseUrl,
    supabaseAnonKey: clean(raw.VITE_SUPABASE_ANON_KEY),
    launchDate: launch && isDateKey(launch) ? launch : null,
    publicUrl: (clean(raw.VITE_PUBLIC_URL) ?? fallbackOrigin).replace(/\/+$/, ''),
  };
}

let cached: AppEnv | null = null;

export function appEnv(): AppEnv {
  if (!cached) {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';
    cached = parseEnv(import.meta.env as unknown as RawEnv, origin);
  }
  return cached;
}
