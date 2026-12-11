import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageShell } from '../app/PageShell.tsx';
import { useServices } from '../app/services.tsx';
import { useAuth } from '../features/auth/AuthProvider.tsx';
import { FriendsPanel } from '../features/friends/FriendsPanel.tsx';
import { FriendsToday } from '../features/friends/FriendsToday.tsx';
import { InvitePanel } from '../features/invites/InvitePanel.tsx';
import { useLocalDay } from '../lib/hooks.ts';

/** /friends: today's board, requests and friends, and invites. */
export function FriendsRoute() {
  const auth = useAuth();
  const { data } = useServices();
  const [todayId, setTodayId] = useState<string | null>(null);
  // Re-read on return to the tab, so "Today" follows the local date past midnight.
  const day = useLocalDay();

  useEffect(() => {
    if (auth.status !== 'signed-in') return;
    let alive = true;
    setTodayId(null);
    data.puzzles
      .loadPuzzle({ kind: 'today' })
      .then((r) => alive && r.ok && setTodayId(r.puzzle.id))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [data, auth.status, day]);

  if (auth.status !== 'signed-in') {
    return (
      <PageShell testId="friends-guest">
        <h1 className="page__title">Friends</h1>
        {auth.status === 'loading' ? (
          <p className="page__text">Loading…</p>
        ) : (
          <>
            <p className="page__text">Create an account to add friends and compare today’s climbs.</p>
            <InvitePanel />
            <Link to="/" className="btn btn--link">
              Back to today’s puzzle
            </Link>
          </>
        )}
      </PageShell>
    );
  }

  return (
    <PageShell testId="friends-page">
      <h1 className="page__title">Friends</h1>
      {todayId && (
        <section className="account__section" aria-labelledby="today-h">
          <h2 id="today-h" className="account__h">
            Today
          </h2>
          <FriendsToday puzzleId={todayId} />
        </section>
      )}
      <FriendsPanel />
      <section className="account__section" aria-labelledby="inv-h">
        <h2 id="inv-h" className="account__h">
          Invite friends
        </h2>
        <InvitePanel />
      </section>
      <p className="page__fine">
        <Link to="/">Back to today’s puzzle</Link>
      </p>
    </PageShell>
  );
}
