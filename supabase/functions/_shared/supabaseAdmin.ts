/**
 * Deno-only: the service-role client and the bearer-token -> user lookup.
 * The service role bypasses RLS; only use it after the handler has checked access.
 */
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { AuthUser } from './core.ts';

export type AdminClient = SupabaseClient;

export function env(name: string, fallback?: string): string {
  const v = Deno.env.get(name);
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing environment variable ${name}`);
  }
  return v;
}

export function createAdminClient(): AdminClient {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** Resolves a user access token (JWT) to the user, or null if it is missing/invalid/expired. */
export async function getUser(admin: AdminClient, token: string): Promise<AuthUser | null> {
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  return { id: data.user.id, email: data.user.email ?? null, isAnonymous: data.user.is_anonymous === true };
}

export async function isAdmin(admin: AdminClient, userId: string): Promise<boolean> {
  const { data, error } = await admin.from('profiles').select('is_admin').eq('id', userId).maybeSingle();
  return !error && data?.is_admin === true;
}
