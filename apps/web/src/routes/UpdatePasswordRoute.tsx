import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { PageShell } from '../app/PageShell.tsx';
import { useServices } from '../app/services.tsx';
import { useAuth } from '../features/auth/AuthProvider.tsx';

/** /auth/update-password: reached from a password-reset email (via /auth/callback). */
export function UpdatePasswordRoute() {
  const { data } = useServices();
  const auth = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < 6) return setError('Passwords need at least 6 characters.');
    if (password !== confirm) return setError('The two passwords don’t match.');
    setBusy(true);
    setError(null);
    const r = await data.auth.updatePassword(password);
    setBusy(false);
    if (r.ok) setDone(true);
    else setError(r.message);
  };

  if (auth.status !== 'signed-in') {
    return (
      <PageShell testId="update-password">
        <h1 className="page__title">Reset link expired</h1>
        <p className="page__text">{auth.status === 'loading' ? 'Checking your link…' : 'Ask for a new reset link and try again.'}</p>
        {auth.status === 'guest' && (
          <Link to="/account" className="btn btn--amber">
            Back to sign in
          </Link>
        )}
      </PageShell>
    );
  }

  return (
    <PageShell testId="update-password">
      <h1 className="page__title">Choose a new password</h1>
      {done ? (
        <>
          <p className="page__text" role="status" data-testid="password-updated">
            Password updated.
          </p>
          <Link to="/" className="btn btn--amber">
            Play today’s puzzle
          </Link>
        </>
      ) : (
        <form className="auth__form" onSubmit={submit}>
          <label>
            New password
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="new-password" />
          </label>
          <label>
            Repeat it
            <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} data-testid="new-password-confirm" />
          </label>
          {error && (
            <p className="auth__error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="btn btn--amber" disabled={busy} data-testid="update-password-submit">
            {busy ? 'Saving…' : 'Save password'}
          </button>
        </form>
      )}
    </PageShell>
  );
}
