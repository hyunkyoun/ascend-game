import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PageShell } from '../app/PageShell.tsx';
import { useServices } from '../app/services.tsx';
import type { InviteRow, ResultSummary } from '../data/types.ts';
import { AuthForms, UsernameForm } from '../features/auth/AuthForms.tsx';
import { useAuth } from '../features/auth/AuthProvider.tsx';
import { InvitePanel, inviteUrl } from '../features/invites/InvitePanel.tsx';
import { currentStreak } from '../features/streaks/streak.ts';
import { formatScore } from '../game/format.ts';
import { clearEntitlementCache } from '../entitlements/hasEntitlement.ts';
import { forgetAccount } from '../storage/localStore.ts';
import { BackHome } from './PuzzleGate.tsx';

/** /account: sign-up / sign-in for guests, username onboarding, then the player's dashboard. */
export function AccountRoute() {
  const auth = useAuth();

  if (auth.status === 'loading') {
    return (
      <PageShell testId="account-loading">
        <p className="page__text" aria-busy="true">
          Loading…
        </p>
      </PageShell>
    );
  }

  if (auth.status === 'guest') {
    return (
      <PageShell testId="account-guest">
        <h1 className="page__title">Your Ascend account</h1>
        <p className="page__text">Keep your streak across devices, add friends and compare climbs. Today’s result comes with you.</p>
        <AuthForms />
        <p className="page__fine">
          <Link to="/">Back to today’s puzzle</Link>
        </p>
      </PageShell>
    );
  }

  if (!auth.profile) {
    return (
      <PageShell testId="account-loading">
        <p className="page__text" aria-busy="true">
          Loading your profile…
        </p>
      </PageShell>
    );
  }

  if (!auth.profile.username) {
    return (
      <PageShell testId="account-onboarding">
        <h1 className="page__title">One last step</h1>
        <p className="page__text">Choose the name your friends will see.</p>
        <UsernameForm />
      </PageShell>
    );
  }

  return <Dashboard />;
}

