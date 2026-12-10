import { createBrowserRouter, RouterProvider } from 'react-router-dom';

// Placeholder shell. The App/UI agent replaces these routes (see docs/PLAN.md §9).
const router = createBrowserRouter([
  { path: '/', element: <main>Ascend</main> },
  { path: '/puzzle/:number', element: <main>Puzzle</main> },
  { path: '/i/:code', element: <main>Invite</main> },
  { path: '/scene-demo', lazy: () => import('../routes/SceneDemoRoute.tsx').then((m) => ({ Component: m.SceneDemoRoute })) },
  { path: '*', element: <main>Not found</main> },
]);

export function App() {
  return <RouterProvider router={router} />;
}
