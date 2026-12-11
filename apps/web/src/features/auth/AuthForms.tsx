import { useState, type FormEvent } from 'react';
import { useServices } from '../../app/services.tsx';
import { useAuth } from './AuthProvider.tsx';

export const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
export const USERNAME_HINT = '3–20 letters, numbers or _';

export function callbackUrl(path = '/auth/callback'): string {
  return `${window.location.origin}${path}`;
}

type Tab = 'sign-up' | 'sign-in' | 'reset';

/** Sign up / sign in / forgot password, plus "Continue with Google". */
export function AuthForms({ initialTab = 'sign-up' }: { initialTab?: Tab }) {
  const { data, store } = useServices();
  const auth = useAuth();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const switchTab = (t: Tab) => {
    setTab(t);
    setError(null);
    setInfo(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setInfo(null);
    if (tab === 'sign-up' && !USERNAME_PATTERN.test(username)) {
      setError(`Usernames are ${USERNAME_HINT}.`);
      return;
    }
    if (tab !== 'reset' && password.length < 6) {
      setError('Passwords need at least 6 characters.');
      return;
    }
    setBusy(true);
    try {
      if (tab === 'sign-up') {
        const r = await data.auth.signUp({ email: email.trim(), password, username, referralCode: store.read().referralCode });
        if (!r.ok) setError(r.message);
        else if (r.needsConfirmation) setInfo('Check your email to confirm your account, then sign in.');
      } else if (tab === 'sign-in') {
        const r = await data.auth.signIn(email.trim(), password);
        if (!r.ok) setError(r.message);
      } else {
        const r = await data.auth.requestPasswordReset(email.trim(), callbackUrl('/auth/callback?next=/auth/update-password'));
        if (!r.ok) setError(r.message);
        else setInfo('If that email has an account, a reset link is on its way.');
      }
    } finally {
      setBusy(false);
    }
  };

  const google = async () => {
    setError(null);
    const r = await data.auth.signInWithGoogle(callbackUrl());
    if (!r.ok) setError(r.message);
  };

  if (!auth.authAvailable) {
    return <p className="page__text">Accounts need the online version of Ascend.</p>;
  }

  return (
    <div className="auth" data-testid="auth-forms">
      {tab !== 'reset' && (
        <div className="auth__tabs" role="group" aria-label="Account">
          <button type="button" aria-pressed={tab === 'sign-up'} className="auth__tab" onClick={() => switchTab('sign-up')} data-testid="tab-sign-up">
            Create account
          </button>
          <button type="button" aria-pressed={tab === 'sign-in'} className="auth__tab" onClick={() => switchTab('sign-in')} data-testid="tab-sign-in">
            Sign in
          </button>
        </div>
      )}
      <form className="auth__form" onSubmit={submit} noValidate>
        {tab === 'reset' && <p className="page__text">Enter your email and we’ll send a link to choose a new password.</p>}
        <label>
          Email
          <input type="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} data-testid="auth-email" />
        </label>
        {tab === 'sign-up' && (
          <label>
            Username
            <input
              autoComplete="nickname"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={20}
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              aria-describedby="username-hint"
              data-testid="auth-username"
            />
            <small id="username-hint">{USERNAME_HINT}. Friends find you by it.</small>
          </label>
        )}
        {tab !== 'reset' && (
          <label>
            Password
            <input
              type="password"
              autoComplete={tab === 'sign-up' ? 'new-password' : 'current-password'}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              data-testid="auth-password"
            />
          </label>
        )}
        {error && (
          <p className="auth__error" role="alert" data-testid="auth-error">
            {error}
          </p>
        )}
        {info && (
          <p className="auth__info" role="status" data-testid="auth-info">
            {info}
          </p>
        )}
        <button type="submit" className="btn btn--amber btn--big" disabled={busy} data-testid="auth-submit">
          {busy ? 'One moment…' : tab === 'sign-up' ? 'Create account' : tab === 'sign-in' ? 'Sign in' : 'Send reset link'}
        </button>
      </form>
      {tab === 'sign-in' && (
        <button type="button" className="btn btn--link" onClick={() => switchTab('reset')} data-testid="forgot-password">
          Forgot your password?
        </button>
      )}
      {tab === 'reset' && (
        <button type="button" className="btn btn--link" onClick={() => switchTab('sign-in')}>
          Back to sign in
        </button>
      )}
      {tab !== 'reset' && (
        <>
          <p className="auth__or">or</p>
          <button type="button" className="btn btn--ghost auth__google" onClick={google} data-testid="google-sign-in">
            Continue with Google
          </button>
        </>
      )}
    </div>
  );
}

/** Username onboarding (OAuth sign-ups, or a name that was taken at sign-up). */
export function UsernameForm({ onDone }: { onDone?: () => void }) {
  const { data } = useServices();
  const auth = useAuth();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!USERNAME_PATTERN.test(name)) return setError(`Usernames are ${USERNAME_HINT}.`);
    setBusy(true);
    setError(null);
    try {
      await data.profiles.setUsername(name);
      await auth.refreshProfile();
      onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save that name.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="auth__form" onSubmit={submit} data-testid="username-form">
      <label>
        Pick a username
        <input
          autoComplete="nickname"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={20}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'onboard-hint onboard-error' : 'onboard-hint'}
          data-testid="onboard-username"
        />
        <small id="onboard-hint">{USERNAME_HINT}. Friends find you by it.</small>
      </label>
      {error && (
        <p id="onboard-error" className="auth__error" role="alert" data-testid="onboard-error">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn--amber" disabled={busy} data-testid="onboard-submit">
        {busy ? 'Saving…' : 'Save'}
      </button>
    </form>
  );
}
