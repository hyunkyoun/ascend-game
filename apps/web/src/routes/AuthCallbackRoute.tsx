import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PageShell } from '../app/PageShell.tsx';
import { useServices } from '../app/services.tsx';
import { useAuth } from '../features/auth/AuthProvider.tsx';

/**
 * /auth/callback: finishes an OAuth or email-link redirect (PKCE code exchange), then goes to
 * the password form (recovery), username onboarding (no username yet) or home.
 */
export function AuthCallbackRoute() {
  const { data } = useServices();
  const auth = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      const r = await data.auth.completeRedirect();
      if (!r.ok) return setError(r.message);
      if (r.recovery) return navigate('/auth/update-password', { replace: true });
      const profile = await data.profiles.getCurrentProfile().catch(() => null);
      await auth.refreshProfile();
      navigate(profile && !profile.username ? '/account' : '/', { replace: true });
    })().catch(() => setError('Couldn’t finish signing in. Try again.'));
  }, [data, auth, navigate]);

  return (
    <PageShell testId="auth-callback">
      {error ? (
        <>
          <h1 className="page__title">Sign-in didn’t work</h1>
          <p className="page__text" data-testid="auth-callback-error">
            {error}
          </p>
          <Link to="/account" className="btn btn--amber">
            Try again
          </Link>
        </>
      ) : (
        <h1 className="page__title" aria-busy="true">
          Signing you in…
        </h1>
      )}
    </PageShell>
  );
}
