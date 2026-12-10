import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { PageShell } from '../app/PageShell.tsx';
import { useServices } from '../app/services.tsx';
import { NotFound } from './NotFoundRoute.tsx';
import { sanitizeInviteCode } from './routeParams.ts';

/**
 * /i/:code: remembers the referral code (used at sign-up in phase 2) and lets the visitor play
 * straight away. No sign-up wall.
 */
export function InviteRoute() {
  const { code: raw } = useParams();
  const code = sanitizeInviteCode(raw);
  const { data, store } = useServices();
  const [inviter, setInviter] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!code) return;
    store.setReferralCode(code);
    let alive = true;
    data.referrals
      .lookupReferrer(code)
      .then((r) => alive && setInviter(r?.username ?? null))
      .catch(() => alive && setInviter(null));
    return () => {
      alive = false;
    };
  }, [code, data, store]);

  if (!code) return <NotFound />;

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
      <Link to="/" className="btn btn--amber btn--big" data-testid="invite-play">
        Play today’s puzzle
      </Link>
      <p className="page__fine">No account needed to play.</p>
    </PageShell>
  );
}
