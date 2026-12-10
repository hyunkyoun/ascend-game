import { PageShell } from '../app/PageShell.tsx';
import { BackHome } from './PuzzleGate.tsx';

/** OAuth / magic-link landing. Phase 2 exchanges the code for a session here and redirects. */
export function AuthCallbackRoute() {
  return (
    <PageShell testId="auth-callback">
      <h1 className="page__title">Signing you in…</h1>
      <p className="page__text">Sign-in isn’t available yet.</p>
      <BackHome />
    </PageShell>
  );
}
