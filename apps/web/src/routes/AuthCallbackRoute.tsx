import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PageShell } from '../app/PageShell.tsx';
import { useServices } from '../app/services.tsx';
import { useAuth } from '../features/auth/AuthProvider.tsx';

type Failure = { message: string; flow: 'recovery' | 'signup' | 'oauth' | undefined };

/**
 * /auth/callback: finishes an OAuth or email-link redirect (PKCE code exchange), then goes to
 * the password form (recovery), username onboarding (no username yet) or home. Errors are shown
 * as fixed app text chosen by error code, never text taken from the URL.
 */
export function AuthCallbackRoute() {
  const { data } = useServices();
  const auth = useAuth();
  const navigate = useNavigate();
  const [failure, setFailure] = useState<Failure | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      const r = await data.auth.completeRedirect();
      if (!r.ok) return setFailure({ message: r.message, flow: r.flow });
      if (r.recovery) return navigate('/auth/update-password', { replace: true });
      const profile = await data.profiles.getCurrentProfile().catch(() => null);
      await auth.refreshProfile();
      navigate(profile && !profile.username ? '/account' : '/', { replace: true });
    })().catch(() => setFailure({ message: 'Couldn’t finish signing in. Try again.', flow: undefined }));
  }, [data, auth, navigate]);

  if (failure) {
    const confirmed = failure.flow === 'signup' && /confirmed/.test(failure.message);
    return (
      <PageShell testId="auth-callback">
        <h1 className="page__title">{confirmed ? 'Email confirmed' : failure.flow === 'recovery' ? 'Reset link didn’t work' : 'Sign-in didn’t work'}</h1>
        <p className="page__text" data-testid="auth-callback-error">
          {failure.message}
        </p>
        <Link to="/account" className="btn btn--amber" data-testid="auth-callback-next">
          {confirmed ? 'Sign in' : failure.flow === 'recovery' ? 'Ask for a new link' : 'Try again'}
        </Link>
      </PageShell>
    );
  }

  return (
    <PageShell testId="auth-callback">
      <h1 className="page__title" aria-busy="true">
        Signing you in…
      </h1>
    </PageShell>
  );
}
