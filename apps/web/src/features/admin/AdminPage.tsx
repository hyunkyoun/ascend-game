/**
 * The admin page body. Takes a SupabaseClient; shows "Admins only" unless the session belongs to
 * an admin. That gate is cosmetic: every admin RPC and admin table is protected server-side.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { checkAdminAccess, fetchCatalog, type AccessState } from './adminClient.ts';
import { createListCache } from './listCache.ts';
import type { Catalog } from './types.ts';
import { RejectionsSection } from './components/RejectionsSection.tsx';
import { ScheduleSection } from './components/ScheduleSection.tsx';
import { StatsSection } from './components/StatsSection.tsx';
import { Spinner } from './components/ui.tsx';
import './admin.css';

type Tab = 'schedule' | 'rejections' | 'stats';
const TABS: { id: Tab; label: string; short: string }[] = [
  { id: 'schedule', label: 'Schedule', short: 'Schedule' },
  { id: 'rejections', label: 'Rejected answers', short: 'Rejections' },
  { id: 'stats', label: 'Puzzle stats', short: 'Stats' },
];

function tabFromHash(): Tab {
  const h = typeof window !== 'undefined' ? window.location.hash.slice(1) : '';
  return TABS.some((t) => t.id === h) ? (h as Tab) : 'schedule';
}

export function AdminPage(props: { client: SupabaseClient; banner?: string }) {
  const { client } = props;
  const [access, setAccess] = useState<AccessState | 'checking'>('checking');
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lists = useMemo(() => createListCache(client), [client]);

  const recheck = useCallback(() => {
    checkAdminAccess(client).then(setAccess, () => setAccess('not-admin'));
  }, [client]);

  useEffect(() => {
    recheck();
    const { data } = client.auth.onAuthStateChange(() => recheck());
    return () => data.subscription.unsubscribe();
  }, [client, recheck]);

  useEffect(() => {
    if (access !== 'admin') return;
    fetchCatalog(client).then(
      (c) => {
        setCatalog(c);
        setCatalogError(null);
      },
      (e: unknown) => setCatalogError(e instanceof Error ? e.message : 'Failed to load.'),
    );
  }, [client, access]);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => {
      clearInterval(t);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);

  if (access !== 'admin') {
    return (
      <div className="adm adm--gate">
        <div className="adm-gate">
          {access === 'checking' ? (
            <Spinner label="Checking access…" />
          ) : (
            <>
              <h1>Admins only</h1>
              <p className="adm-muted">
                {access === 'signed-out' ? 'Sign in with an admin account to use this page.' : 'This account does not have admin access.'}
              </p>
              <a className="adm-btn" href="/">
                Back to Ascend
              </a>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="adm">
      <header className="adm-top">
        <div className="adm-top__inner">
          <a className="adm-brand" href="/">
            <span className="adm-brand__mark" aria-hidden="true" />
            Ascend <span className="adm-muted">admin</span>
          </a>
          <nav className="adm-tabs" role="tablist" aria-label="Admin sections">
            {TABS.map((t) => (
              <a
                key={t.id}
                href={`#${t.id}`}
                role="tab"
                aria-selected={tab === t.id}
                className={`adm-tab${tab === t.id ? ' is-active' : ''}`}
                onClick={() => setTab(t.id)}
              >
                <span className="adm-tab__long">{t.label}</span>
                <span className="adm-tab__short">{t.short}</span>
              </a>
            ))}
          </nav>
        </div>
        {props.banner && <div className="adm-devbanner">{props.banner}</div>}
      </header>
      <main className="adm-main">
        {tab === 'schedule' && <ScheduleSection client={client} catalog={catalog} catalogError={catalogError} nowMs={nowMs} />}
        {tab === 'rejections' && <RejectionsSection client={client} catalog={catalog} lists={lists} nowMs={nowMs} />}
        {tab === 'stats' && <StatsSection client={client} />}
      </main>
    </div>
  );
}
