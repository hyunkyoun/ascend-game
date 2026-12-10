import { createBrowserRouter, RouterProvider, useRouteError } from 'react-router-dom';
import { createDataLayer } from '../data/index.ts';
import { browserStorage } from '../lib/browserStorage.ts';
import { monotonicNow, todayKey } from '../lib/clock.ts';
import { appEnv } from '../lib/env.ts';
import { createLocalStore } from '../storage/localStore.ts';
import { TodayRoute } from '../routes/TodayRoute.tsx';
import { PuzzleNumberRoute } from '../routes/PuzzleNumberRoute.tsx';
import { InviteRoute } from '../routes/InviteRoute.tsx';
import { AccountRoute } from '../routes/AccountRoute.tsx';
import { AuthCallbackRoute } from '../routes/AuthCallbackRoute.tsx';
import { NotFound } from '../routes/NotFoundRoute.tsx';
import { PageShell } from './PageShell.tsx';
import { ServicesProvider, type Services } from './services.tsx';
import './app.css';

function createServices(): Services {
  const env = appEnv();
  const storage = browserStorage();
  return {
    env,
    data: createDataLayer(env, { storage, today: todayKey }),
    store: createLocalStore(storage),
    now: monotonicNow,
  };
}

const services = createServices();

// Dev-only handle for debugging and e2e checks (e.g. window.__ascend.data.results.submitted).
if (import.meta.env.DEV && typeof window !== 'undefined') {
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

const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    children: [
      { path: '/', element: <TodayRoute /> },
      { path: '/puzzle/:number', element: <PuzzleNumberRoute /> },
      { path: '/i/:code', element: <InviteRoute /> },
      { path: '/account', element: <AccountRoute /> },
      { path: '/auth/callback', element: <AuthCallbackRoute /> },
      { path: '/admin', lazy: () => import('../routes/AdminRoute.tsx').then((m) => ({ Component: m.AdminRoute })) },
      { path: '/scene-demo', lazy: () => import('../routes/SceneDemoRoute.tsx').then((m) => ({ Component: m.SceneDemoRoute })) },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

export function App() {
  return (
    <ServicesProvider value={services}>
      <RouterProvider router={router} />
    </ServicesProvider>
  );
}