function Dashboard() {
  const { data, env, store } = useServices();
  const auth = useAuth();
  const navigate = useNavigate();
  const profile = auth.profile!;
  const [history, setHistory] = useState<ResultSummary[] | null>(null);
  const [refCount, setRefCount] = useState<number | null>(null);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let alive = true;
    data.profiles.myResults(30).then((r) => alive && setHistory(r), () => alive && setHistory([]));
    data.profiles.referralCount().then((n) => alive && setRefCount(n), () => {});
    data.profiles.listInvites().then((r) => alive && setInvites(r), () => {});
    return () => {
      alive = false;
    };
  }, [data]);

  const streak = currentStreak(profile, data.puzzles.calendar.todayNumber());
  const link = inviteUrl(env.publicUrl, profile.referralCode);

  const signOut = async () => {
    // AuthProvider clears entitlements and this account's submitted results on sign-out.
    await auth.signOut();
    navigate('/');
  };

  // Delete confirmation: focus moves in (to the safe choice), Escape cancels, focus returns.
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const closeConfirm = () => {
    setConfirmDelete(false);
    setDeleteError(null);
    requestAnimationFrame(() => deleteTrigger.current?.focus());
  };
  useEffect(() => {
    if (confirmDelete) keepButton.current?.focus();
  }, [confirmDelete]);

  const deleteAccount = async () => {
    setDeleting(true);
    setDeleteError(null);
    const r = await data.auth.deleteAccount();
    setDeleting(false);
    if (!r.ok) {
      setDeleteError(r.message);
      return;
    }
    // API.md: after delete-account, sign out and clear local data: only the deleted account's
    // (guest results and other accounts on this device are not theirs to lose).
    store.update((s) => forgetAccount(s, profile.id, { keepPending: false }));
    clearEntitlementCache();
    await auth.signOut().catch(() => {});
    navigate('/');
  };

  return (
    <PageShell testId="account-dashboard">
      <p className="page__kicker">Signed in as</p>
      <h1 className="page__title">
        <span className="page__name" data-testid="account-username">
          {profile.username}
        </span>
      </h1>
      <dl className="account__stats" data-testid="account-stats">
        <div>
          <dt>Streak</dt>
          <dd data-testid="account-streak">{streak}</dd>
        </div>
        <div>
          <dt>Best streak</dt>
          <dd data-testid="account-max-streak">{profile.maxStreak}</dd>
        </div>
        <div>
          <dt>Played</dt>
          <dd data-testid="account-games">{profile.gamesPlayed}</dd>
        </div>
        <div>
          <dt>Best score</dt>
          <dd data-testid="account-best">{formatScore(profile.bestScore)}</dd>
        </div>
      </dl>

      <section className="account__section" aria-labelledby="history-h">
        <h2 id="history-h" className="account__h">
          Recent climbs
        </h2>
        {history === null ? (
          <p className="friends__muted">Loading…</p>
        ) : history.length === 0 ? (
          <p className="friends__muted" data-testid="history-empty">
            No climbs yet. <Link to="/">Play today’s puzzle</Link>
          </p>
        ) : (
          <ul className="account__history" data-testid="score-history">
            {history.map((h) => (
              <li key={h.puzzleId} data-testid="history-row">
                <span>{h.puzzleNumber !== null ? `#${h.puzzleNumber}` : 'Past puzzle'}</span>
                <span>{formatScore(h.score)}</span>
                <span className="friends__muted">alt {h.altitude}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="account__section" aria-labelledby="invite-h">
        <h2 id="invite-h" className="account__h">
          Invite friends
        </h2>
        <p className="page__text">
          Your link: <code data-testid="referral-link">{link}</code>
        </p>
        <p className="friends__muted" data-testid="referral-count">
          {refCount === null ? '' : refCount === 1 ? '1 friend joined with your link' : `${refCount} friends joined with your link`}
        </p>
        <InvitePanel />
        {invites.length > 0 && (
          <ul className="account__invites" data-testid="invites-list">
            {invites.map((i) => (
              <li key={i.id}>
                <span>{i.email ?? 'Invite'}</span>
                <span className="friends__muted">{i.status === 'joined' ? 'Joined' : 'Sent'}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="account__actions">
        <Link to="/friends" className="btn btn--ghost" data-testid="account-friends">
          Friends
        </Link>
        <BackHome />
        <button type="button" className="btn btn--ghost" onClick={signOut} data-testid="sign-out">
          Sign out
        </button>
      </div>

      <section className="account__danger">
        <button
          ref={deleteTrigger}
          type="button"
          className="btn btn--link account__delete"
          onClick={() => setConfirmDelete(true)}
          aria-expanded={confirmDelete}
          aria-controls="delete-confirm"
          disabled={confirmDelete}
          data-testid="delete-account"
        >
          Delete account
        </button>
        {confirmDelete && (
          <div
            id="delete-confirm"
            role="alertdialog"
            aria-modal="false"
            aria-labelledby="delete-h"
            data-testid="delete-confirm"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !deleting) {
                e.stopPropagation();
                closeConfirm();
              }
            }}
          >
            <p id="delete-h" className="page__text">
              Delete your account, results, friends and invites? This can’t be undone.
            </p>
            <button type="button" className="btn btn--coral" disabled={deleting} onClick={deleteAccount} data-testid="delete-confirm-button">
              {deleting ? 'Deleting…' : 'Delete forever'}
            </button>
            <button ref={keepButton} type="button" className="btn btn--link" disabled={deleting} onClick={closeConfirm} data-testid="delete-cancel">
              Keep my account
            </button>
            {deleteError && (
              <p className="auth__error" role="alert">
                {deleteError}
              </p>
            )}
          </div>
        )}
      </section>
    </PageShell>
  );
}
