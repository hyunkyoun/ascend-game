import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let shared: SupabaseClient | null = null;

/**
 * The one Supabase client for the whole app (data layer, auth and the admin page share it, so
 * they share the session). PKCE flow: OAuth and email links come back to /auth/callback?code=...
 */
export function getSupabase(url: string, anonKey: string): SupabaseClient {
  if (!shared) {
    shared = createClient(url, anonKey, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
  }
  return shared;
}
