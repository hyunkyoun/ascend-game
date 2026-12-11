import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { createBrowserRouter, RouterProvider, useRouteError } from 'react-router-dom';
import { createDataLayer, supabaseClientFor } from '../data/index.ts';
import { browserStorage } from '../lib/browserStorage.ts';
import { todayKey, wallNow } from '../lib/clock.ts';
import { appEnv } from '../lib/env.ts';
import { createLocalStore } from '../storage/localStore.ts';
import { createSyncService } from '../features/sync/syncService.ts';
import { AuthProvider } from '../features/auth/AuthProvider.tsx';
import { TodayRoute } from '../routes/TodayRoute.tsx';
import { PuzzleNumberRoute } from '../routes/PuzzleNumberRoute.tsx';
import { InviteRoute } from '../routes/InviteRoute.tsx';
import { NotFound } from '../routes/NotFoundRoute.tsx';
import { AscentScene } from '../scene/index.ts';
import { PageShell } from './PageShell.tsx';
import { ServicesProvider, useServices, type Services } from './services.tsx';
import './app.css';
import './social.css';

function createServices(): Services {
  const env = appEnv();
  const storage = browserStorage();
  const data = createDataLayer(env, { storage, today: todayKey });
  const store = createLocalStore(storage);
  return {
    env,
    data,
    store,
    sync: createSyncService(data, store),
    supabase: supabaseClientFor(env),
    now: wallNow,
  };
}

let services: Services | null = null;
let configError: string | null = null;
try {
  services = createServices();
} catch (err) {
  configError = err instanceof Error ? err.message : String(err);
}

// Dev-only handle for debugging and e2e checks (e.g. window.__ascend.data.results.submitted).
if (import.meta.env.DEV && typeof window !== 'undefined' && services) {
  (window as unknown as { __ascend: Services }).__ascend = services;
}

function RouteError() {
  const error = useRouteError();
  console.error(error);
  return (
    <PageShell testId="route-error">
      <h1 className="page__title">Something went wrong</h1>
      <p className="page__text">Reload the page to try again. Your progress is saved on this device.</p>
      <button type="button" className="btn btn--amber" onClick={() => window.location.reload()}>
        Reload
      </button>
    </PageShell>
  );
}

const AdminRoute = lazy(() => import('../routes/AdminRoute.tsx'));

/** /admin with the app's shared client, so it sees the same session as the rest of the app. */
function AdminWithClient() {
  const { supabase } = useServices();
  return (
    <Suspense fallback={null}>
      <AdminRoute {...(supabase ? { client: supabase } : {})} />
    </Suspense>
  );
}

const lazyRoute = (load: () => Promise<{ Component: React.ComponentType }>) => ({ lazy: load });

/**
 * Shown while a lazy route's chunk loads on a direct visit (e.g. opening /account): the router
 * renders the root route's hydrate fallback until the first match is ready.
 */
function RouteLoading() {
  return (
    <PageShell testId="route-loading">
      <p className="page__text" aria-busy="true">
        Loading…
      </p>
    </PageShell>
  );
}

const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    hydrateFallbackElement: <RouteLoading />,
    children: [
      { path: '/', element: <TodayRoute /> },
      { path: '/puzzle/:number', element: <PuzzleNumberRoute /> },
      { path: '/i/:code', element: <InviteRoute /> },
      { path: '/account', ...lazyRoute(() => import('../routes/AccountRoute.tsx').then((m) => ({ Component: m.AccountRoute }))) },
      { path: '/friends', ...lazyRoute(() => import('../routes/FriendsRoute.tsx').then((m) => ({ Component: m.FriendsRoute }))) },
      { path: '/auth/callback', ...lazyRoute(() => import('../routes/AuthCallbackRoute.tsx').then((m) => ({ Component: m.AuthCallbackRoute }))) },
      {
        path: '/auth/update-password',
        ...lazyRoute(() => import('../routes/UpdatePasswordRoute.tsx').then((m) => ({ Component: m.UpdatePasswordRoute }))),
      },
      { path: '/admin', element: <AdminWithClient /> },
      { path: '/scene-demo', ...lazyRoute(() => import('../routes/SceneDemoRoute.tsx').then((m) => ({ Component: m.SceneDemoRoute }))) },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

/** Waits for the data layer (e.g. the launch date) before showing any route. */
function Bootstrap({ svc }: { svc: Services }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const load = useCallback(() => {
    setState('loading');
    svc.data.ready().then(
      () => setState('ready'),
      () => setState('failed'),
    );
  }, [svc]);
  useEffect(load, [load]);

  if (state === 'failed') {
    return (
      <PageShell testId="bootstrap-offline">
        <h1 className="page__title">Couldn’t reach Ascend</h1>
        <p className="page__text">Check your connection, then try again.</p>
        <button type="button" className="btn btn--amber" onClick={load}>
          Try again
        </button>
      </PageShell>
    );
  }
  if (state === 'loading') {
    return (
      <div className="game is-loading">
        <AscentScene altitude={0} status="ready" lastEvent={null} eventSeq={0} />
      </div>
    );
  }
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}

export function App() {
  if (!services) {
    return (
      <main className="page__body" data-testid="config-error">
        <div className="card page__card">
          <h1 className="page__title">Ascend isn’t configured</h1>
          <p className="page__text">{configError}</p>
        </div>
      </main>
    );
  }
  return (
    <ServicesProvider value={services}>
      <Bootstrap svc={services} />
    </ServicesProvider>
  );
}
