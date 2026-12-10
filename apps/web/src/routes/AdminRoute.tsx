/**
 * /admin (lazy). Pass the app's shared, signed-in `client`; without one, a client is created from
 * VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (this page has no sign-in UI of its own).
 *
 * Dev only: `/admin?mock=1` renders against an in-memory fake backend (also `mock=notadmin`,
 * `mock=signedout`, `mock=fail` to make resolves fail and exercise rollback).
 */
import { useEffect, useState } from 'react';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AdminPage } from '../features/admin/AdminPage.tsx';

let fallbackClient: SupabaseClient | null = null;
function getFallbackClient(): SupabaseClient | null {
  if (fallbackClient) return fallbackClient;
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (!url || !key) return null;
  fallbackClient = createClient(url, key);
  return fallbackClient;
}

export default function AdminRoute({ client }: { client?: SupabaseClient }) {
  const [resolved, setResolved] = useState<{ client: SupabaseClient | null; banner?: string } | null>(
    client ? { client } : null,
  );

  useEffect(() => {
    if (client) {
      setResolved({ client });
      return;
    }
    const mock = import.meta.env.DEV ? new URLSearchParams(window.location.search).get('mock') : null;
    if (import.meta.env.DEV && mock) {
      let alive = true;
      void import('../features/admin/dev/fakeClient.ts').then(({ createFakeAdminClient }) => {
        if (!alive) return;
        setResolved({
          client: createFakeAdminClient({
            latencyMs: 250,
            signedIn: mock !== 'signedout',
            isAdmin: mock !== 'notadmin',
            failRpcs: mock === 'fail' ? ['admin_resolve_rejection', 'admin_set_puzzle'] : [],
          }),
          banner: 'Mock data (dev only): nothing is saved.',
        });
      });
      return () => {
        alive = false;
      };
    }
    setResolved({ client: getFallbackClient() });
  }, [client]);

  if (!resolved) return null;
  if (!resolved.client) {
    return (
      <main style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
        Admin is not configured: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.
      </main>
    );
  }
  return <AdminPage client={resolved.client} {...(resolved.banner ? { banner: resolved.banner } : {})} />;
}
