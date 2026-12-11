import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageShell } from '../app/PageShell.tsx';
import { useServices } from '../app/services.tsx';
import { RepoError } from '../data/types.ts';
import { useAuth } from '../features/auth/AuthProvider.tsx';
import { NotFound } from './NotFoundRoute.tsx';
import { sanitizeInviteCode } from './routeParams.ts';

/**
 * /i/:code: remembers the referral code (applied at sign-up) and lets the visitor play straight
 * away. No sign-up wall. Signed-in visitors get a one-tap friend request instead.
 */
export function InviteRoute() {
  const { code: raw } = useParams();
  const code = sanitizeInviteCode(raw);
  const { data, store } = useServices();
  const auth = useAuth();
  const [inviter, setInviter] = useState<string | null | undefined>(undefined);
  const [addState, setAddState] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const signedIn = auth.status === 'signed-in';
  const ownCode = signedIn && auth.profile?.referralCode === code;

  useEffect(() => {
    if (!code) return;
    // Only guests keep the code: it's applied when they create an account.
    if (auth.status === 'guest') store.setReferralCode(code);
    let alive = true;
    data.referrals
      .lookupReferrer(code)
      .then((r) => alive && setInviter(r?.username ?? null))
      .catch(() => alive && setInviter(null));
    return () => {
      alive = false;
    };
  }, [code, data, store, auth.status]);

  if (!code) return <NotFound />;

  const addFriend = async () => {
    if (!inviter) return;
    setAdding(true);
    try {
      const status = await data.friends.send(inviter);
      setAddState({
        text:
          status === 'accepted' || status === 'already_friends'
            ? `You and ${inviter} are friends`
            : `Friend request sent to ${inviter}`,
        ok: true,
      });
    } catch (err) {
      setAddState({ text: err instanceof RepoError ? err.message : 'Couldn’t send the request.', ok: false });
    } finally {
      setAdding(false);
    }
  };

  return (
    <PageShell testId="invite-landing">
      <p className="page__kicker">A daily word climb</p>
      <h1 className="page__title" data-testid="invite-title" aria-busy={inviter === undefined}>
        {inviter === undefined ? (
          <span className="page__title-loading">You’ve been invited</span>
        ) : inviter ? (
          <>
            <span className="page__name">{inviter}</span> invited you to Ascend
          </>
        ) : (
          'You’ve been invited to Ascend'
        )}
      </h1>
      <p className="page__text">
        One hidden category a day. Name things that follow the rule, beat the clock, and see how high your lantern climbs.
      </p>
      {signedIn && inviter && !ownCode && (
        <div className="invite__add">
          {addState ? (
            <p className={`invite__note${addState.ok ? '' : ' is-error'}`} role="status" data-testid="invite-add-result">
              {addState.text}
            </p>
          ) : (
            <button type="button" className="btn btn--ghost" disabled={adding} onClick={addFriend} data-testid="invite-add-friend">
              Add {inviter} as a friend
            </button>
          )}
        </div>
      )}
      <Link to="/" className="btn btn--amber btn--big" data-testid="invite-play">
        Play today’s puzzle
      </Link>
      {!signedIn && <p className="page__fine">No account needed to play.</p>}
    </PageShell>
  );
}
